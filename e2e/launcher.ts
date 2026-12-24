import { mkdtempSync, rmSync, type RmOptions } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEANUP_LIMIT_MS } from './process-ownership.ts';

export const PARENT_CLEANUP_LIMIT_MS = CLEANUP_LIMIT_MS + 2_000;
/** About 27 seconds in all: a busy Windows machine can hold a closed browser's profile that long. */
const REMOVE_RETRIES = 10;
const REMOVE_DELAY_MS = 500;
type Report = (message: string, error?: unknown) => void;

/** Ephemeral D1 still opens SQLite files. Keep their names independent of checkout depth. */
export function createShardTempDirectory(shard: number): string {
  return mkdtempSync(join(tmpdir(), `yl-e2e-${shard}-`));
}

/** Retry filesystem handle release only; never rerun a scenario or lose a child failure. */
export async function removeShardTempDirectory(
  path: string,
  childExitCode: number,
  remove: (path: string, options: RmOptions) => void = rmSync,
  report: Report = console.error,
  pause: (ms: number) => Promise<void> = Bun.sleep
): Promise<number> {
  try {
    // Bun's rmSync ignores `maxRetries`.
    for (let attempt = 1; ; attempt++) {
      try { remove(path, { recursive: true, force: true }); return childExitCode; }
      catch (error) { if (attempt > REMOVE_RETRIES) throw error; await pause(attempt * REMOVE_DELAY_MS); }
    }
  } catch (error) {
    report(`E2E cleanup failure: could not remove ${path} (child exit code ${childExitCode})`, error);
    return childExitCode || 1;
  }
}

type Runner = Pick<ReturnType<typeof Bun.spawn>, 'exited' | 'send' | 'kill' | 'unref'>;

/** IPC closure is also normal on exit; arm a bound, but only fail if the child lingers. */
export function superviseShard(
  runner: Runner,
  label: string,
  { limitMs = PARENT_CLEANUP_LIMIT_MS, report = console.error as Report, windows = process.platform === 'win32' } = {}
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let forceExit!: (code: number) => void;
  const forced = new Promise<number>(resolve => { forceExit = resolve; });
  const boundCleanup = () => {
    if (settled || timer) return;
    timer = setTimeout(() => {
      report(`E2E ${label} exceeded its parent cleanup deadline; forcing termination`);
      try { runner.kill('SIGKILL'); }
      catch (error) { report(`E2E ${label} force termination failed`, error); }
      finally {
        try { runner.unref(); }
        catch (error) { report(`E2E ${label} process unref failed`, error); }
        finally { forceExit(137); }
      }
    }, limitMs);
  };
  const exited = Promise.race([runner.exited, forced]).finally(() => {
    settled = true;
    clearTimeout(timer);
  });
  return {
    exited,
    cleanupProgress() {
      if (settled || !timer) return;
      clearTimeout(timer); timer = undefined; boundCleanup();
    },
    ipcDisconnected: boundCleanup,
    forward(signal: 'SIGINT' | 'SIGTERM') {
      if (settled) return;
      boundCleanup();
      try {
        if (windows) runner.send({ type: 'e2e-signal', signal });
        else runner.kill(signal);
      } catch (error) { report(`E2E ${label} signal forwarding failed`, error); }
    }
  };
}
