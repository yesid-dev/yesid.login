import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createShardTempDirectory, removeShardTempDirectory, superviseShard } from '../e2e/launcher.ts';

test('a long checkout allocates a short directory directly under the OS temp root', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'yl-workspace-')), checkout = join(workspace, 'nested-checkout-'.repeat(9));
  mkdirSync(join(checkout, '.wrangler'), { recursive: true });
  const original = process.cwd(); let temp: string | undefined;
  try {
    process.chdir(checkout); temp = createShardTempDirectory(1);
    expect(resolve(dirname(temp))).toBe(resolve(tmpdir()));
    expect(basename(temp)).toMatch(/^yl-e2e-1-[A-Za-z0-9]{6}$/);
    expect(basename(temp).length).toBe('yl-e2e-1-'.length + 6);
  } finally {
    process.chdir(original);
    if (temp) rmSync(temp, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});
test('concurrent invocations of the same shard get separate storage roots', () => {
  const first = createShardTempDirectory(2), second = createShardTempDirectory(2);
  try { expect(first).not.toBe(second); }
  finally { rmSync(first, { recursive: true, force: true }); rmSync(second, { recursive: true, force: true }); }
});

for (const code of [0, 7]) {
  test(`successful folder cleanup preserves child exit ${code} and uses bounded filesystem retries`, async () => {
    let options: unknown;
    expect(await removeShardTempDirectory('fixture-temp', code, (_, value) => { options = value; })).toBe(code);
    expect(options).toEqual({ recursive: true, force: true });
  });
  test(`a directory released after a moment keeps child status ${code}`, async () => {
    let attempts = 0; const pauses: number[] = [], reports: string[] = [];
    const remove = () => { if (++attempts < 4) throw Object.assign(new Error('handle is busy'), { code: 'EBUSY' }); };
    expect(await removeShardTempDirectory('fixture-temp', code, remove, message => { reports.push(message); }, async ms => { pauses.push(ms); })).toBe(code);
    expect(pauses).toEqual([500, 1000, 1500]); expect(reports).toEqual([]);
  });
  for (const errorCode of ['EBUSY', 'EPERM']) test(`persistent ${errorCode} cleanup failure reports child status ${code}`, async () => {
    const reports: string[] = [];
    let pauses = 0;
    const result = await removeShardTempDirectory('fixture-temp', code,
      () => { throw Object.assign(new Error('handle is busy'), { code: errorCode }); }, message => { reports.push(message); }, async () => { pauses++; });
    expect(result).toBe(code || 1); expect(pauses).toBe(10);
    expect(reports[0]).toContain('cleanup failure'); expect(reports[0]).toContain('fixture-temp'); expect(reports[0]).toContain(`child exit code ${code}`);
  });
}

function child() {
  let finish!: (code: number) => void, unreferenced = false;
  const exited = new Promise<number>(resolve => { finish = resolve; }), signals: unknown[] = [];
  return {
    exited, finish, signals, get unreferenced() { return unreferenced; },
    send: (message: unknown) => { signals.push(message); }, kill: (signal?: unknown) => { signals.push(signal); }, unref: () => { unreferenced = true; }
  };
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('a cooperative interrupted child keeps its own exit code and cancels escalation', async () => {
  const runner = child(), control = superviseShard(runner, 'fixture', { limitMs: 50, windows: true });
  control.forward('SIGTERM'); runner.finish(143);
  expect(await control.exited).toBe(143); await wait(150);
  expect(runner.signals).toEqual([{ type: 'e2e-signal', signal: 'SIGTERM' }]); expect(runner.unreferenced).toBe(false);
});
for (const trigger of ['signal', 'IPC loss', 'send failure', 'kill failure']) {
  test(`a stuck child is force-terminated after ${trigger}`, async () => {
    const runner = child(), reports: string[] = [];
    if (trigger === 'send failure') runner.send = () => { throw new Error('IPC closed'); };
    if (trigger === 'kill failure') runner.kill = signal => { runner.signals.push(signal); throw new Error('kill failed'); };
    const control = superviseShard(runner, 'fixture', { limitMs: 50, windows: true, report: message => { reports.push(message); } });
    if (trigger === 'IPC loss') control.ipcDisconnected(); else control.forward('SIGINT');
    expect(await control.exited).toBe(137);
    expect(runner.signals).toContain('SIGKILL'); expect(runner.unreferenced).toBe(true);
    expect(reports.some(message => message.includes('forcing termination'))).toBe(true);
  });
}
test('normal exit after IPC closure cancels escalation without reporting a failure', async () => {
  const runner = child(), reports: string[] = [], control = superviseShard(runner, 'fixture', { limitMs: 50, report: message => { reports.push(message); } });
  control.ipcDisconnected(); runner.finish(0);
  expect(await control.exited).toBe(0); await wait(150);
  expect(runner.signals).toEqual([]); expect(reports).toEqual([]);
});
test('an interrupted child can advance bounded cleanup phases without raising the idle deadline', async () => {
  const runner = child(), control = superviseShard(runner, 'fixture', { limitMs: 50, windows: true, report() {} });
  control.forward('SIGTERM');
  await wait(30); control.cleanupProgress(); await wait(30); runner.finish(143);
  expect(await control.exited).toBe(143); expect(runner.signals).not.toContain('SIGKILL');
});
test('repeated signals arm only one force-termination deadline', async () => {
  const runner = child(), control = superviseShard(runner, 'fixture', { limitMs: 50, windows: true, report() {} });
  control.forward('SIGTERM'); control.forward('SIGINT');
  expect(await control.exited).toBe(137); await wait(150);
  expect(runner.signals.filter(signal => signal === 'SIGKILL')).toHaveLength(1);
});
test('a real subprocess that closes IPC and stays alive is reaped by the parent bound', async () => {
  let control: ReturnType<typeof superviseShard> | undefined, ipcLost = false;
  const runner = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000); process.disconnect();'], {
    stdout: 'ignore', stderr: 'ignore', ipc() {}, onDisconnect() { if (control) control.ipcDisconnected(); else ipcLost = true; }
  });
  control = superviseShard(runner, 'stuck fixture', { limitMs: 50, report() {} });
  if (ipcLost) control.ipcDisconnected();
  try {
    expect(await control.exited).toBe(137); await runner.exited; expect(runner.exitCode).not.toBe(0);
  } finally { if (runner.exitCode === null) runner.kill('SIGKILL'); }
});
