import { test, expect } from 'bun:test';
import type { Env } from '../src/env.ts';
import { alertFailure } from '../src/mail/index.ts';
import { scheduled } from '../src/retention.ts';
import { createExecutionContext, createTestDb } from './d1.ts';

test('retention failure sends a private throttled Operator alert in waitUntil', async () => {
  const { d1, close } = createTestDb({ migrations: ['0006_alerts'] });
  const { ctx, flush } = createExecutionContext();
  const sent: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => { sent.push(String(init?.body)); return new Response('', { status: 200 }); }) as typeof fetch;
  const failingBatch = { ...d1, batch: async () => { throw Error('private detail'); } } as unknown as D1Database;
  const env = { ALERT_EMAIL: 'admin@example.test', EMAIL_FROM: 'sender@example.test', RESEND_API_KEY: 'fake', DB: failingBatch } as unknown as Env;
  try {
    await scheduled({} as ScheduledController, env, ctx); await flush();
    await scheduled({} as ScheduledController, env, ctx); await flush();
    expect(sent).toHaveLength(1); expect(sent[0]).toContain('retention'); expect(sent[0]).not.toContain('private detail');
    const message = JSON.parse(sent[0]);
    expect(message.subject).toBe('Login service failure');
    expect(message.text).toBe('Failure: retention');
    expect(message.to).toBe(env.ALERT_EMAIL);
  } finally { globalThis.fetch = original; close(); }
});

test('failed alerts never recurse and hourly claims are independent by kind', async () => {
  const { db, d1, close } = createTestDb({ migrations: ['0006_alerts'] });
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = (async () => { calls++; throw Error('private provider detail'); }) as unknown as typeof fetch;
  const env = { ALERT_EMAIL: 'admin@example.test', EMAIL_FROM: 'sender@example.test', RESEND_API_KEY: 'fake', DB: d1 } as unknown as Env;
  try {
    await Promise.all(Array.from({ length: 5 }, () => alertFailure(env, 'code-email', 503)));
    expect(calls).toBe(1);
    await alertFailure(env, 'welcome-email'); expect(calls).toBe(2);
    db.exec('UPDATE alert_throttle SET sent_at=unixepoch()-3600');
    await alertFailure(env, 'code-email', 429); expect(calls).toBe(3);
  } finally { globalThis.fetch = original; close(); }
});
