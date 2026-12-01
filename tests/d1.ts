import { Database } from 'bun:sqlite';
import { readdirSync, readFileSync } from 'node:fs';

export const migrationFiles = () => readdirSync('migrations').filter(name => name.endsWith('.sql')).sort();

export function createTestDb(options: { migrations?: readonly string[] | 'all'; onPrepare?: (sql: string) => void } = {}) {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = !options.migrations || options.migrations === 'all' ? migrationFiles() : options.migrations.map(name => name.endsWith('.sql') ? name : `${name}.sql`);
  for (const file of files) db.exec(readFileSync(`migrations/${file}`, 'utf8'));
  const statement = (sql: string, args: unknown[] = []): unknown => ({
    bind: (...values: unknown[]) => statement(sql, values),
    first: async () => db.query(sql).get(...args as string[]),
    all: async () => ({ results: db.query(sql).all(...args as string[]), meta: db.query('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get() }),
    raw: async () => db.query(sql).values(...args as string[]),
    run: async () => ({ meta: { changes: db.query(sql).run(...args as string[]).changes } })
  });
  // prepare, batch and exec together match the D1 interface Better Auth detects.
  const d1 = {
    prepare: (sql: string) => { options.onPrepare?.(sql); return statement(sql); },
    exec: async (sql: string) => { db.exec(sql); },
    batch: async (statements: { all(): Promise<unknown> }[]) => {
      db.exec('BEGIN');
      try { const results = []; for (const item of statements) results.push(await item.all()); db.exec('COMMIT'); return results; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    }
  } as unknown as D1Database;
  return { db, d1, close: () => db.close() };
}

export function createExecutionContext() {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); }, passThroughOnException() {} } as unknown as ExecutionContext;
  return { ctx, pending, flush: () => Promise.all(pending.splice(0)) };
}
