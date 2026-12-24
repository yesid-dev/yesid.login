/**
 * Whether a commit went live: its check runs and commit statuses. The content token cannot read them, so a separate
 * read-only token asks for exactly checks, statuses, contents and metadata, all read. If the GitHub App lacks one of
 * those permissions, GitHub refuses the token and the status reads as unknown; the content token is never widened.
 * The query is one of the Editor's own publish status reads, so it passes the same closed GraphQL list.
 */
import { installationToken, send, type SiteRun } from './github.ts';
import { checkGraphql } from './guard.ts';

const STATUS_PERMISSIONS = { checks: 'read', statuses: 'read', contents: 'read', metadata: 'read' } as const;

const STATUS_QUERY = (oid: string) => `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) {
  batch_0: object(oid: "${oid}") { ... on Commit { status { contexts { context state targetUrl description } } } }
  batch_1: object(oid: "${oid}") { ... on Commit { checkSuites(last: 10) { nodes { checkRuns(last: 20) { nodes { name status conclusion detailsUrl summary } } } } } }
} }`;

interface Run { name: string; status: string; conclusion: string | null; detailsUrl: string | null }
interface Context { context: string; state: string; targetUrl: string | null; description: string | null }
const FAILED = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);
const PERMISSION_NOTE = 'Publish status is unavailable: the Operator must give the GitHub App read access to "Checks" and "Commit statuses".';
export interface PublishStatus { state: 'success' | 'pending' | 'failure' | 'unknown'; checks: { name: string; state: string; url?: string }[]; note?: string }

export async function publishStatus(run: SiteRun, oid: string): Promise<PublishStatus> {
  const { site } = run, body = { query: STATUS_QUERY(oid), variables: { owner: site.owner, repo: site.repo } };
  if (!checkGraphql(body, site).ok) throw new Error('Status query refused');
  try { await installationToken(run, STATUS_PERMISSIONS); }
  catch { console.error('Status token refused'); return { state: 'unknown', checks: [], note: PERMISSION_NOTE }; }
  const response = await send(run, '/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, STATUS_PERMISSIONS);
  if (!response.ok) { await response.body?.cancel(); return { state: 'unknown', checks: [], note: 'GitHub did not answer. Try again in a moment.' }; }
  const result = await response.json() as { data?: { repository?: { batch_0?: { status?: { contexts?: Context[] } | null }; batch_1?: { checkSuites?: { nodes?: { checkRuns?: { nodes?: Run[] } }[] } } } }; errors?: unknown };
  const contexts = result.data?.repository?.batch_0?.status?.contexts ?? [];
  const runs = (result.data?.repository?.batch_1?.checkSuites?.nodes ?? []).flatMap(suite => suite.checkRuns?.nodes ?? []);
  const checks = [
    ...runs.map(item => ({ name: item.name, state: item.status === 'COMPLETED' ? (item.conclusion ?? 'COMPLETED').toLowerCase() : item.status.toLowerCase(), ...(item.detailsUrl ? { url: item.detailsUrl } : {}) })),
    ...contexts.map(context => ({ name: context.context, state: context.state.toLowerCase(), ...(context.targetUrl ? { url: context.targetUrl } : {}) }))
  ];
  const failed = runs.some(item => item.conclusion && FAILED.has(item.conclusion)) || contexts.some(context => FAILED.has(context.state));
  const pending = runs.some(item => item.status !== 'COMPLETED') || contexts.some(context => context.state === 'PENDING' || context.state === 'EXPECTED');
  const state = failed ? 'failure' : pending ? 'pending' : checks.length ? 'success' : 'unknown';
  return { state, checks, ...(result.errors && !checks.length ? { note: PERMISSION_NOTE } : !checks.length ? { note: 'No checks reported for this commit yet.' } : {}) };
}
