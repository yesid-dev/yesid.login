import { CODE_TTL_MS } from '../src/shared.ts';

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
const KEY = 'login.pending';
const STALE_GRACE_MS = 30 * 60 * 1000;

/** S-4: remove only agreed separators, never extract digits from prose. */
export function normalizeCode(value: string): string | undefined {
  const code = value.replace(/[ \t\u00a0\u200b\-\u2013]/g, '');
  return /^[0-9]{6}$/.test(code) ? code : undefined;
}

/** Lazily accesses window[kind] so throwing storage getters stay inside callers' try/catch guards. */
export const browserStorage = (kind: 'localStorage' | 'sessionStorage'): Store => ({
  getItem: key => window[kind].getItem(key),
  setItem: (key, value) => window[kind].setItem(key, value),
  removeItem: key => window[kind].removeItem(key)
});

/** Fires once when expiresAt passes, without continuous polling. */
export function scheduleExpiry(expiresAt: number, onExpire: () => void, now = () => Date.now()): () => void {
  const delay = expiresAt ? expiresAt - now() : 0;
  if (delay <= 0) return () => {};
  let done = false;
  const stop = () => {
    done = true; clearTimeout(timer);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  };
  const trigger = () => { if (!done) { stop(); onExpire(); } };
  const onVisibility = () => { if (now() >= expiresAt) trigger(); };
  const timer = setTimeout(trigger, delay);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  return stop;
}

const validDeadline = (value: { sentAt?: unknown; expiresAt?: unknown }, now: number) =>
  typeof value.sentAt === 'number' && Number.isFinite(value.sentAt) && value.sentAt <= now
  && typeof value.expiresAt === 'number' && value.expiresAt === value.sentAt + CODE_TTL_MS
  && value.expiresAt <= now + CODE_TTL_MS && now <= value.expiresAt + STALE_GRACE_MS;

export type PendingStep = { email: string; sentAt: number; expiresAt: number };
export const clearStep = (storage: Store) => { try { storage.removeItem(KEY); } catch { /* Treated as void. */ } };

export function readStep(storage: Store, now = Date.now()): PendingStep | undefined {
  try {
    const v = JSON.parse(storage.getItem(KEY) || 'null');
    if (typeof v?.email === 'string' && v.step === 'enter' && validDeadline(v, now)) return { email: v.email, sentAt: v.sentAt, expiresAt: v.expiresAt };
  } catch { /* Unreadable storage restores Email. */ }
  clearStep(storage);
}

export function saveStep(storage: Store, email: string, sentAt: number): boolean {
  try { storage.setItem(KEY, JSON.stringify({ step: 'enter', email, sentAt, expiresAt: sentAt + CODE_TTL_MS })); return true; }
  catch { clearStep(storage); return false; }
}

export type AccountStage = 'address' | 'current' | 'new';
export type AccountStep = { userId: string; stage: AccountStage; newEmail: string; sentAt: number; expiresAt: number };
const accountKey = (slug: string) => 'login.account.' + slug;
export const clearAccount = (storage: Store, slug: string) => { try { storage.removeItem(accountKey(slug)); } catch { /* Server outcome stands. */ } };

export function readAccount(storage: Store, slug: string, userId: string, now = Date.now()): AccountStep | undefined {
  try {
    const v = JSON.parse(storage.getItem(accountKey(slug)) || 'null');
    if (v?.userId === userId && ['address', 'current', 'new'].includes(v.stage) && typeof v.newEmail === 'string' && validDeadline(v, now)) {
      return { userId, stage: v.stage, newEmail: v.newEmail, sentAt: v.sentAt, expiresAt: v.expiresAt };
    }
  } catch { /* Unreadable storage restores the address stage. */ }
  clearAccount(storage, slug);
}

export function saveAccount(storage: Store, slug: string, userId: string, stage: AccountStage, newEmail: string, sentAt: number): boolean {
  try { storage.setItem(accountKey(slug), JSON.stringify({ userId, stage, newEmail, sentAt, expiresAt: sentAt + CODE_TTL_MS })); return true; }
  catch { clearAccount(storage, slug); return false; }
}
