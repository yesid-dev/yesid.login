// A small GitHub for the browser suite: one repository in memory. Never deployed.
import { Kind, parse, valueFromASTUntyped, type SelectionSetNode } from 'graphql';

export const REPOSITORY = 'e2e/saves';
/** A headline GitHub shortens, on a commit whose body no Editor may read. */
const FIRST_HEADLINE = 'Set the first words of the home page, long enough that GitHub ends it…';
const TEXT = { fr: 'Bonjour', en: 'Hello' };

interface Commit { oid: string; message: string; date: string; files: ReadonlyMap<string, string>; changed: readonly string[] }
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
async function objectId(kind: 'blob' | 'commit', text: string): Promise<string> {
  const body = new TextEncoder().encode(text), header = new TextEncoder().encode(`${kind} ${body.byteLength}\0`);
  const whole = new Uint8Array(header.byteLength + body.byteLength);
  whole.set(header); whole.set(body, header.byteLength);
  return hex(await crypto.subtle.digest('SHA-1', whole));
}
const commits: Commit[] = [];
async function commit(message: string, changes: ReadonlyMap<string, string>): Promise<Commit> {
  const date = new Date(Date.UTC(2026, 0, 1 + commits.length)).toISOString();
  const next = { oid: await objectId('commit', message + date), message, date, files: new Map([...commits[0]?.files ?? [], ...changes]), changed: [...changes.keys()] };
  commits.unshift(next);
  return next;
}
const ready = commit(`${FIRST_HEADLINE}\n\nprivate commit body`, new Map(Object.entries(TEXT).map(([lang, title]) => [`src/lib/content/home.${lang}.json`, JSON.stringify({ title }, null, 2) + '\n'])));

const configuration = (origin: string) => `backend:
  name: github
  repo: ${REPOSITORY}
  branch: main
  base_url: ${origin}
  auth_endpoint: auth/popup
  api_root: ${origin}/saves
  graphql_api_root: ${origin}/saves
media_folder: static/images/uploads
public_folder: /images/uploads
i18n: { structure: multiple_files, locales: [fr, en], default_locale: fr }
collections:
  - name: pages
    label: Pages
    i18n: true
    files:
      - name: home
        label: Home
        file: "src/lib/content/home.{{locale}}.json"
        format: json
        i18n: true
        fields: [{ name: title, label: Title, widget: string, i18n: true }]
`;

/** What GitHub answers when a save starts from a commit that is no longer the last one. */
class Stale extends Error {}
const nodes = (list: unknown[]) => ({ nodes: list });
const author = { name: 'yesid-login[bot]', email: 'bot@example.test', avatarUrl: null, user: null };
/** Only what GitHub's schema offers and the Editor asks: an unknown field fails the request, as GitHub does. */
const commitFields = (at: Commit): Record<string, unknown> => ({
  oid: at.oid, message: at.message, messageHeadline: at.message.split('\n')[0], messageBody: at.message.split('\n').slice(2).join('\n'),
  committedDate: at.date, author, authors: () => nodes([author]), parents: () => nodes([]),
  status: null, checkSuites: () => nodes([]), deployments: () => nodes([]),
  file: async ({ path }: { path: string }) => at.files.has(path) ? { name: path, oid: await objectId('blob', at.files.get(path)!) } : null,
  history: ({ first, path }: { first: number; path?: string }) => nodes(commits.slice(commits.indexOf(at)).filter(item => !path || item.changed.includes(path)).slice(0, first).map(commitFields))
});
async function object({ oid, expression }: { oid?: string; expression?: string }): Promise<unknown> {
  const found = commits.find(item => item.oid === oid);
  if (found) return commitFields(found);
  for (const [path, text] of commits[0].files) {
    const id = await objectId('blob', text);
    if (id === oid || expression === `main:${path}`) return { oid: id, text, isTruncated: false };
  }
  return null;
}
const schema = {
  repository: () => ({
    defaultBranchRef: { name: 'main' }, object,
    ref: () => ({ name: 'main', refUpdateRule: null, target: commitFields(commits[0]) })
  }),
  async createCommitOnBranch({ input }: { input: { expectedHeadOid: string; message: { headline: string; body?: string }; fileChanges: { additions?: { path: string; contents: string }[] } } }) {
    if (input.expectedHeadOid !== commits[0].oid) throw new Stale();
    const text = (contents: string) => new TextDecoder().decode(Uint8Array.from(atob(contents), char => char.charCodeAt(0)));
    const { headline, body } = input.message;
    return { commit: commitFields(await commit(body ? `${headline}\n\n${body}` : headline, new Map(input.fileChanges.additions?.map(file => [file.path, text(file.contents)])))) };
  }
};

async function select(set: SelectionSetNode, source: Record<string, unknown>, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  for (const item of set.selections) {
    if (item.kind === Kind.INLINE_FRAGMENT) { Object.assign(result, await select(item.selectionSet, source, variables)); continue; }
    if (item.kind !== Kind.FIELD || !Object.hasOwn(source, item.name.value)) throw new Error('Unknown field');
    const field = source[item.name.value], inner = item.selectionSet;
    const value = typeof field === 'function' ? await field(Object.fromEntries((item.arguments ?? []).map(argument => [argument.name.value, valueFromASTUntyped(argument.value, variables)]))) : field;
    const into = (each: Record<string, unknown>) => select(inner!, each, variables);
    result[item.alias?.value ?? item.name.value] = !inner || value === null ? value : Array.isArray(value) ? await Promise.all(value.map(into)) : await into(value);
  }
  return result;
}

async function tree() {
  const files = await Promise.all([...commits[0].files].map(async ([path, text]) => ({ path, type: 'blob', mode: '100644', size: text.length, sha: await objectId('blob', text) })));
  const folders = new Set(files.flatMap(({ path }) => path.split('/').slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join('/'))));
  // Beside the Content files, one file the relay must never let through.
  return [...[...folders].map(path => ({ path, type: 'tree', mode: '040000', sha: '0'.repeat(40) })), ...files, { path: 'private.txt', type: 'blob', mode: '100644', size: 1, sha: 'f'.repeat(40) }];
}

/** Answers what the Worker asks of GitHub for this one repository; anything else is undefined. */
export async function fakeGithub(request: Request, origin: string): Promise<Response | undefined> {
  const url = new URL(request.url), root = `/repos/${REPOSITORY}`;
  if (url.origin !== 'https://api.github.com') return undefined;
  await ready;
  if (/^\/app\/installations\/saves\/access_tokens$/.test(url.pathname)) return Response.json({ token: 'e2e-saves', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  if (request.headers.get('Authorization') !== 'Bearer e2e-saves') return undefined;
  if (url.pathname === root) return Response.json({ full_name: REPOSITORY, private: true, default_branch: 'main', allow_forking: false, owner: { login: 'e2e', type: 'Organization' }, permissions: { pull: true, push: false } });
  if (url.pathname === `${root}/contents/cms/config.yml`) return new Response(configuration(origin));
  if (url.pathname === `${root}/commits`) return Response.json(commits.slice(0, Number(url.searchParams.get('per_page'))).map((at, index) => ({
    sha: at.oid, parents: commits.slice(index + 1, index + 2).map(parent => ({ sha: parent.oid })), commit: { message: at.message, committer: { date: at.date }, tree: { sha: at.oid } }
  })));
  if (url.pathname.startsWith(`${root}/git/trees/`)) return Response.json({ sha: commits[0].oid, truncated: false, tree: await tree() });
  if (url.pathname !== '/graphql') return Response.json({ message: 'Not Found' }, { status: 404 });
  const { query, variables = {} } = await request.json() as { query: string; variables?: Record<string, unknown> };
  const operation = parse(query).definitions[0];
  if (operation.kind !== Kind.OPERATION_DEFINITION) return undefined;
  try { return Response.json({ data: await select(operation.selectionSet, schema, variables) }); }
  catch (error) { return Response.json({ data: null, errors: [{ type: error instanceof Stale ? 'STALE_DATA' : 'INVALID', message: String(error) }] }); }
}
