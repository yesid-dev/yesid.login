import type { ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { chromium, type Browser } from 'playwright-core';
import { unstable_splitSqlQuery, unstable_startWorker } from 'wrangler';
import {
  CLEANUP_LIMIT_MS, cleanup, closeOwnedResource, isProcessAlive, mergeOwnedProcesses, ownedProcesses, processInventory,
  remainingOwnedProcesses, sameProcess, startResource, stopProcessInventory, terminateProcessTree, verifyProcessesGone,
  waitForProcessExit, waitForProcessesExit, withDeadline, type Inventory, type ProcessEntry
} from './process-ownership.ts';
export { withDeadline };

/** One workerd owns both HTTP requests and fixture SQL. No second SQLite connection. */
export async function startLocalWorker(port: number, startupLimitMs: number) {
  const worker = await startResource(() => unstable_startWorker({
    config: 'wrangler.toml', entrypoint: 'e2e/worker.ts', envFiles: ['e2e/empty.env'],
    bindings: {
      BETTER_AUTH_SECRET: { type: 'secret_text', value: 'e2e-local-only-fake-secret-at-least-32-characters' },
      // A real key made for this run, so the Worker signs as it does in production. Only `e2e/github.ts` ever answers it.
      GITHUB_APP_PRIVATE_KEY: { type: 'secret_text', value: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString() },
      RESEND_API_KEY: { type: 'secret_text', value: 'fake-local-only' }
    },
    // Standalone fixture with no cross-Worker service bindings: an empty registry disables global discovery, file watcher and retries.
    dev: { server: { port, hostname: 'localhost' }, inspector: false, remote: false, watch: false, persist: false, inferOriginFromRoutes: false, registry: '', logLevel: 'error' }
  }), local => local.fetch(`http://localhost:${port}/`), startupLimitMs);
  try {
    const runtime = worker.raw.runtimes.find(entry => entry.mf)?.mf;
    if (!runtime) throw new Error('Wrangler did not expose its local Miniflare runtime');
    const { DB } = await runtime.getBindings<{ DB: D1Database }>(worker.config.name);
    const sql = async (command: string): Promise<string> => JSON.stringify(await DB.batch(unstable_splitSqlQuery(command).map(s => DB.prepare(s))), null, 2);
    // Storage is fresh for every run, so apply the production files once, in order.
    return {
      sql, dispose: () => worker.dispose(),
      async migrate() { for (const name of readdirSync('migrations').filter(f => f.endsWith('.sql')).sort()) await sql(readFileSync(`migrations/${name}`, 'utf8')); }
    };
  } catch (error) {
    await cleanup([() => worker.dispose()]).catch(cleanupError => console.error('Startup cleanup:', cleanupError));
    throw error;
  }
}

type BrowserHandle = { contexts(): { close(): Promise<unknown> }[]; close(): Promise<unknown> };
type ServerHandle = { process(): Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode'>; wsEndpoint(): string; close(): Promise<unknown> };
type BrowserDependencies<B extends BrowserHandle> = { launch(): Promise<ServerHandle>; connect(endpoint: string): Promise<B>; inventory: Inventory; terminate: typeof terminateProcessTree; wait: typeof waitForProcessExit; limitMs?: number };
const browserDefaults: BrowserDependencies<Browser> = { launch: () => chromium.launchServer(), connect: endpoint => chromium.connect(endpoint), inventory: processInventory, terminate: terminateProcessTree, wait: waitForProcessExit };

export function startLocalBrowser<B extends BrowserHandle>(dependencies: BrowserDependencies<B>): Promise<{ browser: B; dispose(): Promise<void> }>;
export function startLocalBrowser(): Promise<{ browser: Browser; dispose(): Promise<void> }>;
/** Record launch identity before handing out the browser. Escalation never calls server.kill(). */
export async function startLocalBrowser(deps: BrowserDependencies<BrowserHandle> = browserDefaults) {
  const server = await deps.launch(), child = server.process(), name = `Chromium pid ${child.pid}`, limit = deps.limitMs ?? CLEANUP_LIMIT_MS;
  const running = () => child.exitCode === null && child.signalCode === null;
  let root: ProcessEntry;
  try {
    const captured = ownedProcesses(process.pid, await deps.inventory()).find(row => row.pid === child.pid);
    if (!captured || !running()) throw new Error(`${name} launch identity unavailable`);
    sameProcess(captured, captured); root = captured;
  } catch (error) {
    // The server was launched, but no PID authority was established. Close its handle only.
    try { await cleanup([() => server.close()], limit); }
    catch (closeError) { throw new AggregateError([error, closeError], 'Browser launch identity and server cleanup failed'); }
    throw error;
  }
  const verify = () => deps.wait(root);
  const force = async () => {
    const rows = await deps.inventory();
    if (running() && sameProcess(root, rows.find(row => row.pid === root.pid))) await deps.terminate(root, rows, { inventory: deps.inventory });
    await verify();
    // Playwright's Windows server.kill() invokes taskkill via a shell using only a PID.
    // Native termination and onclose release the server; never issue that second kill.
  };
  const closeServer = async () => { if (running() && sameProcess(root, (await deps.inventory(root.pid)).find(row => row.pid === root.pid))) await server.close(); };
  try {
    const browser = await deps.connect(server.wsEndpoint());
    return { browser, dispose: () => closeOwnedResource(name, async () => {
      const failures = (await Promise.allSettled(browser.contexts().map(context => context.close()))).filter(result => result.status === 'rejected');
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Browser contexts failed to close');
      await browser.close(); await closeServer();
    }, force, verify, limit) };
  } catch (error) {
    try { await closeOwnedResource(name, closeServer, force, verify, limit); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Browser connection and cleanup failed'); }
    throw error;
  }
}

type ResourceTasks = { browser(): Promise<unknown>; worker(owned: ProcessEntry[] | undefined): Promise<unknown> };
const resourceDefaults = {
  root: process.pid, inventory: processInventory, terminate: terminateProcessTree,
  alive: isProcessAlive, wait: waitForProcessExit, stop: stopProcessInventory, report: (message: string) => console.info(message)
};

/** Always attempt every resource; sweep both the initial identities and newly observed children. */
export async function closeResourceSet(tasks: ResourceTasks, overrides: Partial<typeof resourceDefaults> = {}): Promise<void> {
  const deps = { ...resourceDefaults, ...overrides }, failures: unknown[] = [];
  let owned: ProcessEntry[] | undefined;
  try { owned = ownedProcesses(deps.root, await deps.inventory()); }
  catch (error) { failures.push(new Error('Could not inventory owned Chromium/workerd processes', { cause: error })); }
  try { await tasks.browser(); } catch (error) { failures.push(error); }
  try { await tasks.worker(owned); } catch (error) { failures.push(error); }
  try {
    const rows = await deps.inventory();
    owned = mergeOwnedProcesses(owned || [], ownedProcesses(deps.root, rows));
    const remaining = remainingOwnedProcesses(owned, rows);
    const live = (await Promise.allSettled(remaining.map(row => deps.alive(row)))).flatMap((status, i) => {
      if (status.status === 'rejected') { failures.push(new Error(`${remaining[i].name} pid ${remaining[i].pid} liveness unverified`, { cause: status.reason })); return []; }
      return status.value ? [remaining[i]] : [];
    });
    if (live.length) {
      deps.report(`cleanup - terminating orphaned owned processes: ${live.map(row => `${row.name} pid ${row.pid}`).join(', ')}`);
      for (const r of await Promise.allSettled(live.map(row => deps.terminate(row, rows, { inventory: deps.inventory })))) if (r.status === 'rejected') failures.push(r.reason);
      try { await waitForProcessesExit(live, deps.wait); } catch (error) { failures.push(error); }
    }
    const finalRows = await deps.inventory(); owned = mergeOwnedProcesses(owned, ownedProcesses(deps.root, finalRows));
    await verifyProcessesGone(owned, finalRows, deps.alive);
    deps.report(`cleanup - verified 0 owned Chromium/workerd processes (${owned.length} tracked)`);
  } catch (error) { failures.push(error); }
  try { await deps.stop(); } catch (error) { failures.push(error); }
  if (failures.length) throw new AggregateError(failures, 'Resource cleanup failed');
}
