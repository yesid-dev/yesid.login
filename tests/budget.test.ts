import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { claimBudget, clientIp, dailyCap, type Budget } from '../src/budget/index.ts';
import { createTestDb } from './d1.ts';

let db: Database, env: { DB: D1Database; BETTER_AUTH_SECRET: string };
beforeEach(() => { const fixture = createTestDb(); db = fixture.db; env = { DB: fixture.d1, BETTER_AUTH_SECRET: 'fixture-secret' }; });
afterEach(() => db.close());

const spend = async (budget: Budget, who: string, times: number) => {
  let allowed = 0;
  for (let index = 0; index < times; index += 1) if (await claimBudget(env, budget, who)) allowed += 1;
  return allowed;
};
const age = (seconds: number) => db.exec(`UPDATE code_budget SET started_at = started_at - ${seconds}`);

test('hourly and daily caps both hold, and each window rolls', async () => {
  const budget = { name: 'both', hour: 2, day: 3 };
  expect(await spend(budget, 'a', 5)).toBe(2);
  age(3601);
  expect(await spend(budget, 'a', 5)).toBe(1);
  age(86400);
  expect(await spend(budget, 'a', 5)).toBe(2);
});

test('a missing cap is no limit and 0 allows none', async () => {
  expect(await spend({ name: 'hour-only', hour: 2 }, 'a', 4)).toBe(2);
  expect(await spend({ name: 'day-only', day: 2 }, 'a', 4)).toBe(2);
  expect(await spend({ name: 'off', day: 0 }, 'a', 2)).toBe(0);
  expect(await spend({ name: 'off-hour', hour: 0, day: 9 }, 'a', 2)).toBe(0);
});

test('budgets and spenders are separate, but spelling an address differently is the same spender', async () => {
  const budget = { name: 'one', hour: 1 };
  expect(await spend(budget, 'member@example.test', 1)).toBe(1);
  expect(await spend(budget, ' Member@Example.test ', 1)).toBe(0);
  expect(await spend(budget, 'other@example.test', 1)).toBe(1);
  expect(await spend({ ...budget, name: 'two' }, 'member@example.test', 1)).toBe(1);
});

test('releasing a claim gives back exactly that use', async () => {
  const budget = { name: 'refund', day: 2 };
  const first = await claimBudget(env, budget, 'a');
  await claimBudget(env, budget, 'a');
  expect(await claimBudget(env, budget, 'a')).toBeUndefined();
  await first!.release();
  expect(await spend(budget, 'a', 3)).toBe(1);
});

test('simultaneous claims never pass the cap together', async () => {
  const claims = await Promise.all(Array.from({ length: 20 }, () => claimBudget(env, { name: 'burst', hour: 3 }, 'a')));
  expect(claims.filter(Boolean)).toHaveLength(3);
});

test('who spent is stored only as a keyed hash', async () => {
  await claimBudget(env, { name: 'private', hour: 1 }, 'member@example.test');
  await claimBudget(env, { name: 'private', hour: 1 }, '+15145550123');
  const rows = JSON.stringify(db.query('SELECT * FROM code_budget').all());
  expect(rows).not.toContain('member'); expect(rows).not.toContain('5145550123');
});

test('an Operator cap of 0 is respected; an unset or malformed one uses the default', () => {
  expect(dailyCap('0', 100)).toBe(0);
  expect(dailyCap(' 25 ', 100)).toBe(25);
  for (const raw of [undefined, '', '-1', '1.5', 'none']) expect(dailyCap(raw, 100)).toBe(100);
});

test('a request without a client address shares one budget', () => {
  expect(clientIp(new Request('https://login.test/', { headers: { 'cf-connecting-ip': '203.0.113.5' } }))).toBe('203.0.113.5');
  expect(clientIp(new Request('https://login.test/'))).toBe('unknown');
});
