import { keyedDigest } from '../../digest.ts';
import type { Env } from '../../env.ts';

/** Uses allowed in a rolling hour and a rolling day; a missing cap is no limit, and 0 allows none. */
export interface Budget { name: string; hour?: number; day?: number }
export interface Claim { release(): Promise<void> }

/**
 * The count and the insert are one statement, so simultaneous claims cannot all see room. `who` is compared without
 * case or surrounding spaces, so spelling an address differently never opens a second budget.
 */
export async function claimBudget({ DB: db, BETTER_AUTH_SECRET: secret }: Pick<Env, 'DB' | 'BETTER_AUTH_SECRET'>, budget: Budget, who: string): Promise<Claim | undefined> {
  const key = await keyedDigest(secret, budget.name, who.trim().toLowerCase());
  const claimed = await db.prepare(`INSERT INTO code_budget (key, started_at) SELECT ?1, unixepoch()
    WHERE (?2 IS NULL OR (SELECT count(*) FROM code_budget WHERE key = ?1 AND started_at > unixepoch() - 3600) < ?2)
      AND (?3 IS NULL OR (SELECT count(*) FROM code_budget WHERE key = ?1 AND started_at > unixepoch() - 86400) < ?3)
    RETURNING rowid`).bind(key, budget.hour ?? null, budget.day ?? null).first<{ rowid: number }>();
  if (!claimed) return undefined;
  return { release: async () => { await db.prepare('DELETE FROM code_budget WHERE rowid = ?').bind(claimed.rowid).run(); } };
}

/** Who a per-IP budget belongs to. Cloudflare always sets the header; without it everyone shares one budget. */
export const clientIp = (request: Request): string => request.headers.get('cf-connecting-ip')?.trim() || 'unknown';

export function dailyCap(raw: string | undefined, fallback: number): number {
  const value = raw?.trim();
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : fallback;
}

/** Budgets are counted in `code_budget` only. The other tables come from applied migrations and are kept empty. */
const TABLES = ['code_budget', 'sms_budget', 'translate_budget', 'email_change_budget'] as const;
export const budgetRetentionStatements = (db: D1Database, now: string) =>
  TABLES.map(table => db.prepare(`DELETE FROM ${table} WHERE started_at < unixepoch(?, '-1 day')`).bind(now));
