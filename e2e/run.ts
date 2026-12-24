import { SHARDS, parseShard } from './shards.ts';
import { createShardTempDirectory, removeShardTempDirectory, superviseShard } from './launcher.ts';
import { resolve } from 'node:path';

if (!Bun.which('node')) throw new Error('Put Node 26 or newer on PATH before running the sign-in browser suite.');
if (!(Number(Bun.spawnSync(['node', '-p', 'process.versions.node.split(".")[0]']).stdout.toString()) >= 26)) throw new Error('Run the browser suite with Node 26 or newer on PATH.');

// Bundle application imports (including token JSON) for Node's Wrangler/Miniflare APIs.
const build = await Bun.build({
  entrypoints: ['e2e/sign-in.ts'], target: 'node',
  external: ['wrangler', 'playwright-core'],
  outdir: '.wrangler', naming: 'e2e-runner.mjs'
});
if (!build.success) throw new AggregateError(build.logs, 'Could not build the browser runner');
const args = process.argv.slice(2).filter(arg => arg !== '--');
let selected: number | undefined;
let sequential = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--shard') selected = parseShard(args[++i] || '', SHARDS.length);
  else if (args[i] === '--sequential') sequential = true;
  else throw new Error(`Unknown E2E argument: ${args[i]}`);
}
if (!selected && process.env.LOGIN_E2E_SHARD) selected = parseShard(process.env.LOGIN_E2E_SHARD, SHARDS.length);
const basePort = Number(process.env.LOGIN_E2E_PORT || 8799);
if (!Number.isInteger(basePort) || basePort < 1 || basePort + SHARDS.length - 1 > 65535) throw new Error('Invalid E2E base port');
// Each shard's first process inventory starts PowerShell; four at once can pass the inventory limit on a busy host.
// Starting shards a few seconds apart keeps those inventories apart without changing the limit.
const staggerMs = Number(process.env.LOGIN_E2E_STAGGER_MS ?? 6000);
if (!Number.isInteger(staggerMs) || staggerMs < 0) throw new Error('Invalid E2E stagger');
const active = new Set<ReturnType<typeof superviseShard>>();
let interruptionExitCode = 0;
const forward = (signal: 'SIGINT' | 'SIGTERM') => {
  interruptionExitCode ||= signal === 'SIGINT' ? 130 : 143;
  for (const control of active) control.forward(signal);
};
const interrupt = () => forward('SIGINT');
const terminate = () => forward('SIGTERM');
process.on('SIGINT', interrupt);
process.on('SIGTERM', terminate);
const started = performance.now();
async function runShard(shard: number): Promise<number> {
  if (interruptionExitCode) return interruptionExitCode;
  const start = performance.now();
  // Chromium and Miniflare inherit a private temp root: cleanup can be audited per run.
  const temp = createShardTempDirectory(shard);
  let runner: ReturnType<typeof Bun.spawn> | undefined;
  let control: ReturnType<typeof superviseShard> | undefined;
  let ipcLost = false;
  let exitCode = 1;
  try {
    runner = Bun.spawn(['node', '.wrangler/e2e-runner.mjs'], {
      stdout: 'inherit', stderr: 'inherit', serialization: 'json',
      ipc(message) {
        if (message && typeof message === 'object' && 'type' in message && message.type === 'e2e-cleanup-progress') control?.cleanupProgress();
      },
      onDisconnect() { if (control) control.ipcDisconnected(); else ipcLost = true; },
      env: { ...process.env, LOGIN_E2E_SHARD: `${shard}/${SHARDS.length}`,
        LOGIN_E2E_PORT: String(basePort + shard - 1),
        LOGIN_E2E_SHOTS: resolve(process.env.LOGIN_E2E_SHOTS || '.wrangler/e2e', `shard-${shard}`, 'shots'),
        TMP: temp, TEMP: temp, TMPDIR: temp }
    });
    control = superviseShard(runner, `shard ${shard}/${SHARDS.length}`);
    if (ipcLost) control.ipcDisconnected();
    active.add(control);
    exitCode = await control.exited;
  } finally {
    if (control) active.delete(control);
    try { runner?.disconnect(); }
    catch (error) {
      console.error(`E2E shard ${shard} IPC cleanup failure (child exit code ${exitCode})`, error);
      exitCode ||= 1;
    }
    const removalStart = performance.now();
    exitCode = await removeShardTempDirectory(temp, exitCode);
    console.info(`timing - shard ${shard} temp removal: ${Math.round(performance.now() - removalStart)} ms`);
    if (!exitCode) console.info(`cleanup - shard ${shard}: verified temp root removed: ${temp}`);
    console.info(`timing - shard ${shard}/${SHARDS.length}: ${Math.round(performance.now() - start)} ms (including cleanup)`);
  }
  return exitCode;
}
try {
  // Launch heaviest shards first (4, 1, 3, 2) so the slowest shard starts at t = 0.
  const heaviestFirst = [4, 1, 3, 2].filter(shard => shard <= SHARDS.length);
  for (let shard = 1; shard <= SHARDS.length; shard++) if (!heaviestFirst.includes(shard)) heaviestFirst.push(shard);
  const shards = selected ? [selected] : sequential ? SHARDS.map((_, index) => index + 1) : heaviestFirst;
  const results: number[] = [];
  if (sequential) { for (const shard of shards) results.push(await runShard(shard)); }
  else {
    const settled = await Promise.allSettled(shards.map((shard, index) =>
      new Promise(resolve => setTimeout(resolve, index * staggerMs)).then(() => runShard(shard))));
    for (const result of settled) {
      if (result.status === 'fulfilled') results.push(result.value);
      else { console.error(result.reason); results.push(1); }
    }
  }
  process.exitCode = results.find(code => code !== 0) || interruptionExitCode;
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', terminate);
  console.info(`timing - suite: ${Math.round(performance.now() - started)} ms (including cleanup)`);
}
export {};
