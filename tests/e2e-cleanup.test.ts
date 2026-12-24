import { describe, expect, spyOn, test } from 'bun:test';
import type { Browser } from 'playwright-core';
import { watchMotion } from '../e2e/checks.ts';
import {
  cleanup, cleanupStarted, closeOwnedResource, closeWorkerProcesses, createInventoryChannel, isProcessAlive, ownedProcesses,
  remainingOwnedProcesses, sameProcess, startResource, terminateProcessTree, verifyProcessesGone, waitForProcessExit,
  waitForProcessesExit, type ProcessEntry
} from '../e2e/process-ownership.ts';
import { closeResourceSet, startLocalBrowser } from '../e2e/runtime.ts';

const row = (pid: number, parent: number, name = 'chrome.exe', created = '100'): ProcessEntry => ({ pid, parent, name, created });
const inventory = (rows: ProcessEntry[]) => async (pid?: number) => rows.filter(entry => pid === undefined || entry.pid === pid);
const present = async () => true, noop = async () => {}, hang = () => new Promise<never>(() => {});

describe('lifecycle primitives', () => {
  test('cleanup attempts every resource even when one close throws', async () => {
    let disposed = false;
    await expect(cleanup([() => { throw new Error('close failed'); }, async () => { disposed = true; }])).rejects.toThrow('Resource cleanup failed');
    expect(disposed).toBe(true);
  });
  test('cleanup has a deadline even when a close never settles', () => expect(cleanup([hang], 10)).rejects.toThrow('Resource cleanup exceeded'));
  test('the startup deadline includes the call creating the Worker', () => expect(startResource(hang, noop, 10)).rejects.toThrow('Local Worker startup exceeded'));
  test('a hanging first fetch disposes the created Worker', async () => {
    let disposed = false;
    await expect(startResource(async () => ({ dispose: async () => { disposed = true; } }), hang, 10)).rejects.toThrow('Local Worker startup exceeded');
    expect(disposed).toBe(true);
  });
  test('a Worker created after the deadline is still disposed', async () => {
    let create!: (worker: { dispose(): Promise<void> }) => void, disposed!: () => void;
    const closed = new Promise<void>(resolve => { disposed = resolve; }), pending = new Promise<{ dispose(): Promise<void> }>(resolve => { create = resolve; });
    await expect(startResource(() => pending, noop, 10)).rejects.toThrow('Local Worker startup exceeded');
    create({ dispose: async () => { disposed(); } }); await closed;
  });
  for (const stage of ['Worker startup', 'Chromium launch']) test(`cleanup preserves the original rejected ${stage} error`, async () => {
    const failure = new Error(`${stage} failed`);
    const pending = stage === 'Worker startup' ? startResource(async () => { throw failure; }, noop, 100) : Promise.reject(failure);
    const run = async () => { try { await pending; } finally { await cleanup([() => cleanupStarted(pending, noop)]); } };
    await expect(run()).rejects.toBe(failure);
  });
});

describe('deadline escalation', () => {
  test('successful graceful close verifies exit without forcing termination', async () => {
    const events: string[] = [];
    await closeOwnedResource('Chromium', async () => { events.push('close'); }, async () => { events.push('kill'); }, async () => { events.push('verify'); }, 10);
    expect(events).toEqual(['close', 'verify']);
  });
  test('a falsy graceful rejection still fails after resource reclamation', async () => {
    let failed = false;
    try { await closeOwnedResource('Chromium', async () => { throw undefined; }, noop, noop, 10); } catch { failed = true; }
    expect(failed).toBe(true);
  });
  test('exit verification has a deadline even when the verifier never settles', () => expect(closeOwnedResource('Chromium', noop, noop, hang, 10)).rejects.toThrow('Chromium remains unverified'));
  test('slow graceful close escalates and succeeds only after verification', async () => {
    const events: string[] = [];
    await closeOwnedResource('Chromium', hang, async () => { events.push('kill'); }, async () => { events.push('verify'); }, 10);
    expect(events).toEqual(['kill', 'verify']);
  });
  test('verification failure names the resource and fails cleanup', () => expect(closeOwnedResource('Chromium pid 123', hang, noop, async () => { throw new Error('still alive'); }, 10)).rejects.toThrow('Chromium pid 123'));
  test('a real graceful error is preserved even after successful reclamation', () => expect(closeOwnedResource('Chromium', async () => { throw new Error('protocol broken'); }, noop, noop, 10)).rejects.toThrow('protocol broken'));
  test('failed force close cannot pass verification', () => expect(closeOwnedResource('Chromium', hang, async () => { throw new Error('kill refused'); }, noop, 10)).rejects.toThrow('kill refused'));
  test('a hanging force close remains bounded', () => expect(closeOwnedResource('Chromium', hang, hang, async () => { throw new Error('process is still alive'); }, 10)).rejects.toThrow('Chromium remains unverified'));
  test('pending kill bookkeeping can pass only when exit verification succeeds', async () => {
    let verified = false;
    await closeOwnedResource('Chromium', hang, hang, async () => { verified = true; }, 10);
    expect(verified).toBe(true);
  });
  test('successful deadline escalation warns with resource and phase durations', async () => {
    const warnings: string[] = [], warn = console.warn; console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); };
    try { await closeOwnedResource('Chromium pid 5', hang, noop, noop, 5); expect(warnings.join('\n')).toMatch(/Chromium pid 5.*graceful.*\d+.*force.*\d+.*verif.*\d+/); }
    finally { console.warn = warn; }
  });
  test('a real owned process is force-terminated and its exit is observed', async () => {
    const child = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
    try {
      await closeOwnedResource(`fixture pid ${child.pid}`, hang, async () => { child.kill('SIGKILL'); await child.exited; }, async () => { await child.exited; }, 100);
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    } finally { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await child.exited; } }
  });
});

describe('inventory channel', () => {
  test('sequence IDs keep stale metadata out of the next queued request', async () => {
    const sent: { id: number; pid?: number }[] = [], channel = createInventoryChannel(request => { sent.push(request); });
    const first = channel.request(5), second = channel.request(6);
    channel.accept(JSON.stringify({ id: 1, rows: [] })); await first;
    let resolved = false; void second.then(() => { resolved = true; });
    channel.accept(JSON.stringify({ id: 1, rows: [] })); await Promise.resolve(); expect(resolved).toBe(false);
    channel.accept(JSON.stringify({ id: 2, rows: [] })); await second;
    expect(sent).toEqual([{ id: 1, pid: 5 }, { id: 2, pid: 6 }]);
  });
  test('a timed-out host rejects queued and future requests despite a late reply', async () => {
    let sent = 0; const channel = createInventoryChannel(() => { sent++; }, 5);
    const results = await Promise.allSettled([channel.request(), channel.request()]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    channel.accept(JSON.stringify({ id: 1, rows: [] }));
    await expect(channel.request()).rejects.toThrow('host is unusable'); expect(sent).toBe(1);
  });
  for (const outcome of ['not-found', 'identity-mismatch', 'killed'] as const) test(`held-handle termination returns distinct ${outcome} outcome`, async () => {
    const sent: { id: number; pid?: number; created?: string; operation?: string }[] = [];
    const channel = createInventoryChannel(request => { sent.push(request); }), result = channel.terminate(row(5, 1));
    expect(sent[0]).toEqual({ id: 1, pid: 5, created: '100', operation: 'terminate' });
    channel.accept(JSON.stringify({ id: 1, result: outcome })); expect(await result).toBe(outcome);
  });
  test('an invalid termination result fails the host channel', async () => {
    const channel = createInventoryChannel(() => {}), result = channel.terminate(row(5, 1));
    channel.accept(JSON.stringify({ id: 1, result: ['killed'] }));
    await expect(result).rejects.toThrow('invalid metadata'); await expect(channel.request()).rejects.toThrow('invalid metadata');
  });
});

describe('owned process lineage and termination', () => {
  test('ownership follows birth-ordered descendants through wrappers and excludes other suites', () => {
    const rows = [row(5, 4), row(4, 3, 'node.exe'), row(3, 1, 'node.exe'), row(6, 3, 'workerd.exe'), row(7, 2)];
    expect(ownedProcesses(3, rows).map(entry => entry.pid)).toEqual([5, 6]);
  });
  test('ownership includes POSIX browser names and their helpers', () => {
    expect(ownedProcesses(3, [row(3, 1, 'node'), row(5, 3, 'chrome-headless'), row(6, 5, 'crashpad_handler'), row(7, 2)]).map(entry => entry.pid)).toEqual([5, 6]);
  });
  test('ownership excludes an older unrelated process carrying this shard root PID as stale PPID', () => {
    expect(ownedProcesses(3, [row(3, 1, 'node.exe', '200'), row(5, 3, 'chrome.exe', '100')])).toEqual([]);
  });
  test('remaining ownership excludes an older orphan carrying an exited owned PID as PPID', () => {
    expect(remainingOwnedProcesses([row(5, 3, 'chrome.exe', '200')], [row(6, 5, 'chrome.exe', '100')])).toEqual([]);
  });
  test('termination never targets an older unrelated process with a stale PPID', async () => {
    const killed: number[] = [], rows = [row(5, 3, 'chrome.exe', '200'), row(6, 5, 'chrome.exe', '100')];
    await terminateProcessTree(rows[0], rows, { inventory: inventory(rows), terminate: pid => { killed.push(pid); } });
    expect(killed).toEqual([5]);
  });
  test('verification names an orphan after its parent exits', () => {
    const orphan = row(5, 1); return expect(verifyProcessesGone([orphan], [orphan], present)).rejects.toThrow('chrome.exe pid 5');
  });
  test('verification accepts exit and excludes reused Windows PIDs', async () => {
    await verifyProcessesGone([row(5, 1)], [], present);
    await verifyProcessesGone([row(5, 1)], [row(5, 2, 'chrome.exe', '200')], present);
  });
  test('a late renderer is owned only while its recorded parent is present with the same identity', () => {
    const parent = row(5, 1), renderer = row(99, 5, 'chrome.exe', '200');
    expect(remainingOwnedProcesses([parent], [parent, renderer]).map(entry => entry.pid)).toEqual([5, 99]);
    expect(remainingOwnedProcesses([parent], [renderer])).toEqual([]);
    expect(remainingOwnedProcesses([parent], [row(99, 5, 'chrome.exe', '50')])).toEqual([]);
  });
  test('an unknown younger orphan is never signalled and cannot produce a verified-zero result', async () => {
    const parent = row(5, 1), unknown = row(99, 5, 'chrome.exe', '200'), killed: number[] = [];
    await terminateProcessTree(parent, [unknown], { inventory: inventory([unknown]), terminate: pid => { killed.push(pid); } });
    expect(killed).toEqual([]);
    await expect(verifyProcessesGone([parent], [unknown], present)).rejects.toThrow('pid 99 remains live or unverified (ownership lineage unverified)');
  });
  test('a previously recorded child remains owned and reclaimable after its parent exits', async () => {
    const parent = row(5, 1), renderer = row(99, 5, 'chrome.exe', '200'), killed: number[] = [];
    expect(remainingOwnedProcesses([parent, renderer], [renderer])).toEqual([renderer]);
    await terminateProcessTree(renderer, [renderer], { inventory: inventory([renderer]), terminate: pid => { killed.push(pid); } });
    expect(killed).toEqual([99]);
  });
  test('missing creation metadata, including legacy POSIX rows, fails closed', async () => {
    expect(() => ownedProcesses(row(3, 1, 'node', ''), [row(5, 3, 'chrome', '')])).toThrow('Creation time unavailable');
    expect(() => ownedProcesses(row(3, 1, 'node'), [row(3, 1, 'node'), row(5, 3, 'chrome', '')])).toThrow('Creation time unavailable');
    await expect(isProcessAlive(row(5, 1, 'chrome', ''), { inventory: inventory([]) })).rejects.toThrow('Creation time unavailable');
  });
  test('native force signals only recorded descendants, with a fresh identity query per kill', async () => {
    const root = row(5, 1), rows = [root, row(6, 5, 'helper.exe'), row(7, 6), row(8, 1)], killed: number[] = [], queries: number[] = [];
    await terminateProcessTree(root, rows, { inventory: async pid => { queries.push(pid!); return rows.filter(e => e.pid === pid); }, terminate: pid => { killed.push(pid); } });
    expect(killed).toEqual([7, 6, 5]); expect(queries).toEqual(killed);
  });
  test('PID recycling between snapshot and signal excludes the replacement', async () => {
    const root = row(5, 1), child = row(6, 5), killed: number[] = [];
    await terminateProcessTree(root, [root, child], { inventory: inventory([row(5, 1, 'chrome.exe', '200'), row(6, 1, 'chrome.exe', '200')]), terminate: pid => { killed.push(pid); } });
    expect(killed).toEqual([]);
  });
  test('termination attempts every identity despite a refusal and names its PID', async () => {
    const root = row(5, 1), rows = [root, row(6, 5)], killed: number[] = []; let failure: AggregateError | undefined;
    try { await terminateProcessTree(root, rows, { inventory: inventory(rows), terminate: pid => { killed.push(pid); if (pid === 6) throw Object.assign(new Error('denied'), { code: 'EPERM' }); } }); }
    catch (error) { failure = error as AggregateError; }
    expect(killed).toEqual([6, 5]); expect(failure?.errors[0].message).toContain('pid 6');
  });
  test('already exited processes receive no signal', async () => {
    let killed = false;
    await terminateProcessTree(row(5, 1), [], { inventory: inventory([]), terminate: () => { killed = true; } });
    expect(killed).toBe(false);
  });
  test('liveness and exit waits check creation identity before touching a recycled PID', async () => {
    const recorded = row(5, 1), current = row(5, 1, 'chrome.exe', '200'); let probed = false;
    const alive = (entry: ProcessEntry) => isProcessAlive(entry, { inventory: inventory([current]), probe: () => { probed = true; } });
    expect(await alive(recorded)).toBe(false); await waitForProcessExit(recorded, 10, alive); expect(probed).toBe(false);
  });
  test('cached rows count as gone only with native exit acknowledgement', async () => {
    const entry = row(5, 1);
    expect(await isProcessAlive(entry, { inventory: inventory([entry]), probe: () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); } })).toBe(false);
    await verifyProcessesGone([entry], [entry], async () => false);
  });
  test('exit waits acknowledge termination and report every stuck identity', async () => {
    let alive = true; const timer = setTimeout(() => { alive = false; }, 20);
    try { await waitForProcessExit(row(5, 1), 5000, async () => alive); expect(alive).toBe(false); } finally { clearTimeout(timer); }
    await expect(waitForProcessesExit([row(7, 1), row(8, 1)], entry => waitForProcessExit(entry, 10, present))).rejects.toThrow('pid 7 exit is unverified; chrome.exe pid 8');
  });
  test('a reused browser PID does not confer ownership of its new children', () =>
    verifyProcessesGone([row(5, 1)], [row(5, 1, 'chrome.exe', '200'), row(6, 5, 'chrome.exe', '200')], present));
  for (const outcome of ['not-found', 'identity-mismatch', 'killed'] as const) test(`Windows held-handle ${outcome} never falls back to a Node PID signal`, async () => {
    const entry = row(5, 1), delegated: ProcessEntry[] = [], signal = spyOn(process, 'kill').mockImplementation(() => true);
    try {
      await terminateProcessTree(entry, [entry], {
        platform: 'win32', inventory: async () => { throw new Error('Unexpected check-then-kill lookup'); },
        heldTerminate: async target => { delegated.push(target); return outcome; }
      });
      expect(delegated).toEqual([entry]); expect(signal).not.toHaveBeenCalled();
    } finally { signal.mockRestore(); }
  });
});

describe('local browser lifecycle', () => {
  function browserFixture() {
    const parent = row(process.pid, 1, 'node.exe', '50'), root = row(5, process.pid, 'chrome.exe', '100');
    const child = { pid: 5, exitCode: null as number | null, signalCode: null as NodeJS.Signals | null };
    let rows = [parent, root]; const events: string[] = [];
    const server = { process: () => child, wsEndpoint: () => 'ws://fixture', close: async () => { events.push('server close'); rows = [parent]; child.exitCode = 0; }, kill: async () => { events.push('unsafe server kill'); } };
    const browser = { contexts: () => [{ close: async () => { events.push('context close'); } }], close: async () => { events.push('browser close'); } };
    const deps = {
      launch: async () => server, connect: async () => browser, inventory: async (pid?: number) => rows.filter(e => pid === undefined || e.pid === pid),
      terminate: async (recorded: ProcessEntry) => { events.push('native kill'); expect(recorded).toEqual(root); rows = [parent]; child.exitCode = 0; },
      wait: async (recorded: ProcessEntry) => { if (rows.some(e => sameProcess(recorded, e))) throw new Error('still alive'); }, limitMs: 5
    };
    return { root, parent, child, events, server, browser, deps, replace: (next: ProcessEntry[]) => { rows = next; } };
  }
  test('startLocalBrowser closes contexts then browser then server and verifies launch identity', async () => {
    const f = browserFixture(); await (await startLocalBrowser(f.deps)).dispose();
    expect(f.events).toEqual(['context close', 'browser close', 'server close']);
  });
  test('a slow browser escalates only the recorded live launch and never calls server.kill', async () => {
    const f = browserFixture(); f.browser.close = hang; await (await startLocalBrowser(f.deps)).dispose();
    expect(f.events).toContain('native kill'); expect(f.events).not.toContain('unsafe server kill');
  });
  test('a recycled root PID is excluded even if its old ChildProcess flags lag', async () => {
    const f = browserFixture(); f.browser.close = () => { f.replace([f.parent, { ...f.root, created: '200' }]); return hang(); };
    await (await startLocalBrowser(f.deps)).dispose();
    expect(f.events).not.toContain('native kill'); expect(f.events).not.toContain('unsafe server kill');
  });
  test('an exited child handle prevents force termination despite stale inventory', async () => {
    const f = browserFixture(); f.browser.close = () => { f.child.exitCode = 0; return hang(); }; f.deps.wait = noop;
    await (await startLocalBrowser(f.deps)).dispose();
    expect(f.events).not.toContain('native kill'); expect(f.events).not.toContain('unsafe server kill');
  });
  test('browser startup preserves a failed connection after successful reclamation', async () => {
    const f = browserFixture(), error = new Error('connection failed'); f.deps.connect = async () => { throw error; };
    await expect(startLocalBrowser(f.deps)).rejects.toBe(error); expect(f.events).toEqual(['server close']);
  });
  test('missing launch ownership closes the launched server without signalling by PID', async () => {
    const f = browserFixture(); f.replace([f.parent]);
    await expect(startLocalBrowser(f.deps)).rejects.toThrow('launch identity unavailable'); expect(f.events).toEqual(['server close']);
  });
  test('all contexts are attempted and a graceful close error is preserved after native reclamation', async () => {
    const f = browserFixture();
    f.browser.contexts = () => [{ close: async () => { throw new Error('context broken'); } }, { close: async () => { f.events.push('second context close'); } }];
    await expect((await startLocalBrowser(f.deps)).dispose()).rejects.toThrow('Browser contexts failed to close');
    expect(f.events).toEqual(['second context close', 'native kill']);
  });
  test('failed identity lookup closes the server and preserves the lookup error', async () => {
    const f = browserFixture(), failure = new Error('inventory unavailable'); f.deps.inventory = async () => { throw failure; };
    await expect(startLocalBrowser(f.deps)).rejects.toBe(failure); expect(f.events).toEqual(['server close']);
  });
  test('identity capture and server-close errors are both retained', async () => {
    const f = browserFixture(), failure = new Error('server close failed'); f.replace([f.parent]); f.server.close = async () => { throw failure; };
    let error: AggregateError | undefined; try { await startLocalBrowser(f.deps); } catch (caught) { error = caught as AggregateError; }
    expect(error?.errors[0].message).toContain('launch identity unavailable'); expect(error?.errors[1].errors).toContain(failure); expect(f.events).not.toContain('native kill');
  });
});

describe('worker cleanup', () => {
  const worker = row(5, process.pid, 'workerd.exe', '100');
  test('Worker disposal verifies all owned workerd identities without forcing a successful close', async () => {
    const events: string[] = [];
    await closeWorkerProcesses(async () => { events.push('dispose'); }, [worker], { terminate: async () => { events.push('kill'); }, wait: async entries => { expect(entries).toEqual([worker]); events.push('verify'); }, limitMs: 5 });
    expect(events).toEqual(['dispose', 'verify']);
  });
  test('a hanging Worker dispose escalates recorded workerd identities and verifies exit', async () => {
    const events: string[] = [];
    await closeWorkerProcesses(hang, [worker], { inventory: async () => [worker], terminate: async entry => { expect(entry).toEqual(worker); events.push('kill'); }, wait: async () => { events.push('verify'); }, limitMs: 5 });
    expect(events).toEqual(['kill', 'verify', 'verify']);
  });
  test('a recycled workerd PID is never sent to the termination operation', async () => {
    let killed = false;
    await closeWorkerProcesses(hang, [worker], { inventory: async () => [{ ...worker, created: '200' }], terminate: async () => { killed = true; }, wait: noop, limitMs: 5 });
    expect(killed).toBe(false);
  });
  test('a Worker disposal error survives successful process reclamation', async () => {
    const failure = new Error('dispose broken');
    await expect(closeWorkerProcesses(async () => { throw failure; }, [worker], { inventory: async () => [], wait: noop, limitMs: 5 })).rejects.toBe(failure);
  });
  test('missing Worker ownership cannot report verified exit', () => expect(closeWorkerProcesses(noop, undefined, { limitMs: 5 })).rejects.toThrow('ownership inventory'));
});

describe('resource set post-dispose sweep', () => {
  const root = row(3, 1, 'node.exe', '100'), child = (pid: number, parent = 3, created = '200') => row(pid, parent, 'chrome.exe', created);
  function resourceFixture() {
    let rows = [root]; const messages: string[] = [], killed: number[] = [];
    return { messages, killed, replace: (next: ProcessEntry[]) => { rows = next; }, deps: {
      root: 3, inventory: async () => rows, alive: async (entry: ProcessEntry) => rows.some(r => r.pid === entry.pid && r.created === entry.created),
      terminate: async (entry: ProcessEntry) => { killed.push(entry.pid); rows = rows.filter(r => r.pid !== entry.pid); },
      wait: async (_entry: ProcessEntry) => {}, stop: async () => { messages.push('host stopped'); }, report: (message: string) => { messages.push(message); }
    } };
  }
  test('final ownership includes a process born after the initial snapshot', async () => {
    const f = resourceFixture();
    await closeResourceSet({ browser: async () => { f.replace([root, child(5)]); }, worker: noop }, f.deps);
    expect(f.killed).toEqual([5]); expect(f.messages.some(message => message.includes('verified 0'))).toBe(true);
  });
  test('a late unrelated older orphan is excluded from the fresh ownership union', async () => {
    const f = resourceFixture();
    await closeResourceSet({ browser: async () => { f.replace([root, child(5, 3, '50')]); }, worker: noop }, f.deps);
    expect(f.killed).toEqual([]);
  });
  test('every resource is attempted, and an actual close error remains a failure', async () => {
    const f = resourceFixture(), events: string[] = [];
    await expect(closeResourceSet({ browser: async () => { events.push('browser'); throw new Error('broken close'); }, worker: async () => { events.push('worker'); } }, f.deps)).rejects.toThrow('Resource cleanup failed');
    expect(events).toEqual(['browser', 'worker']); expect(f.messages).toContain('host stopped');
  });
  test('exit waits name every stuck owned process and stop the inventory host', async () => {
    const f = resourceFixture(); f.replace([root, child(5), child(6)]); f.deps.terminate = noop; f.deps.wait = async (e: ProcessEntry) => { throw new Error(`stuck ${e.pid}`); };
    let failure: AggregateError | undefined; try { await closeResourceSet({ browser: noop, worker: noop }, f.deps); } catch (error) { failure = error as AggregateError; }
    const details = failure?.errors.map(error => String(error)).join('; ') || '';
    expect(details).toContain('pid 5'); expect(details).toContain('pid 6'); expect(f.messages).toContain('host stopped');
  });
  test('a process appearing during final verification fails instead of printing verified zero', async () => {
    const f = resourceFixture(); let snapshots = 0;
    f.deps.inventory = async () => ++snapshots < 3 ? [root] : [root, child(5)]; f.deps.alive = present;
    await expect(closeResourceSet({ browser: noop, worker: noop }, f.deps)).rejects.toThrow('Resource cleanup failed');
    expect(f.messages.some(message => message.includes('verified 0'))).toBe(false);
  });
});

describe('motion observer', () => {
  test('watchMotion preserves explicit reducedMotion: reduce while still defaulting unspecified contexts', async () => {
    type Report = (source: { page: { url(): string } }, result: { cms: boolean; motionAllowed: boolean; infinite: unknown[] }) => void;
    const seenOptions: unknown[] = [], handlers: Report[] = [], checks: { name: string; passed: boolean; detail?: string }[] = [];
    const fakeBrowser = { newContext: async (options?: { reducedMotion?: string }) => { seenOptions.push(options); return { exposeBinding: async (_name: string, fn: Report) => { handlers.push(fn); }, addInitScript: noop }; } } as unknown as Browser;
    const finish = watchMotion(fakeBrowser, (name, passed, detail) => { checks.push({ name, passed, detail }); });
    await fakeBrowser.newContext({ viewport: { width: 768, height: 844 }, reducedMotion: 'reduce' });
    await fakeBrowser.newContext({ viewport: { width: 390, height: 844 } });
    expect(seenOptions).toEqual([{ viewport: { width: 768, height: 844 }, reducedMotion: 'reduce' }, { viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference' }]);
    const source = { page: { url: () => 'http://localhost:8799/' } };
    handlers[0](source, { cms: false, motionAllowed: false, infinite: [] }); handlers[1](source, { cms: false, motionAllowed: true, infinite: [] });
    finish(); expect(checks.every(entry => entry.passed)).toBe(true);
    // An infinite animation in a reduced-motion context still fails.
    checks.length = 0; handlers[0](source, { cms: false, motionAllowed: false, infinite: [{ animation: 'spin', state: 'running', target: null }] });
    finish(); expect(checks.some(entry => !entry.passed)).toBe(true);
  });
});
