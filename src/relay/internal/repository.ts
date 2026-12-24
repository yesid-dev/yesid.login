import { readBounded } from '../../bounded.ts';
import type { Env } from '../../env.ts';
import { isContentPath, type GraphqlBody, type RelaySite } from './content.ts';
import { logEdit } from './edit-log.ts';
import { send, type SiteRun } from './github.ts';
import { checkGraphql, checkRest, withEditor } from './guard.ts';
import { publishStatus } from './status.ts';

const MAX_FILE_BYTES = 1024 * 1024;
const OID = /^[0-9a-f]{40}$/;
const COMMIT_MUTATION = 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }';

/** GitHub could not be read or refused Login: the call fails without changing anything. */
export class Unavailable extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}
/** The guard refused a request Login built itself: a defect, reported and never forwarded. */
export class Refused extends Error {}

export interface LatestCommit { oid: string; tree: string; headline: string; date: string }
/** The branch's latest commit and the blob of every Content file in it. */
export interface Snapshot { readonly head: string; readonly files: ReadonlyMap<string, string> }
export interface Save { editorId: string; head: string; headline: string; files: { path: string; text: string }[]; source: string }
export interface Saved { oid: string; files: { path: string; sha: string }[] }

/** Git's own blob ID for this text, so an app can change a file again without reading it back. */
async function blobSha(text: string): Promise<string> {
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

async function refuseFailure(response: Response): Promise<Response> {
  if (response.ok) return response;
  await response.body?.cancel();
  throw new Unavailable(`GitHub ${response.status}`, response.status);
}

/**
 * One Site's Content files, through the same guard as the Editor: a read passes `checkRest` and is kept to Content
 * files, and a save passes `checkGraphql` and `withEditor`, so every change lands in one commit attributed to the
 * Member's internal ID and is written to the edit log.
 */
export function siteRepository(env: Env, ctx: ExecutionContext, site: RelaySite) {
  const run: SiteRun = { env, ctx, site }, root = `/repos/${site.owner}/${site.repo}`;
  /** What each snapshot listed. A blob ID carries no path, so only this can vouch that one belongs to a Content file. */
  const listed = new WeakMap<Snapshot, ReadonlyMap<string, string>>();

  async function read(path: string, query = '', accept = 'application/vnd.github+json'): Promise<Response> {
    if (checkRest('GET', root + path, site).kind !== 'forward') throw new Refused('read');
    return refuseFailure(await send(run, root + path + query, { method: 'GET', headers: { Accept: accept } }));
  }

  async function latestCommit(): Promise<LatestCommit> {
    const commits = await (await read('/commits', `?sha=${encodeURIComponent(site.branch)}&per_page=1`)).json() as
      { sha?: string; commit?: { tree?: { sha?: string }; message?: string; committer?: { date?: string } } }[];
    const head = commits?.[0], oid = head?.sha ?? '', tree = head?.commit?.tree?.sha ?? '';
    if (!OID.test(oid) || !OID.test(tree)) throw new Unavailable('No branch head');
    return { oid, tree, headline: String(head?.commit?.message ?? '').split('\n')[0].slice(0, 200), date: String(head?.commit?.committer?.date ?? '') };
  }

  return {
    latestCommit,

    /** Fails closed if GitHub truncates the tree. */
    async snapshot(): Promise<Snapshot> {
      const { oid: head, tree } = await latestCommit();
      const listing = await (await read(`/git/trees/${tree}`, '?recursive=1')).json() as { tree?: { path: string; type: string; sha: string }[]; truncated?: boolean };
      if (!Array.isArray(listing.tree) || listing.truncated !== false) throw new Unavailable('Tree unavailable');
      const files = new Map<string, string>();
      for (const entry of listing.tree) if (entry.type === 'blob' && isContentPath(entry.path, site)) files.set(entry.path, entry.sha);
      const snapshot: Snapshot = { head, files };
      listed.set(snapshot, new Map(files));
      return snapshot;
    },

    /** One Content file's text, by the blob the snapshot listed for its path. */
    async readText(snapshot: Snapshot, path: string): Promise<string> {
      const sha = listed.get(snapshot)?.get(path);
      if (!sha || !isContentPath(path, site) || !OID.test(sha)) throw new Refused('blob');
      const text = await readBounded(await read(`/git/blobs/${sha}`, '', 'application/vnd.github.raw+json'), MAX_FILE_BYTES);
      if (text === null) throw new Unavailable('File too large');
      return text;
    },

    /**
     * Commits every file at once on top of `head`. Undefined when GitHub refused it, which is usually a branch that
     * moved since `head` was read.
     */
    async save({ editorId, head, headline, files, source }: Save): Promise<Saved | undefined> {
      const body: GraphqlBody = {
        query: COMMIT_MUTATION,
        variables: { input: {
          branch: { repositoryNameWithOwner: `${site.owner}/${site.repo}`, branchName: site.branch }, expectedHeadOid: head,
          message: { headline }, fileChanges: { additions: files.map(file => ({ path: file.path, contents: base64(file.text) })) }
        } }
      };
      const decision = checkGraphql(body, site);
      if (!decision.ok || !decision.paths.length) throw new Refused(decision.ok ? 'commit' : decision.reason);
      const response = await refuseFailure(await send(run, '/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(withEditor(body, editorId)) }));
      const result = await response.json() as { data?: { createCommitOnBranch?: { commit?: { oid?: string } } }; errors?: unknown };
      const oid = result.data?.createCommitOnBranch?.commit?.oid;
      if (result.errors || !oid || !OID.test(oid)) return undefined;
      logEdit(run, { editorId, paths: decision.paths, oid, source });
      return { oid, files: await Promise.all(files.map(async file => ({ path: file.path, sha: await blobSha(file.text) }))) };
    },

    publishStatus: (oid: string) => publishStatus(run, oid),

    /** The Site's `cms/config.yml`: not a Content file, so nobody changes it here, but every Member's Editor reads it. */
    async configuration(): Promise<string> {
      return (await refuseFailure(await send(run, `${root}/contents/cms/config.yml?ref=${encodeURIComponent(site.branch)}`, { headers: { Accept: 'application/vnd.github.raw+json' } }))).text();
    }
  };
}
export type SiteRepository = ReturnType<typeof siteRepository>;
