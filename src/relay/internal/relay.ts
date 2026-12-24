import type { Env } from '../../env.ts';
import type { RelaySite as ClientSite } from './content.ts';
import { logEdit } from './edit-log.ts';
import { editorProfile, send, withPushPermission, type Member, type SiteRun } from './github.ts';
import { checkGraphql, checkRest, isContentPath, withEditor, type GraphqlBody } from './guard.ts';
import { json, denied } from '../../responses.ts';

const REST_PREFIX = '/api/v3';
/** GitHub's own limit per commit is about 16 MB of Base64, so this leaves room without being open-ended. */
const MAX_GRAPHQL_BYTES = 20 * 1024 * 1024;
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'etag', 'link', 'x-ratelimit-remaining', 'x-ratelimit-reset'];

const relay = (response: Response): Response => {
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  for (const name of FORWARDED_RESPONSE_HEADERS) { const value = response.headers.get(name); if (value) headers.set(name, value); }
  // The Editor treats a 401 as "your session ended", so GitHub refusing Login must not look like one.
  return new Response(response.body, { status: response.status === 401 ? 502 : response.status, headers });
};

interface TreeEntry { path: string; type: string; sha: string }
interface Tree { tree: TreeEntry[]; truncated: boolean; [key: string]: unknown }
interface CachedTree { until: number; contentShas: ReadonlySet<string> }
const trees = new Map<string, CachedTree>(), inFlightTrees = new Map<string, Promise<CachedTree | undefined>>();
const treeKey = (site: ClientSite) => JSON.stringify([site.owner, site.repo, site.branch]);

async function branchTree(run: SiteRun, fresh = false): Promise<CachedTree | undefined> {
  const { site } = run, key = treeKey(site), cached = trees.get(key);
  if (!fresh && cached && cached.until > Date.now()) return cached;
  if (!fresh && inFlightTrees.has(key)) return inFlightTrees.get(key);
  const fetchTree = (async (): Promise<CachedTree | undefined> => {
    const response = await send(run, `/repos/${site.owner}/${site.repo}/git/trees/${encodeURIComponent(site.branch)}?recursive=1`, { method: 'GET' });
    if (!response.ok) return;
    const tree = await response.json() as Tree;
    if (!Array.isArray(tree.tree) || tree.truncated !== false) return;
    const contentShas = new Set<string>();
    for (const entry of tree.tree) if (entry.type === 'blob' && isContentPath(entry.path, site)) contentShas.add(entry.sha);
    const entry: CachedTree = { until: Date.now() + 60000, contentShas };
    if (trees.size >= 100) trees.delete(trees.keys().next().value!);
    trees.set(key, entry);
    return entry;
  })();
  if (!fresh) inFlightTrees.set(key, fetchTree);
  try { return await fetchTree; }
  finally { if (inFlightTrees.get(key) === fetchTree) inFlightTrees.delete(key); }
}

async function contentBlobs(run: SiteRun, shas: string[]): Promise<boolean> {
  const contains = (entry: CachedTree | undefined) => !!entry && shas.every(sha => entry.contentShas.has(sha));
  return contains(await branchTree(run)) || contains(await branchTree(run, true));
}

function filterTree(tree: Tree, site: ClientSite): Tree {
  const allowedDirs = new Set<string>(), allowedBlobs = new Set<TreeEntry>();
  for (const entry of tree.tree) {
    if (entry.type !== 'blob' || !isContentPath(entry.path, site)) continue;
    allowedBlobs.add(entry);
    for (let slash = entry.path.indexOf('/'); slash !== -1; slash = entry.path.indexOf('/', slash + 1)) allowedDirs.add(entry.path.slice(0, slash));
  }
  return { ...tree, tree: tree.tree.filter(entry => entry.type === 'blob' ? allowedBlobs.has(entry) : entry.type === 'tree' && allowedDirs.has(entry.path)) };
}

export async function handleRest(request: Request, url: URL, env: Env, ctx: ExecutionContext, member: Member, site: ClientSite): Promise<Response> {
  const run: SiteRun = { env, ctx, site }, path = url.pathname.slice(REST_PREFIX.length), decision = checkRest(request.method, path, site);
  if (decision.kind === 'denied') return denied('Not allowed');
  if (decision.kind === 'user') return json(editorProfile(member));
  if (path.endsWith('/commits') && url.searchParams.getAll('path').some(p => !isContentPath(p, site))) return denied('Not allowed');
  const sha = path.match(/\/git\/blobs\/([a-f0-9]{40})$/)?.[1];
  if (sha && !await contentBlobs(run, [sha])) return denied('Not allowed');

  const response = await send(run, `${path}${url.search}`, { method: 'GET', headers: { Accept: request.headers.get('Accept') ?? 'application/vnd.github+json' } });
  if (path.includes('/git/trees/') && response.ok) {
    const tree = await response.json() as Tree;
    return Array.isArray(tree.tree) ? relay(new Response(JSON.stringify(filterTree(tree, site)), { status: response.status, headers: response.headers })) : denied('Not allowed');
  }
  if (decision.kind === 'repository' && response.ok) return json(withPushPermission((await response.json()) as Record<string, unknown>));
  return relay(response);
}

export async function handleGraphql(request: Request, env: Env, ctx: ExecutionContext, member: Member, site: ClientSite): Promise<Response> {
  if (request.method !== 'POST') return denied('Not allowed', 405);
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_GRAPHQL_BYTES) return denied('Too large', 413);
  // Checked again after reading, in bytes, because the Content-Length header is optional.
  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_GRAPHQL_BYTES) return denied('Too large', 413);
  let body: GraphqlBody;
  try { body = JSON.parse(new TextDecoder().decode(raw)) as GraphqlBody; } catch { return denied('Invalid request', 400); }

  const run: SiteRun = { env, ctx, site }, decision = checkGraphql(body, site);
  if (!decision.ok) return denied(decision.reason);
  if (decision.blobs?.length && !await contentBlobs(run, decision.blobs)) return denied('Not allowed');
  const isCommit = decision.paths.length > 0;
  const response = await send(run, '/graphql', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(isCommit ? withEditor(body, member.id) : body)
  });
  if (!isCommit || !response.ok) return relay(response);

  const result = (await response.json()) as { data?: { createCommitOnBranch?: { commit?: { oid?: string } } }; errors?: unknown };
  if (!result.errors) logEdit(run, { editorId: member.id, paths: decision.paths, oid: result.data?.createCommitOnBranch?.commit?.oid });
  return json(result);
}
