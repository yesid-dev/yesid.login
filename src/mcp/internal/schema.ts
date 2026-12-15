/**
 * The Site's own `cms/config.yml`, read as the Editor reads it, turned into what an AI app can act on: its pages (file
 * collections), its folders of entries, their fields, and where each language's file lives. Only documents whose files
 * are Content files appear; anything this gateway cannot read or write safely is listed as unsupported instead.
 */
import { parse } from 'yaml';
import { isContentPath, type ClientSite } from './host.ts';

/** How a top-level field behaves across languages: its own value per language, one shared value, or default language only. */
export type I18nMode = 'translate' | 'duplicate' | 'none';
export type Format = 'json' | 'frontmatter';

export interface Field {
  name: string; label: string; widget: string; hint?: string; required: boolean; i18n: I18nMode; readonly: boolean;
  /** False for widgets this gateway cannot check, such as relations or code: their values stay as they are. */
  supported: boolean;
  options?: { value: string | number; label: string }[]; multiple?: boolean; min?: number; max?: number; minLength?: number; maxLength?: number;
  pattern?: { regex: string; message: string }; valueType?: string; format?: string; dateOnly?: boolean;
  fields?: Field[]; field?: Field;
}
interface DocumentBase { name: string; label: string; format: Format; localized: boolean; fields: Field[] }
export interface Page extends DocumentBase { kind: 'page'; collection: string; collectionLabel: string; file: string }
export interface Folder extends DocumentBase { kind: 'folder'; folder: string; extension: string; create: boolean; identifierField?: string }
export interface SiteSchema {
  locales: string[]; defaultLocale: string; mediaFolder: string; publicFolder: string;
  pages: Page[]; folders: Folder[]; unsupported: string[];
}
export interface Located { doc: Page | Folder; locale: string; slug?: string }

const SUPPORTED = new Set(['string', 'text', 'richtext', 'markdown', 'color', 'image', 'file', 'datetime', 'date', 'select', 'boolean', 'number', 'object', 'list']);
const LOCALE = /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a configured pattern could backtrack for a long time: backreferences, a repeated group holding a repetition or
 * alternation (`(a+)+`, `(\d\D*){10}`, `(a|ab)*`), unanchored starts/branches counted as an implicit `.*?`, more than
 * two total variable-length quantifiers, or `totalVar * 2 + optional > 6`. Such fields stay read-only.
 */
export function riskyPattern(source: string): boolean {
  if (/\\(?:[1-9]|k<)/.test(source)) return true;
  const plain = source.replace(/\\./g, 'x').replace(/\[(?:\\.|[^\]\\])*\]/g, 'x');
  const stack: { inner: boolean }[] = [];
  let variable = 0, optional = 0, unanchored = !plain.startsWith('^');
  const overBudget = () => { const total = variable + Number(unanchored); return total > 2 || total * 2 + optional > 6; };
  for (let index = 0; index < plain.length; index++) {
    const char = plain[index];
    if (char === '(') stack.push({ inner: false });
    else if (char === ')') {
      const group = stack.pop();
      const repeated = /^[*+{]/.test(plain.slice(index + 1));
      if (group?.inner && repeated) return true;
      if (group?.inner || repeated) { if (stack.length) stack[stack.length - 1].inner = true; }
    } else if (char === '*' || char === '+') {
      variable++;
      if (overBudget()) return true;
      if (stack.length) stack[stack.length - 1].inner = true;
    } else if (char === '{') {
      const match = /^\{(\d+)(,(\d*))?\}/.exec(plain.slice(index));
      if (match) {
        if (match[2] && (!match[3] || Number(match[1]) !== Number(match[3]))) { variable++; if (overBudget()) return true; }
        if (stack.length) stack[stack.length - 1].inner = true;
        index += match[0].length - 1;
      }
    } else if (char === '|') {
      if (!stack.length && plain[index + 1] !== '^') { unanchored = true; if (overBudget()) return true; }
      if (stack.length) stack[stack.length - 1].inner = true;
    } else if (char === '?' && !['(', '*', '+', '?', '}'].includes(plain[index - 1] ?? '')) {
      optional++;
      if (overBudget()) return true;
      if (stack.length) stack[stack.length - 1].inner = true;
    }
  }
  return overBudget();
}

function readField(raw: unknown, inherited: I18nMode): Field | undefined {
  if (!isRecord(raw) || typeof raw.name !== 'string' || !raw.name) return undefined;
  const widget = typeof raw.widget === 'string' ? raw.widget : 'string';
  const i18n: I18nMode = raw.i18n === true || raw.i18n === 'translate' ? 'translate' : raw.i18n === 'duplicate' ? 'duplicate'
    : raw.i18n === false || raw.i18n === 'none' ? 'none' : inherited;
  const field: Field = {
    name: raw.name, label: text(raw.label) ?? raw.name, widget, required: raw.required !== false, i18n, readonly: raw.readonly === true,
    supported: SUPPORTED.has(widget), ...(text(raw.hint) ? { hint: raw.hint as string } : {})
  };
  if (widget === 'select' && Array.isArray(raw.options)) {
    field.options = raw.options.flatMap(option => typeof option === 'string' || typeof option === 'number' ? [{ value: option, label: String(option) }]
      : isRecord(option) && (typeof option.value === 'string' || typeof option.value === 'number') ? [{ value: option.value, label: text(option.label) ?? String(option.value) }] : []);
  }
  if (widget === 'select' && !field.options?.length) field.supported = false;
  if (raw.multiple === true) field.multiple = true;
  for (const [key, target] of [['min', 'min'], ['max', 'max'], ['minlength', 'minLength'], ['maxlength', 'maxLength']] as const) {
    const value = widget === 'number' && typeof raw[key] === 'number' ? raw[key] as number : count(raw[key]);
    if (value !== undefined) field[target] = value;
  }
  if (Array.isArray(raw.pattern) && typeof raw.pattern[0] === 'string') field.pattern = { regex: raw.pattern[0], message: String(raw.pattern[1] ?? '') };
  else if (typeof raw.pattern === 'string') field.pattern = { regex: raw.pattern, message: '' };
  if (field.pattern) { try { new RegExp(field.pattern.regex); if (riskyPattern(field.pattern.regex)) field.supported = false; } catch { field.supported = false; } }
  if (widget === 'number') field.valueType = typeof raw.value_type === 'string' ? raw.value_type : 'int';
  if (widget === 'datetime' || widget === 'date') {
    if (typeof raw.format === 'string') field.format = raw.format;
    field.dateOnly = field.format === 'YYYY-MM-DD' || (!field.format && (raw.time_format === false || widget === 'date'));
    // Only YYYY-MM-DD and ISO 8601 can be checked here; other stored formats are left to the Editor.
    if (field.format && field.format !== 'YYYY-MM-DD') field.supported = false;
  }
  if (widget === 'object') {
    field.fields = Array.isArray(raw.fields) ? raw.fields.flatMap(child => readField(child, i18n) ?? []) : [];
    if (!field.fields.length || isRecord(raw.types) || Array.isArray(raw.types)) field.supported = false;
  }
  if (widget === 'list') {
    if (Array.isArray(raw.types)) field.supported = false;
    else if (Array.isArray(raw.fields)) field.fields = raw.fields.flatMap(child => readField(child, i18n) ?? []);
    else if (isRecord(raw.field)) field.field = readField(raw.field, i18n);
  }
  return field;
}

const fieldsOf = (raw: unknown) => Array.isArray(raw) ? raw.flatMap(field => readField(field, 'none') ?? []) : [];

/** Content files are JSON or Markdown with YAML front matter; other formats are left to the Editor. */
function formatOf(declared: unknown, path: string): Format | undefined {
  if (path.endsWith('.json')) return declared === undefined || declared === 'json' ? 'json' : undefined;
  if (path.endsWith('.md')) return declared === undefined || declared === 'frontmatter' || declared === 'yaml-frontmatter' ? 'frontmatter' : undefined;
  return undefined;
}

/** Parses the configuration text. Throws when it is not a YAML mapping with collections. */
export function readSchema(source: string, site: ClientSite): SiteSchema {
  const config = parse(source, { maxAliasCount: 50 }) as unknown;
  if (!isRecord(config) || !Array.isArray(config.collections)) throw new Error('Unreadable configuration');
  const i18n = isRecord(config.i18n) ? config.i18n : undefined;
  const locales = Array.isArray(i18n?.locales) ? i18n.locales.filter((locale): locale is string => typeof locale === 'string' && LOCALE.test(locale)) : [];
  const defaultLocale = typeof i18n?.default_locale === 'string' && locales.includes(i18n.default_locale) ? i18n.default_locale : locales[0] ?? '';
  const structure = i18n?.structure ?? 'multiple_files';
  const mediaFolder = (text(config.media_folder) ?? '').replace(/^\/+|\/+$/g, '');
  const publicFolder = (text(config.public_folder) ?? '/' + mediaFolder).replace(/\/+$/, '');
  const schema: SiteSchema = { locales, defaultLocale, mediaFolder, publicFolder, pages: [], folders: [], unsupported: [] };
  const localizedBy = (value: unknown) => !!value && locales.length > 0;
  const refuse = (what: string, why: string) => schema.unsupported.push(`${what}: ${why}`);

  for (const collection of config.collections) {
    if (!isRecord(collection) || typeof collection.name !== 'string') continue;
    const collectionLabel = text(collection.label) ?? collection.name;
    const collectionLocalized = localizedBy(collection.i18n);
    if (collectionLocalized && structure !== 'multiple_files') { refuse(collection.name, `i18n structure ${String(structure)} is not supported`); continue; }
    if (Array.isArray(collection.files)) {
      for (const file of collection.files) {
        if (!isRecord(file) || typeof file.name !== 'string' || typeof file.file !== 'string') continue;
        const what = `${collection.name}/${file.name}`, template = file.file;
        const localized = collectionLocalized && file.i18n !== false && template.includes('{{locale}}');
        const format = formatOf(file.format ?? collection.format, template);
        const samples = localized ? locales.map(locale => template.replaceAll('{{locale}}', locale)) : [template];
        if (!format) refuse(what, 'only JSON and Markdown files are supported');
        else if (/{{(?!locale}})/.test(template) || !samples.every(path => isContentPath(path, site))) refuse(what, 'not a Content file');
        else schema.pages.push({ kind: 'page', collection: collection.name, collectionLabel, name: file.name, label: text(file.label) ?? file.name, file: template, format, localized, fields: fieldsOf(file.fields) });
      }
      continue;
    }
    if (typeof collection.folder === 'string') {
      const folder = collection.folder.replace(/^\/+|\/+$/g, '');
      const extension = text(collection.extension) ?? (collection.format === 'json' ? 'json' : 'md');
      const format = formatOf(collection.format, `x.${extension}`);
      const sample = `${folder}/example${collectionLocalized ? '.' + defaultLocale : ''}.${extension}`;
      if (!format) refuse(collection.name, 'only JSON and Markdown files are supported');
      else if (collection.path !== undefined || collection.nested !== undefined || collection.filter !== undefined) refuse(collection.name, 'custom paths, nesting and filters are not supported');
      else if (!isContentPath(sample, site)) refuse(collection.name, 'not Content files');
      else schema.folders.push({
        kind: 'folder', name: collection.name, label: text(collection.label) ?? collection.name, folder, extension, format, localized: collectionLocalized,
        create: collection.create === true, ...(text(collection.identifier_field) ? { identifierField: collection.identifier_field as string } : {}), fields: fieldsOf(collection.fields)
      });
    }
  }
  return schema;
}

/** Every language's file of a page, or one file when it is not translated. */
export const pagePaths = (schema: SiteSchema, page: Page) =>
  page.localized ? schema.locales.map(locale => ({ locale, path: page.file.replaceAll('{{locale}}', locale) })) : [{ locale: schema.defaultLocale, path: page.file }];

export const entryPath = (schema: SiteSchema, folder: Folder, slug: string, locale: string) =>
  `${folder.folder}/${slug}${folder.localized ? '.' + locale : ''}.${folder.extension}`;

/** The document and language a Content file path belongs to, or undefined when the schema does not describe it. */
export function locate(schema: SiteSchema, path: string): Located | undefined {
  for (const page of schema.pages) {
    const match = pagePaths(schema, page).find(candidate => candidate.path === path);
    if (match) return { doc: page, locale: match.locale };
  }
  for (const folder of schema.folders) {
    const locales = folder.localized ? `\\.(${schema.locales.map(escape).join('|')})` : '()';
    const match = new RegExp(`^${escape(folder.folder)}/([\\w~-][\\w.~-]*?)${locales}\\.${escape(folder.extension)}$`).exec(path);
    if (match) return { doc: folder, locale: match[2] || schema.defaultLocale, slug: match[1] };
  }
  return undefined;
}

/** The compact form an AI app reads: no internal flags, defaults left out. */
function describeField(field: Field): Record<string, unknown> {
  return {
    name: field.name, label: field.label, widget: field.widget,
    ...(field.hint ? { hint: field.hint } : {}),
    ...(field.required ? {} : { required: false }),
    ...(field.readonly || !field.supported ? { editable: false } : {}),
    ...(field.i18n === 'duplicate' ? { i18n: 'same value in every language' } : field.i18n === 'none' ? { i18n: 'default language only' } : {}),
    ...(field.options ? { options: field.options } : {}),
    ...(field.multiple ? { multiple: true } : {}),
    ...(field.min !== undefined ? { min: field.min } : {}), ...(field.max !== undefined ? { max: field.max } : {}),
    ...(field.minLength !== undefined ? { minLength: field.minLength } : {}), ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
    ...(field.pattern ? { pattern: field.pattern.regex, patternMessage: field.pattern.message } : {}),
    ...(field.valueType ? { valueType: field.valueType } : {}),
    ...(field.dateOnly ? { format: 'YYYY-MM-DD' } : field.format ? { format: field.format } : {}),
    ...(field.fields ? { fields: field.fields.map(describeField) } : {}),
    ...(field.field ? { item: describeField(field.field) } : {})
  };
}

export function describeSchema(schema: SiteSchema) {
  return {
    locales: schema.locales, defaultLocale: schema.defaultLocale,
    media: { folder: schema.mediaFolder, publicPath: schema.publicFolder, note: 'Image fields take the public path of an existing file from list_media.' },
    pages: schema.pages.map(page => ({
      collection: page.collection, collectionLabel: page.collectionLabel, name: page.name, label: page.label, format: page.format,
      files: pagePaths(schema, page), fields: page.fields.map(describeField)
    })),
    collections: schema.folders.map(folder => ({
      name: folder.name, label: folder.label, format: folder.format, canCreate: folder.create,
      entryPath: `${folder.folder}/<slug>${folder.localized ? '.<locale>' : ''}.${folder.extension}`,
      ...(folder.identifierField ? { identifierField: folder.identifierField } : {}), fields: folder.fields.map(describeField)
    })),
    ...(schema.unsupported.length ? { unsupported: schema.unsupported } : {})
  };
}
