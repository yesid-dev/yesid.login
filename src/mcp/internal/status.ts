/**
 * Whether a commit went live: its check runs and commit statuses. The content token cannot read them, so a separate
 * read-only token asks for exactly checks, statuses, contents and metadata, all read. If the GitHub App lacks one of
 * those permissions, GitHub refuses the token and the status reads as unknown; the content token is never widened.
 * The query is one of the Editor's own publish status reads, so it passes the same closed GraphQL list.
 */
import { appJwt, checkGraphql, forward, watchBudget, type ClientSite, type Env } from './host.ts';

export const STATUS_PERMISSIONS = { checks: 'read', statuses: 'read', contents: 'read', metadata: 'read' } as const;
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const tokens = new Map<string, { token: string; expiresAt: number }>();

async function statusToken(env: Env, site: ClientSite): Promise<string | undefined> {
  const key = `${site.installation_id}:${site.repo}`, cached = tokens.get(key);
  if (cached && cached.expiresAt - REFRESH_MARGIN_MS > Date.now()) return cached.token;
  const response = await fetch(`https://api.github.com/app/installations/${site.installation_id}/access_tokens`, {
    method: 'POST',
    headers: { 'User-Agent': 'yesid-login', 'X-GitHub-Api-Version': '2022-11-28', Accept: 'application/vnd.github+json', Authorization: `Bearer ${await appJwt(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY)}` },
    body: JSON.stringify({ repositories: [site.repo], permissions: STATUS_PERMISSIONS })
  });
  if (!response.ok) {
    await response.body?.cancel();
    console.error('Status token refused', response.status);
    return undefined;
  }
  const { token, expires_at: expiresAt } = await response.json() as { token: string; expires_at: string };
  if (tokens.size >= 100) tokens.delete(tokens.keys().next().value!);
  tokens.set(key, { token, expiresAt: Date.parse(expiresAt) });
  return token;
}

const STATUS_QUERY = (oid: string) => `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) {
  batch_0: object(oid: "${oid}") { ... on Commit { status { contexts { context state targetUrl description } } } }
  batch_1: object(oid: "${oid}") { ... on Commit { checkSuites(last: 10) { nodes { checkRuns(last: 20) { nodes { name status conclusion detailsUrl summary } } } } } }
} }`;

interface Run { name: string; status: string; conclusion: string | null; detailsUrl: string | null }
interface Context { context: string; state: string; targetUrl: string | null; description: string | null }
const FAILED = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);
export type PublishState = 'success' | 'pending' | 'failure' | 'unknown';

export const PERMISSION_NOTE = 'Publish status is unavailable: the Operator must give the GitHub App read access to "Checks" and "Commit statuses".';

export async function publishStatus(env: Env, site: ClientSite, ctx: ExecutionContext, oid: string): Promise<{ state: PublishState; checks: { name: string; state: string; url?: string }[]; note?: string }> {
  const token = await statusToken(env, site);
  if (!token) return { state: 'unknown', checks: [], note: PERMISSION_NOTE };
  const body = { query: STATUS_QUERY(oid), variables: { owner: site.owner, repo: site.repo } };
  if (!checkGraphql(body, site).ok) throw new Error('Status query refused');
  const response = await forward('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, token);
  watchBudget(response, env, ctx);
  if (!response.ok) { await response.body?.cancel(); return { state: 'unknown', checks: [], note: 'GitHub did not answer. Try again in a moment.' }; }
  const result = await response.json() as { data?: { repository?: { batch_0?: { status?: { contexts?: Context[] } | null }; batch_1?: { checkSuites?: { nodes?: { checkRuns?: { nodes?: Run[] } }[] } } } }; errors?: unknown };
  const contexts = result.data?.repository?.batch_0?.status?.contexts ?? [];
  const runs = (result.data?.repository?.batch_1?.checkSuites?.nodes ?? []).flatMap(suite => suite.checkRuns?.nodes ?? []);
  const checks = [
    ...runs.map(run => ({ name: run.name, state: run.status === 'COMPLETED' ? (run.conclusion ?? 'COMPLETED').toLowerCase() : run.status.toLowerCase(), ...(run.detailsUrl ? { url: run.detailsUrl } : {}) })),
    ...contexts.map(context => ({ name: context.context, state: context.state.toLowerCase(), ...(context.targetUrl ? { url: context.targetUrl } : {}) }))
  ];
  const failed = runs.some(run => run.conclusion && FAILED.has(run.conclusion)) || contexts.some(context => FAILED.has(context.state));
  const pending = runs.some(run => run.status !== 'COMPLETED') || contexts.some(context => context.state === 'PENDING' || context.state === 'EXPECTED');
  const state: PublishState = failed ? 'failure' : pending ? 'pending' : checks.length ? 'success' : 'unknown';
  return { state, checks, ...(result.errors && !checks.length ? { note: PERMISSION_NOTE } : !checks.length ? { note: 'No checks reported for this commit yet.' } : {}) };
}
