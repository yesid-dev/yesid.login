/**
 * The tools, the same for every Site: they learn the Site from its own `cms/config.yml`. Reading needs `content:read`;
 * `update_content` needs `content:write`. People, sign-in settings, Site retirement and uploads are never offered.
 */
import { z } from 'zod';
import { siteConfig, type ClientSite, type Env } from './host.ts';
import { blobSha, commit, commitRequest, latestCommit, readText, Refused, snapshot, Unavailable, type Snapshot } from './content.ts';
import { checkDocument, mergePatch, parseFile, same, serializeFile, type Data, type Issue } from './documents.ts';
import { describeSchema, entryPath, locate, pagePaths, readSchema, type Field, type Folder, type Located, type Page, type SiteSchema } from './schema.ts';
import { publishStatus } from './status.ts';
import type { CallAnswer, Endpoint, ToolListing, ToolResult } from './protocol.ts';
import { SCOPE_WRITE, type Scope } from './metadata.ts';

export interface ToolContext {
  env: Env; ctx: ExecutionContext; origin: string; site: ClientSite; userId: string; clientName: string; clientHost: string;
  /** Spends one save from this Connection's write budget; false when it is spent. */
  claimWrite: () => Promise<boolean>;
}
type Outcome = { ok: true; data: Record<string, unknown> } | { ok: false; failure: Record<string, unknown> };
const done = (data: Record<string, unknown>): Outcome => ({ ok: true, data });
const failed = (error: string, message: string, extra: Record<string, unknown> = {}): Outcome => ({ ok: false, failure: { error, message, ...extra } });

const NEW_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const EMAIL = /[^\s<>@]+@[^\s<>@]+/g;
const MAX_FILES = 30;

async function loadSchema(context: ToolContext): Promise<SiteSchema | Outcome> {
  const response = await siteConfig(new Request(`${context.origin}/${context.site.slug}/config.yml`), context.env, context.site, await caches.open('site-config'));
  if (!response.ok) { await response.body?.cancel(); return failed('CONFIG_UNAVAILABLE', 'The Site configuration could not be read from GitHub. Try again in a moment.'); }
  try { return readSchema(await response.text(), context.site); }
  catch { return failed('CONFIG_UNREADABLE', 'The Site configuration (cms/config.yml) could not be understood.'); }
}

const findPage = (schema: SiteSchema, collection: string, name: string) => schema.pages.find(page => page.collection === collection && page.name === name);
const findFolder = (schema: SiteSchema, name: string) => schema.folders.find(folder => folder.name === name);
const localesOf = (schema: SiteSchema, doc: Page | Folder, locale?: string) => !doc.localized ? [schema.defaultLocale] : locale ? [locale] : schema.locales;

/** Media files the Site already has, by the public path image fields store. */
function mediaOf(schema: SiteSchema, snap: Snapshot): Map<string, string> {
  const media = new Map<string, string>();
  if (!schema.mediaFolder) return media;
  for (const path of snap.files.keys()) if (path.startsWith(schema.mediaFolder + '/')) media.set(schema.publicFolder + path.slice(schema.mediaFolder.length), path);
  return media;
}

async function readFiles(context: ToolContext, snap: Snapshot, doc: Page | Folder, files: { locale: string; path: string }[]) {
  return Promise.all(files.map(async ({ locale, path }) => {
    const sha = snap.files.get(path);
    if (!sha) return { locale, path, missing: true };
    const data = parseFile(doc.format, await readText(context, snap, path));
    return data ? { locale, path, sha, data } : { locale, path, sha, error: 'This file could not be parsed.' };
  }));
}

/** The files of each folder entry on the branch, by slug. */
function entriesOf(schema: SiteSchema, snap: Snapshot, folder: Folder) {
  const entries = new Map<string, { locale: string; path: string; sha: string }[]>();
  for (const [path, sha] of snap.files) {
    const found = locate(schema, path);
    if (found?.doc !== folder || !found.slug) continue;
    entries.set(found.slug, [...entries.get(found.slug) ?? [], { locale: found.locale, path, sha }]);
  }
  return [...entries].sort(([a], [b]) => a.localeCompare(b));
}

interface Change { path: string; sha: string | null; patch: Record<string, unknown> }
interface Planned { path: string; found: Located; next: Data; previous?: Data; text: string; before?: string }

const docKey = (found: Located) => found.doc.kind === 'page' ? `page:${(found.doc as Page).collection}/${found.doc.name}` : `entry:${found.doc.name}/${found.slug}`;
const docPaths = (schema: SiteSchema, found: Located) => found.doc.kind === 'page' ? pagePaths(schema, found.doc as Page)
  : (found.doc.localized ? schema.locales : [schema.defaultLocale]).map(locale => ({ locale, path: entryPath(schema, found.doc as Folder, found.slug!, locale) }));

/** Where fields shared by every language sit: at the top or inside objects. A list is translated as one whole value. */
function sharedPaths(fields: readonly Field[], prefix: string[] = []): string[][] {
  return fields.flatMap(field => field.i18n === 'duplicate' ? [[...prefix, field.name]]
    : field.widget === 'object' && field.fields ? sharedPaths(field.fields, [...prefix, field.name]) : []);
}
const valueAt = (data: Data | undefined, path: string[]) => path.reduce<unknown>((value, key) => typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Data)[key] : undefined, data);

/** Whether a planned edit touched a shared field or created the file or an ancestor object holding it. */
function touchedShared(item: Planned, path: string[]): boolean {
  if (item.previous === undefined) return true;
  if (!same(valueAt(item.next, path), valueAt(item.previous, path))) return true;
  for (let depth = 1; depth < path.length; depth++) {
    const ancestor = path.slice(0, depth);
    const before = valueAt(item.previous, ancestor), after = valueAt(item.next, ancestor);
    if ((typeof before !== 'object' || before === null || Array.isArray(before)) && typeof after === 'object' && after !== null && !Array.isArray(after)) return true;
  }
  return false;
}

/** Fields shared by every language must match across every existing language file, including untouched siblings. */
async function checkShared(context: ToolContext, schema: SiteSchema, snap: Snapshot, planned: Planned[]): Promise<Issue[]> {
  const issues: Issue[] = [], groups = new Map<string, Planned[]>();
  for (const item of planned) if (item.found.doc.localized) groups.set(docKey(item.found), [...groups.get(docKey(item.found)) ?? [], item]);
  for (const items of groups.values()) {
    const paths = sharedPaths(items[0].found.doc.fields);
    if (!paths.length || !paths.some(path => items.some(item => touchedShared(item, path)))) continue;
    const untouched: { file: string; data: Data | undefined }[] = [];
    for (const { path: file } of docPaths(schema, items[0].found)) {
      if (!snap.files.has(file) || items.some(item => item.path === file)) continue;
      untouched.push({ file, data: parseFile(items[0].found.doc.format, await readText(context, snap, file)) });
    }
    for (const path of paths) {
      if (!items.some(item => touchedShared(item, path))) continue;
      const field = path.join('.'), expected = valueAt(items[0].next, path);
      if (items.some(item => !same(valueAt(item.next, path), expected))) {
        issues.push({ field, reason: 'is the same in every language: give it the same value in each file' });
      }
      for (const sibling of untouched) {
        if (!sibling.data || !same(valueAt(sibling.data, path), expected)) {
          issues.push({ field, reason: `is the same in every language: also change ${sibling.file} in this call` });
        }
      }
    }
  }
  return issues;
}

const headlineOf = (summary: string | undefined) => (summary ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(EMAIL, '').trim().slice(0, 72) || 'Update content';

async function updateContent(context: ToolContext, schema: SiteSchema, changes: Change[], summary?: string): Promise<Outcome> {
  if (new Set(changes.map(change => change.path)).size !== changes.length) return failed('VALIDATION_FAILED', 'Each file may appear once per call.');
  let snap = await snapshot(context);
  const media = new Set(mediaOf(schema, snap).keys()), issues: (Issue & { path: string })[] = [], conflicts: Record<string, unknown>[] = [], planned: Planned[] = [];
  for (const change of changes) {
    const found = locate(schema, change.path);
    if (!found) { issues.push({ path: change.path, field: '', reason: 'is not a Content file described by the Site schema' }); continue; }
    const current = snap.files.get(change.path) ?? null;
    if (current !== change.sha) { conflicts.push({ path: change.path, expected: change.sha, current }); continue; }
    if (current === null) {
      const folder = found.doc.kind === 'folder' ? found.doc as Folder : undefined;
      if (!folder?.create || !NEW_SLUG.test(found.slug ?? '')) { issues.push({ path: change.path, field: '', reason: 'new files can only be entries of a collection that allows them, with a lowercase slug of letters, digits and hyphens' }); continue; }
      const original = entryPath(schema, folder, found.slug!, schema.defaultLocale);
      if (found.locale !== schema.defaultLocale && !snap.files.has(original) && !changes.some(other => other.path === original)) {
        issues.push({ path: change.path, field: '', reason: `create the default language file ${original} first or in the same call` }); continue;
      }
    }
    const before = current === null ? undefined : await readText(context, snap, change.path);
    const previous = before === undefined ? undefined : parseFile(found.doc.format, before);
    if (before !== undefined && !previous) { issues.push({ path: change.path, field: '', reason: 'the current file could not be parsed; change it in the Editor' }); continue; }
    const next = mergePatch(previous ?? {}, change.patch) as Data;
    for (const issue of checkDocument(found.doc.fields, next, previous, { defaultLocale: found.locale === schema.defaultLocale, media })) issues.push({ path: change.path, ...issue });
    planned.push({ path: change.path, found, next, previous, before, text: serializeFile(found.doc.format, found.doc.fields, next) });
  }
  if (conflicts.length) return failed('CONFLICT', 'A file changed since it was read, or does not match the sha given (null means a new file). Nothing was saved. Read the files again, reapply the change, then retry.', { conflicts });
  issues.push(...(await checkShared(context, schema, snap, planned)).map(issue => ({ path: '', ...issue })));
  if (issues.length) return failed('VALIDATION_FAILED', 'Nothing was saved. Fix these fields and retry.', { issues });

  const writes = planned.filter(item => item.text !== item.before);
  if (!writes.length) return done({ unchanged: true, message: 'These values are already saved.' });
  const headline = headlineOf(summary);
  for (let attempt = 0; attempt < 3; attempt++) {
    const oid = await commit(context, context.userId, commitRequest(context.site, snap.head, headline, writes));
    if (oid) {
      context.ctx.waitUntil(context.env.DB.prepare('INSERT INTO edit_log (editor_id, repository, branch, paths, commit_oid, site_slug, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(context.userId, `${context.site.owner}/${context.site.repo}`, context.site.branch, JSON.stringify(writes.map(item => item.path)), oid, context.site.slug,
          `mcp: ${context.clientName} (${context.clientHost})`.slice(0, 200)).run());
      return done({
        commit: oid, files: await Promise.all(writes.map(async item => ({ path: item.path, sha: await blobSha(item.text) }))),
        message: 'Saved in one commit. The Site rebuilds and goes live once its checks pass: call get_publish_status to follow it.'
      });
    }
    // GitHub refused, usually because the branch moved. Retry only if none of these files changed meanwhile.
    const fresh = await snapshot(context);
    if (fresh.head === snap.head) break;
    const moved = changes.filter(change => (fresh.files.get(change.path) ?? null) !== change.sha);
    if (moved.length) return failed('CONFLICT', 'A file changed while saving. Nothing was saved. Read the files again, reapply the change, then retry.', { conflicts: moved.map(change => ({ path: change.path, expected: change.sha, current: fresh.files.get(change.path) ?? null })) });
    snap = fresh;
  }
  return failed('SAVE_FAILED', 'GitHub refused the change. Nothing was saved. Try again in a moment.');
}

interface Tool { name: string; title: string; description: string; write: boolean; input: z.ZodType; run(context: ToolContext, schema: SiteSchema, args: never): Promise<Outcome> }

const locale = z.string().max(20).optional().describe('One language code; all languages when omitted.');
const TOOLS: Tool[] = [
  {
    name: 'get_site_schema', title: 'Site schema', write: false, input: z.strictObject({}),
    description: 'What can be edited on this Site: its languages, pages, collections of entries, and every field with its widget, rules, options and hints. Call it first.',
    run: async (context, schema) => done({ site: { slug: context.site.slug, label: context.site.label }, ...describeSchema(schema) })
  },
  {
    name: 'read_page', title: 'Read a page', write: false, input: z.strictObject({ collection: z.string().max(100), page: z.string().max(100), locale }),
    description: 'The current content of one page in each language, with each file\'s path and sha. Pass the sha to update_content.',
    run: async (context, schema, args: { collection: string; page: string; locale?: string }) => {
      const page = findPage(schema, args.collection, args.page);
      if (!page) return failed('NOT_FOUND', 'No such page. Call get_site_schema for the list.');
      if (args.locale && !schema.locales.includes(args.locale)) return failed('NOT_FOUND', `Unknown language. Languages: ${schema.locales.join(', ')}.`);
      const snap = await snapshot(context), wanted = localesOf(schema, page, args.locale);
      return done({ collection: page.collection, page: page.name, label: page.label, files: await readFiles(context, snap, page, pagePaths(schema, page).filter(file => wanted.includes(file.locale))) });
    }
  },
  {
    name: 'list_entries', title: 'List entries', write: false, input: z.strictObject({ collection: z.string().max(100) }),
    description: 'The entries of a collection (such as blog posts): each slug with its files per language, their paths and shas.',
    run: async (context, schema, args: { collection: string }) => {
      const folder = findFolder(schema, args.collection);
      if (!folder) return failed('NOT_FOUND', 'No such collection. Call get_site_schema for the list.');
      const entries = entriesOf(schema, await snapshot(context), folder);
      return done({ collection: folder.name, entries: entries.slice(0, 500).map(([slug, files]) => ({ slug, files })), ...(entries.length > 500 ? { truncated: true } : {}) });
    }
  },
  {
    name: 'read_entry', title: 'Read an entry', write: false, input: z.strictObject({ collection: z.string().max(100), slug: z.string().max(100), locale }),
    description: 'The current content of one collection entry in each language, with each file\'s path and sha.',
    run: async (context, schema, args: { collection: string; slug: string; locale?: string }) => {
      const folder = findFolder(schema, args.collection);
      if (!folder) return failed('NOT_FOUND', 'No such collection. Call get_site_schema for the list.');
      if (args.locale && !schema.locales.includes(args.locale)) return failed('NOT_FOUND', `Unknown language. Languages: ${schema.locales.join(', ')}.`);
      const snap = await snapshot(context);
      const files = localesOf(schema, folder, args.locale).map(code => ({ locale: code, path: entryPath(schema, folder, args.slug, code) }));
      if (!files.some(file => snap.files.has(file.path) && locate(schema, file.path)?.doc === folder)) return failed('NOT_FOUND', 'No such entry. Call list_entries for the list.');
      return done({ collection: folder.name, slug: args.slug, files: await readFiles(context, snap, folder, files) });
    }
  },
  {
    name: 'list_media', title: 'List media', write: false, input: z.strictObject({}),
    description: 'The media files already on the Site, by the public path image fields store. Files cannot be uploaded here: add new images in the Editor.',
    run: async (context, schema) => {
      const media = [...mediaOf(schema, await snapshot(context))].sort(([a], [b]) => a.localeCompare(b));
      return done({ media: media.slice(0, 1000).map(([value, path]) => ({ value, path })), ...(media.length > 1000 ? { truncated: true } : {}) });
    }
  },
  {
    name: 'update_content', title: 'Change content', write: true,
    input: z.strictObject({
      files: z.array(z.strictObject({
        path: z.string().max(300).describe('A file path from read_page, read_entry, list_entries or get_site_schema.'),
        sha: z.string().regex(/^[0-9a-f]{40}$/).nullable().describe('The sha read for this file; null to create a new collection entry.'),
        patch: z.record(z.string(), z.unknown()).describe('A JSON Merge Patch (RFC 7386) of the file\'s data: objects merge, lists and values replace, null removes an optional field. Markdown text is the "body" field.')
      })).min(1).max(MAX_FILES),
      summary: z.string().max(200).optional().describe('A short description of the change, used as the commit title.')
    }),
    description: 'Changes one or more Content files in one commit, after checking every value against the Site schema. Every file needs the sha you read: if a file changed since, nothing is saved. Fields shared by every language must change in every language file in the same call. Confirm the change with the person first.',
    run: (context, schema, args: { files: Change[]; summary?: string }) => updateContent(context, schema, args.files, args.summary)
  },
  {
    name: 'get_publish_status', title: 'Publish status', write: false, input: z.strictObject({ commit: z.string().regex(/^[0-9a-f]{40}$/).optional() }),
    description: 'The latest commit on the Site\'s branch and whether its checks passed, are running, or failed: success means the change is live or about to be.',
    run: async (context, _schema, args: { commit?: string }) => {
      const latest = await latestCommit(context), oid = args.commit ?? latest.oid;
      return done({
        commit: oid, isLatest: oid === latest.oid, latest: { commit: latest.oid, title: latest.headline.replace(EMAIL, ''), date: latest.date },
        ...await publishStatus(context.env, context.site, context.ctx, oid)
      });
    }
  }
];

const toolResult = (outcome: Outcome): ToolResult => outcome.ok
  ? { content: [{ type: 'text', text: JSON.stringify(outcome.data, null, 2) }], structuredContent: outcome.data }
  : { isError: true, content: [{ type: 'text', text: JSON.stringify(outcome.failure, null, 2) }] };

const listing = (tool: Tool): ToolListing => {
  const { $schema: _dropped, ...inputSchema } = z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  return {
    name: tool.name, title: tool.title, description: tool.description, inputSchema,
    annotations: { title: tool.title, readOnlyHint: !tool.write, destructiveHint: false, idempotentHint: !tool.write, openWorldHint: false }
  };
};

export function endpoint(context: ToolContext, scopes: Scope[], challenge: string): Endpoint {
  const canWrite = scopes.includes(SCOPE_WRITE);
  const allowed = (tool: Tool) => !tool.write || canWrite;
  return {
    instructions: `Content of the "${context.site.label}" website, through Login (${context.origin}). Call get_site_schema first. Read a page or entry before changing it and pass each file's sha to update_content. Confirm every change with the person before saving: each update_content call is one commit that publishes the Site. People, sign-in settings, the Site itself and image uploads are managed only on the web.`,
    listTools: () => TOOLS.filter(allowed).map(listing),
    async callTool(name, args): Promise<CallAnswer> {
      const tool = TOOLS.find(candidate => candidate.name === name);
      if (!tool) return { kind: 'unknown_tool' };
      if (!allowed(tool)) return { kind: 'forbidden', challenge };
      const parsed = tool.input.safeParse(args);
      if (!parsed.success) return { kind: 'result', result: toolResult(failed('VALIDATION_FAILED', 'Invalid arguments.', { issues: parsed.error.issues.map(issue => ({ field: issue.path.join('.'), reason: issue.message })) })) };
      if (tool.write && !await context.claimWrite()) return { kind: 'result', result: toolResult(failed('RATE_LIMITED', 'Too many changes through this connection for now. Nothing was saved. Try again later.')) };
      try {
        const schema = await loadSchema(context);
        if ('ok' in schema) return { kind: 'result', result: toolResult(schema) };
        return { kind: 'result', result: toolResult(await tool.run(context, schema, parsed.data as never)) };
      } catch (error) {
        if (error instanceof Unavailable) return { kind: 'result', result: toolResult(failed('GITHUB_UNAVAILABLE', 'GitHub could not be reached. Nothing was changed. Try again in a moment.')) };
        if (error instanceof Refused) {
          console.error('MCP guard refusal', name);
          return { kind: 'result', result: toolResult(failed('REFUSED', 'Login refused this request. Nothing was changed.')) };
        }
        throw error;
      }
    }
  };
}
