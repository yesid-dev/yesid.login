import type { Database } from 'bun:sqlite';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createHandler } from '../src/index.ts';
import type { Env } from '../src/env.ts';
import { createExecutionContext, createTestDb } from './d1.ts';

/** An invented Site configuration with every rule the tools must honour. */
export const CONFIG = `backend:
  name: github
  repo: owner/a
  branch: main
media_folder: static/images/uploads
public_folder: /images/uploads
i18n:
  structure: multiple_files
  locales: [fr, en]
  default_locale: fr
collections:
  - name: pages
    label: Pages
    format: json
    i18n: true
    files:
      - name: home
        label: Home
        file: "src/lib/content/home.{{locale}}.json"
        fields:
          - { name: title, label: Title, widget: string, i18n: true, hint: Shown at the top }
          - { name: theme, label: Theme, widget: select, i18n: duplicate, options: [{ value: calm, label: Calm }, { value: bold, label: Bold }] }
          - { name: photo, label: Photo, widget: image, i18n: duplicate, required: false }
          - name: steps
            label: Steps
            widget: list
            i18n: true
            min: 2
            max: 2
            fields:
              - { name: title, label: Step, widget: string, i18n: true }
          - { name: map, label: Map, widget: map, i18n: duplicate, required: false }
          - { name: columns, label: Columns, widget: select, i18n: true, required: false, options: ['1', '2'] }
          - { name: code, label: Code, widget: string, i18n: true, required: false, pattern: ['^([a-z]+)+$', 'Letters only'] }
          - { name: phone, label: Phone, widget: string, i18n: true, required: false, pattern: ['^\\d{3}-\\d{4}$', 'Like 555-0100'] }
          - name: hero
            label: Hero
            widget: object
            i18n: true
            required: false
            fields:
              - { name: heading, label: Heading, widget: string, i18n: true }
              - { name: badge, label: Badge, widget: string, i18n: duplicate, required: false }
              - { name: layout, label: Layout, widget: string, i18n: false, required: false }
      - name: settings
        label: Settings
        file: src/routes/settings.json
        fields: [{ name: x, label: X, widget: string }]
  - name: posts
    label: Posts
    folder: src/lib/content/posts
    create: true
    extension: md
    format: yaml-frontmatter
    i18n: true
    fields:
      - { name: title, label: Title, widget: string, i18n: true }
      - { name: date, label: Date, widget: datetime, i18n: duplicate, format: YYYY-MM-DD, time_format: false }
      - { name: updated, label: Updated, widget: datetime, i18n: true, required: false }
      - { name: legacy, label: Legacy date, widget: datetime, i18n: true, required: false, format: DD/MM/YYYY }
      - name: tags
        label: Tags
        widget: list
        i18n: true
        required: false
        fields:
          - { name: name, label: Name, widget: string, i18n: true }
          - { name: note, label: Note, widget: string, i18n: true, required: false }
      - { name: body, label: Body, widget: richtext, i18n: true }
`;

const INITIAL: Record<string, string> = {
  'cms/config.yml': CONFIG,
  'src/lib/content/home.fr.json': JSON.stringify({ title: 'Accueil', theme: 'calm', steps: [{ title: 'Un' }, { title: 'Deux' }], hero: { heading: 'Bonjour', badge: 'Neuf', layout: 'wide' } }, null, 2) + '\n',
  'src/lib/content/home.en.json': JSON.stringify({ title: 'Home', theme: 'calm', steps: [{ title: 'One' }, { title: 'Two' }], hero: { heading: 'Hello', badge: 'Neuf' } }, null, 2) + '\n',
  'src/lib/content/posts/hello.fr.md': "---\ntitle: Bonjour\ndate: '2026-01-01'\n---\nPremier texte.\n",
  'src/lib/content/posts/hello.en.md': "---\ntitle: Hello\ndate: '2026-01-01'\n---\nFirst text.\n",
  'static/images/uploads/photo.webp': 'binary',
  'src/routes/settings.json': '{"x":"secret setting"}\n',
  '.github/workflows/deploy.yml': 'on: push\n'
};

const blobSha = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
const oid = () => randomBytes(20).toString('hex');
export const sha = (path: string, files: Map<string, string>) => blobSha(files.get(path)!);

export function base64Url(bytes: Buffer) { return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
export function pkce() {
  const verifier = base64Url(randomBytes(32));
  return { verifier, challenge: base64Url(createHash('sha256').update(verifier).digest()) };
}

const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
export const ORIGIN = 'https://login.test';
export const REDIRECT = 'https://app.example.test/callback';

export interface GitHub {
  files: Map<string, string>; head: string; commits: { body: string; input: Record<string, any> }[]; statusTokens: 'refuse' | 'grant';
  checkRuns: { name: string; status: string; conclusion: string | null }[]; moveHeadOnce?: (files: Map<string, string>) => void; calls: string[];
  mails: { to: string; subject: string; text: string; html?: string }[];
}

let worldSeq = 0;

export function createWorld() {
  const seq = ++worldSeq;
  const { db, d1 } = createTestDb();
  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('a-user','A','a@example.test',1,NULL,0,0),('b-user','B','b@example.test',1,NULL,0,0);
    INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('a','owner','a','main','Site A','mcp-a-${seq}'),('b','owner','b','main','Site B','mcp-b-${seq}');
    INSERT INTO membership (site_slug,user_id,role) VALUES ('a','a-user','owner'),('b','a-user','it'),('b','b-user','owner')`);
  const github: GitHub = { files: new Map(Object.entries(INITIAL)), head: oid(), commits: [], statusTokens: 'grant', checkRuns: [], calls: [], mails: [] };
  const cimd = new Map<string, Response | (() => Response)>();
  const cached = new Map<string, Response>();
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => ({
    match: async (key: Request) => cached.get(key.url)?.clone(),
    put: async (key: Request, value: Response) => { cached.set(key.url, value.clone()); }
  }) } });
  const tree = () => ({ truncated: false, tree: [...github.files].map(([path, text]) => ({ path, type: 'blob', sha: blobSha(text) })) });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = request.url;
    github.calls.push(request.method + ' ' + url);
    if (cimd.has(url)) { const answer = cimd.get(url)!; return typeof answer === 'function' ? answer() : answer.clone(); }
    if (url === 'https://api.resend.com/emails') { github.mails.push(await request.json() as GitHub['mails'][number]); return Response.json({ id: 'mail' }); }
    if (url.includes('/access_tokens')) {
      const body = await request.json() as { permissions: Record<string, string> };
      if (body.permissions.checks) return github.statusTokens === 'grant' ? Response.json({ token: 'status-token', expires_at: '2099-01-01T00:00:00Z' }) : new Response('{}', { status: 422 });
      return Response.json({ token: 'content-token', expires_at: '2099-01-01T00:00:00Z' });
    }
    if (url.includes('/contents/cms/config.yml')) return new Response(github.files.get('cms/config.yml'));
    if (url.includes('/commits?')) return Response.json([{ sha: github.head, commit: { tree: { sha: 'f'.repeat(40) }, message: 'Update content\n\nEdited-by: x', committer: { date: '2026-12-01T00:00:00Z' } } }]);
    if (url.includes('/git/trees/')) return Response.json(tree());
    const blob = url.match(/\/git\/blobs\/([0-9a-f]{40})$/)?.[1];
    if (blob) {
      const found = [...github.files.values()].find(text => blobSha(text) === blob);
      return found === undefined ? new Response('missing', { status: 404 }) : new Response(found);
    }
    if (url.endsWith('/graphql')) {
      const body = await request.text(), parsed = JSON.parse(body);
      if (parsed.query.includes('createCommitOnBranch')) {
        const input = parsed.variables.input;
        github.commits.push({ body, input });
        if (github.moveHeadOnce) { github.moveHeadOnce(github.files); github.moveHeadOnce = undefined; github.head = oid(); }
        if (input.expectedHeadOid !== github.head) return Response.json({ errors: [{ message: 'Expected branch to point to another commit' }] });
        for (const file of input.fileChanges.additions) github.files.set(file.path, Buffer.from(file.contents, 'base64').toString('utf8'));
        github.head = oid();
        return Response.json({ data: { createCommitOnBranch: { commit: { oid: github.head } } } });
      }
      return Response.json({ data: { repository: {
        batch_0: { status: { contexts: [] } },
        batch_1: { checkSuites: { nodes: [{ checkRuns: { nodes: github.checkRuns.map(run => ({ ...run, detailsUrl: 'https://ci.example.test/run', summary: null })) } }] } }
      } } });
    }
    return new Response('unexpected', { status: 500 });
  }) as unknown as typeof fetch;

  const env = { DB: d1, BETTER_AUTH_SECRET: 'test-secret-for-mcp', GITHUB_APP_ID: 'fake-app', GITHUB_APP_PRIVATE_KEY: privateKey, RESEND_API_KEY: 'fake', EMAIL_FROM: 'Login <login@example.test>', ASSETS: { fetch: () => new Response('asset') } } as unknown as Env;
  const sessions: Record<string, { id: string; siteSlug: string }> = { 'member-a': { id: 'a-user', siteSlug: 'a' }, 'member-a-on-b': { id: 'a-user', siteSlug: 'b' } };
  const handler = createHandler(async request => {
    const session = sessions[request.headers.get('Authorization')?.replace('Bearer ', '') ?? ''];
    return session ? { id: session.id, name: 'A', email: 'a@example.test', sessionId: 's', siteSlug: session.siteSlug } : undefined;
  });
  const { ctx, flush } = createExecutionContext();
  const call = (path: string, init: RequestInit = {}) => handler(new Request(ORIGIN + path, init), env, ctx);
  const form = (path: string, values: Record<string, string>) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values).toString() });

  async function register(redirectUris = [REDIRECT]) {
    const response = await call('/oauth/register', { method: 'POST', body: JSON.stringify({ client_name: 'Test App', redirect_uris: redirectUris }) });
    return (await response.json() as { client_id: string }).client_id;
  }
  const authorizeQuery = (clientId: string, challenge: string, extra: Record<string, string> = {}) => new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    scope: 'content:read content:write', state: 'xyz', resource: `${ORIGIN}/a/mcp`, ...extra
  }).toString();
  const consent = (path: 'request' | 'decision', query: string, body: Record<string, unknown> = {}, session = 'member-a') =>
    call('/oauth/authorize/' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + session, 'X-Login-Language': 'en' }, body: JSON.stringify({ query, ...body }) });
  /** What the consent screen does: show the request, then decide with the review it was shown. */
  const approve = async (query: string, body: Record<string, unknown> = {}) => {
    const { review } = await (await consent('request', query)).json() as { review: string };
    return consent('decision', query, { decision: 'approve', review, ...body });
  };

  /** Runs the whole flow and returns the tokens. */
  async function connect(options: { write?: boolean; clientId?: string } = {}) {
    const clientId = options.clientId ?? await register(), { verifier, challenge } = pkce();
    const decision = await (await approve(authorizeQuery(clientId, challenge), { write: options.write ?? true })).json() as { redirect: string };
    const code = new URL(decision.redirect).searchParams.get('code')!;
    const response = await form('/oauth/token', { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${ORIGIN}/a/mcp` });
    return { clientId, code, verifier, ...await response.json() as { access_token: string; refresh_token: string; scope: string } };
  }

  let id = 0;
  const rpc = (token: string, method: string, params?: unknown, slug = 'a') => call(`/${slug}/mcp`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
  });
  async function tool(token: string, name: string, args: unknown = {}) {
    const response = await rpc(token, 'tools/call', { name, arguments: args });
    const body = await response.json() as { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
    return { status: response.status, error: body.error, isError: !!body.result?.isError, data: body.result ? JSON.parse(body.result.content[0].text) : undefined };
  }
  return { db: db as Database, env, github, cimd, call, form, register, authorizeQuery, consent, approve, connect, rpc, tool, flush };
}
