/**
 * The Site's Content files on GitHub, through the same guard as the Editor: REST reads pass `checkRest` and are kept to
 * Content files, and a save is a `createCommitOnBranch` request that passes `checkGraphql` and `withEditor` before it
 * is sent, so every change lands in one commit attributed to the Member's internal ID.
 */
import { checkGraphql, checkRest, forward, githubToken, isContentPath, watchBudget, withEditor, type ClientSite, type Env, type GraphqlBody } from './host.ts';
import { readBounded } from './secrets.ts';

const MAX_FILE_BYTES = 1024 * 1024;
const OID = /^[0-9a-f]{40}$/;
const COMMIT_MUTATION = 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }';

/** GitHub could not be read or refused Login: the call fails without changing anything. */
export class Unavailable extends Error {}
/** The guard refused a request this module built: a defect, reported and never forwarded. */
export class Refused extends Error {}

export interface Snapshot { head: string; files: Map<string, string> }

/** Where a call runs: the Site, and the Worker's context so GitHub's rate budget is watched as the relay watches it. */
export interface Gh { env: Env; site: ClientSite; ctx: ExecutionContext }

async function get({ env, site, ctx }: Gh, path: string, query = '', accept = 'application/vnd.github+json'): Promise<Response> {
  if (checkRest('GET', path, site).kind !== 'forward') throw new Refused('read');
  const response = await forward(path + query, { method: 'GET', headers: { Accept: accept } }, await githubToken(env, site));
  watchBudget(response, env, ctx);
  if (!response.ok) { await response.body?.cancel(); throw new Unavailable(`GitHub ${response.status}`); }
  return response;
}

export interface LatestCommit { oid: string; tree: string; headline: string; date: string }

/** The branch's latest commit. */
export async function latestCommit(gh: Gh): Promise<LatestCommit> {
  const { site } = gh;
  const commits = await (await get(gh, `/repos/${site.owner}/${site.repo}/commits`, `?sha=${encodeURIComponent(site.branch)}&per_page=1`)).json() as
    { sha?: string; commit?: { tree?: { sha?: string }; message?: string; committer?: { date?: string } } }[];
  const head = commits?.[0], oid = head?.sha ?? '', tree = head?.commit?.tree?.sha ?? '';
  if (!OID.test(oid) || !OID.test(tree)) throw new Unavailable('No branch head');
  return { oid, tree, headline: String(head?.commit?.message ?? '').split('\n')[0].slice(0, 200), date: String(head?.commit?.committer?.date ?? '') };
}

/** The branch's latest commit and the blob of every Content file in it. Fails closed if the tree is truncated. */
export async function snapshot(gh: Gh): Promise<Snapshot> {
  const { site } = gh, { oid: head, tree } = await latestCommit(gh);
  const listing = await (await get(gh, `/repos/${site.owner}/${site.repo}/git/trees/${tree}`, '?recursive=1')).json() as { tree?: { path: string; type: string; sha: string }[]; truncated?: boolean };
  if (!Array.isArray(listing.tree) || listing.truncated !== false) throw new Unavailable('Tree unavailable');
  const files = new Map<string, string>();
  for (const entry of listing.tree) if (entry.type === 'blob' && isContentPath(entry.path, site)) files.set(entry.path, entry.sha);
  return { head, files };
}

/** One Content file's text, by the blob the snapshot listed for its path. */
export async function readText(gh: Gh, snap: Snapshot, path: string): Promise<string> {
  const { site } = gh;
  const sha = snap.files.get(path);
  if (!sha || !isContentPath(path, site) || !OID.test(sha)) throw new Refused('blob');
  const text = await readBounded(await get(gh, `/repos/${site.owner}/${site.repo}/git/blobs/${sha}`, '', 'application/vnd.github.raw+json'), MAX_FILE_BYTES);
  if (text === null) throw new Unavailable('File too large');
  return text;
}

/** Git's own blob ID for this text, so an app can change a file again without reading it back. */
export async function blobSha(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text), header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
  const data = new Uint8Array(header.byteLength + bytes.byteLength);
  data.set(header); data.set(bytes, header.byteLength);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', data))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

const base64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
};

/** The exact GraphQL request a save sends, before the guard and attribution. */
export function commitRequest(site: ClientSite, head: string, headline: string, files: { path: string; text: string }[]): GraphqlBody {
  return {
    query: COMMIT_MUTATION,
    variables: { input: {
      branch: { repositoryNameWithOwner: `${site.owner}/${site.repo}`, branchName: site.branch }, expectedHeadOid: head,
      message: { headline }, fileChanges: { additions: files.map(file => ({ path: file.path, contents: base64(file.text) })) }
    } }
  };
}

/**
 * Commits every file at once on top of `head`. Undefined when GitHub refused it, which is usually a branch that moved
 * since `head` was read.
 */
export async function commit({ env, site, ctx }: Gh, editorId: string, body: GraphqlBody): Promise<string | undefined> {
  const decision = checkGraphql(body, site);
  if (!decision.ok || !decision.paths.length) throw new Refused(decision.ok ? 'commit' : decision.reason);
  const response = await forward('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(withEditor(body, editorId)) }, await githubToken(env, site));
  watchBudget(response, env, ctx);
  if (!response.ok) { await response.body?.cancel(); throw new Unavailable(`GitHub ${response.status}`); }
  const result = await response.json() as { data?: { createCommitOnBranch?: { commit?: { oid?: string } } }; errors?: unknown };
  const oid = result.data?.createCommitOnBranch?.commit?.oid;
  return !result.errors && oid && OID.test(oid) ? oid : undefined;
}
