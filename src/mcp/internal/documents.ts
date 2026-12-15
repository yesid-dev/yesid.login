/**
 * A Content file as data: JSON as it is, Markdown as its front matter plus `body`. Changes arrive as JSON Merge Patches
 * (RFC 7386) and are checked against the Site schema before anything is written. Only what changes is checked, so a
 * value already in the file stays valid even if it predates a rule; anything new must follow every rule.
 */
import { parse, stringify } from 'yaml';
import type { Field, Format } from './schema.ts';

export type Data = Record<string, unknown>;
export interface Issue { field: string; reason: string }
export interface CheckContext { defaultLocale: boolean; media: ReadonlySet<string> }

const FRONT_MATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)([\s\S]*)$/;
/** As the Editor writes YAML, with YAML 1.1 quoting so values such as dates or `yes` stay strings for every reader. */
const YAML_OUTPUT = { version: '1.1', indent: 2, indentSeq: true, lineWidth: 0, defaultKeyType: 'PLAIN', defaultStringType: 'PLAIN', singleQuote: true } as const;
const isRecord = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseFile(format: Format, source: string): Data | undefined {
  try {
    if (format === 'json') { const data = JSON.parse(source) as unknown; return isRecord(data) ? data : undefined; }
    const match = FRONT_MATTER.exec(source);
    const front = match?.[1] ? parse(match[1], { maxAliasCount: 50 }) as unknown ?? {} : {};
    if (!isRecord(front)) return undefined;
    const body = (match ? match[2] : source).replace(/\r?\n$/, '');
    return body ? { ...front, body } : { ...front };
  } catch { return undefined; }
}

/** Keys in the schema's order, which is the order the Editor saves in, then any others as they were. */
function ordered(fields: readonly Field[] | undefined, value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => ordered(fields, item));
  if (!isRecord(value) || !fields) return value;
  const result: Data = {};
  for (const field of fields) if (field.name in value) result[field.name] = orderedField(field, value[field.name]);
  for (const [key, item] of Object.entries(value)) if (!(key in result)) result[key] = item;
  return result;
}
const orderedField = (field: Field, value: unknown): unknown =>
  field.fields ? ordered(field.fields, value) : field.field && Array.isArray(value) ? value.map(item => orderedField(field.field!, item)) : value;

export function serializeFile(format: Format, fields: readonly Field[], data: Data): string {
  const sorted = ordered(fields, data) as Data;
  if (format === 'json') return JSON.stringify(sorted, null, 2) + '\n';
  const { body, ...front } = sorted;
  const yaml = Object.keys(front).length ? stringify(front, YAML_OUTPUT) : '';
  return `---\n${yaml}---\n${typeof body === 'string' && body ? body.replace(/\n*$/, '\n') : ''}`;
}

/** RFC 7386: objects merge, `null` removes a key, anything else replaces. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isRecord(patch)) return patch;
  const result: Data = isRecord(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    // Defined, not assigned: a key such as `__proto__` stays a plain (and refused) field, never a prototype.
    else Object.defineProperty(result, key, { value: mergePatch(Object.hasOwn(result, key) ? result[key] : undefined, value), enumerable: true, writable: true, configurable: true });
  }
  return result;
}

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
}

const empty = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?$/;
const validDate = (value: string) => DATE.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value);
const validDateTime = (value: string) => { const match = DATE_TIME.exec(value); return !!match && validDate(match[1]) && !Number.isNaN(Date.parse(value)); };
/** A patterned value is tested only up to this length, so even a slow pattern cannot run for long. */
const patternLimit = (field: Field) => Math.min(field.maxLength ?? 1024, 4096);
/** Booleans always have a value in the Editor (false), so leaving one out is never a missing answer. */
const mustBeGiven = (field: Field) => field.required && field.supported && !field.readonly && field.widget !== 'boolean';

function checkCount(field: Field, length: number, at: string, issues: Issue[]) {
  if (field.min !== undefined && length < field.min) issues.push({ field: at, reason: `needs at least ${field.min} items` });
  if (field.max !== undefined && length > field.max) issues.push({ field: at, reason: `allows at most ${field.max} items` });
}

function checkScalar(field: Field, value: unknown, at: string, issues: Issue[], context: CheckContext) {
  switch (field.widget) {
    case 'string': case 'text': case 'richtext': case 'markdown': case 'color': {
      if (typeof value !== 'string') { issues.push({ field: at, reason: 'must be text' }); return; }
      if (field.required && !value.trim()) issues.push({ field: at, reason: 'cannot be empty' });
      if (field.minLength !== undefined && value.length < field.minLength) issues.push({ field: at, reason: `needs at least ${field.minLength} characters` });
      if (field.maxLength !== undefined && value.length > field.maxLength) issues.push({ field: at, reason: `allows at most ${field.maxLength} characters` });
      if (field.pattern && value) {
        if (value.length > patternLimit(field)) issues.push({ field: at, reason: `allows at most ${patternLimit(field)} characters` });
        else if (!new RegExp(field.pattern.regex).test(value)) issues.push({ field: at, reason: field.pattern.message || `must match ${field.pattern.regex}` });
      }
      return;
    }
    case 'image': case 'file': {
      if (typeof value !== 'string' || (value && !context.media.has(value))) issues.push({ field: at, reason: 'must be the public path of an existing media file (see list_media), or empty when optional' });
      return;
    }
    case 'datetime': case 'date': {
      if (typeof value !== 'string' || (field.dateOnly ? !validDate(value) : !validDateTime(value))) issues.push({ field: at, reason: field.dateOnly ? 'must be a date as YYYY-MM-DD' : 'must be an ISO 8601 date and time, such as 2026-03-01T09:30:00Z' });
      return;
    }
    case 'select': {
      // Each option keeps its own type: "2" and 2 are different values in the file.
      if (!field.options!.some(option => option.value === value)) issues.push({ field: at, reason: `must be one of: ${field.options!.map(option => JSON.stringify(option.value)).join(', ')}` });
      return;
    }
    case 'boolean': if (typeof value !== 'boolean') issues.push({ field: at, reason: 'must be true or false' }); return;
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value) || (field.valueType === 'int' && !Number.isInteger(value))) { issues.push({ field: at, reason: field.valueType === 'int' ? 'must be a whole number' : 'must be a number' }); return; }
      if (field.min !== undefined && value < field.min) issues.push({ field: at, reason: `must be at least ${field.min}` });
      if (field.max !== undefined && value > field.max) issues.push({ field: at, reason: `must be at most ${field.max}` });
    }
  }
}

/**
 * `scoped` is true where per-field language rules apply: the document and the objects in it. A list is translated as one
 * whole value, so its items are not scoped.
 */
function checkValue(field: Field, next: unknown, previous: unknown, at: string, issues: Issue[], context: CheckContext, scoped: boolean) {
  if (same(next, previous)) return;
  if (!field.supported || field.readonly) { issues.push({ field: at, reason: field.readonly ? 'is read-only' : `uses the ${field.widget} widget, which only the Editor can change` }); return; }
  if (empty(next) && field.widget !== 'list') {
    if (field.required) issues.push({ field: at, reason: 'is required' });
    return;
  }
  if (field.widget === 'object') {
    if (!isRecord(next)) { issues.push({ field: at, reason: 'must be an object' }); return; }
    checkFields(field.fields!, next, isRecord(previous) ? previous : undefined, at + '.', issues, context, scoped);
    return;
  }
  if (field.widget === 'list' || field.multiple) {
    if (next === undefined || next === null) { if (field.required) issues.push({ field: at, reason: 'is required' }); return; }
    if (!Array.isArray(next)) { issues.push({ field: at, reason: 'must be a list' }); return; }
    if (field.required && field.widget === 'list' && field.min === undefined && !next.length) issues.push({ field: at, reason: 'needs at least one item' });
    checkCount(field, next.length, at, issues);
    const before = Array.isArray(previous) ? previous : [];
    next.forEach((item, index) => {
      const where = `${at}[${index}]`;
      if (same(item, before[index])) return;
      if (field.widget !== 'list') checkScalar(field, item, where, issues, context);
      else if (field.fields) {
        if (!isRecord(item)) issues.push({ field: where, reason: 'must be an object' });
        else checkFields(field.fields, item, isRecord(before[index]) ? before[index] as Data : undefined, where + '.', issues, context, false);
      } else if (field.field) checkValue({ ...field.field, required: true }, item, before[index], where, issues, context, false);
      else if (typeof item !== 'string') issues.push({ field: where, reason: 'must be text' });
    });
    return;
  }
  checkScalar(field, next, at, issues, context);
}

/** `previous` is undefined when the object itself is new: a new file, list item or nested object. */
function checkFields(fields: readonly Field[], next: Data, previous: Data | undefined, prefix: string, issues: Issue[], context: CheckContext, scoped: boolean) {
  const known = new Set(fields.map(field => field.name));
  for (const key of Object.keys(next)) {
    if (!known.has(key) && !same(next[key], previous?.[key])) issues.push({ field: prefix + key, reason: 'is not a field of this document' });
  }
  for (const field of fields) {
    const at = prefix + field.name, value = next[field.name], before = previous?.[field.name];
    // Untranslated fields live in the default language's file only.
    if (scoped && !context.defaultLocale && field.i18n === 'none') {
      if (!same(value, before)) issues.push({ field: at, reason: 'is stored only in the default language file' });
      continue;
    }
    if (value === undefined && before === undefined) {
      // Something new must give every required field; a field already missing from an existing object stays tolerated.
      if (previous === undefined && mustBeGiven(field)) issues.push({ field: at, reason: 'is required' });
      continue;
    }
    checkValue(field, value, before, at, issues, context, scoped);
  }
}

/** Every rule a changed document breaks; empty when it may be written. `previous` is undefined for a new file. */
export function checkDocument(fields: readonly Field[], next: Data, previous: Data | undefined, context: CheckContext): Issue[] {
  const issues: Issue[] = [];
  checkFields(fields, next, previous, '', issues, context, true);
  return issues;
}
