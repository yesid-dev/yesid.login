import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

/** Cleanup is best effort on interruption, but must never hold a process open indefinitely. */
export const CLEANUP_LIMIT_MS = 5_000;
export type ProcessEntry = { pid: number; parent: number; name: string; created: string };
export type Inventory = (pid?: number) => Promise<ProcessEntry[]>;
export type Alive = (entry: ProcessEntry) => Promise<boolean>;
export type TerminationResult = 'not-found' | 'identity-mismatch' | 'killed';
type InventoryRequest = { id: number; pid?: number; created?: string; operation?: 'terminate' };
type InventoryResult = ProcessEntry[] | TerminationResult;
type PendingRequest = { request: InventoryRequest; resolve(value: InventoryResult): void; reject(error: Error): void };
const isTerminationResult = (value: unknown): value is TerminationResult => typeof value === 'string' && ['not-found', 'identity-mismatch', 'killed'].includes(value);

/** Advance the parent's idle watchdog only when a new bounded cleanup phase starts. */
export function reportCleanupProgress(): void {
  if (!process.connected) return;
  // IPC loss is supervised by the parent; it must not prevent local reclamation.
  try { process.send?.({ type: 'e2e-cleanup-progress' }, () => {}); } catch {}
}

/** Bound an async phase with one shared timer and optional parent watchdog heartbeat. */
export async function withDeadline<T>(work: () => Promise<T>, limitMs: number, message: string | Error, reportProgress = true): Promise<T> {
  if (reportProgress) reportCleanupProgress();
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_, reject) => { limit = setTimeout(() => reject(typeof message === 'string' ? new Error(message) : message), limitMs); })
    ]);
  } finally { clearTimeout(limit); }
}

/** A deadline is an escalation trigger, not evidence that an owned process survived. */
export async function closeOwnedResource(name: string, close: () => Promise<unknown>,
  force: () => Promise<unknown>, verify: () => Promise<unknown>, limitMs = CLEANUP_LIMIT_MS): Promise<void> {
  const expired = new Error(`${name} graceful close exceeded its deadline`);
  const durations = { graceful: 0, force: 0, verification: 0 };
  let failure: unknown, failed = false, escalated = false, verified = false;
  const phase = async (key: keyof typeof durations, work: () => Promise<unknown>, message: string | Error) => {
    const start = performance.now();
    try { await withDeadline(work, limitMs, message); } finally { durations[key] = Math.round(performance.now() - start); }
  };
  try {
    try { await phase('graceful', close, expired); }
    catch (error) {
      escalated = true;
      if (error !== expired) { failed = true; failure = error; }
      const forceExpired = new Error(`${name} force termination exceeded its deadline`);
      try { await phase('force', force, forceExpired); }
      catch (forceError) { if (forceError !== forceExpired) throw new AggregateError([error, forceError], `${name} force termination failed: ${String(forceError)}`); }
    }
    try { await phase('verification', verify, `${name} exit verification exceeded its deadline`); verified = true; }
    catch (error) { throw new Error(`${name} remains unverified: ${String(error)}`, { cause: error }); }
    if (failed) throw failure;
  } finally {
    if (escalated) console.warn(`cleanup - ${name}: graceful ${durations.graceful} ms; force ${durations.force} ms; verification ${durations.verification} ms; ${verified ? 'native exit verified' : 'exit unverified'}`);
  }
}

export async function cleanup(tasks: (() => unknown)[], limitMs = CLEANUP_LIMIT_MS): Promise<void> {
  const results = await withDeadline(() => Promise.allSettled(tasks.map(task => Promise.resolve().then(task))), limitMs, 'Resource cleanup exceeded its deadline');
  const failures = results.filter(result => result.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Resource cleanup failed');
}

/** Cover creation and readiness with one deadline; reclaim resources that arrive late. */
export async function startResource<T extends { dispose(): Promise<unknown> }>(start: () => Promise<T>, ready: (resource: T) => Promise<unknown>, limitMs: number): Promise<T> {
  let resource: T | undefined, expired = false;
  const pending = Promise.resolve().then(start).then(async created => {
    resource = created;
    if (expired) { await cleanup([() => created.dispose()]); throw new Error('Local Worker startup exceeded its command limit'); }
    await ready(created);
    return created;
  });
  try { return await withDeadline(() => pending, limitMs, 'Local Worker startup exceeded its command limit'); }
  catch (error) {
    expired = true;
    await cleanup([() => resource?.dispose()]).catch(cleanupError => console.error('Startup cleanup:', cleanupError));
    throw error;
  }
}

/** Close a resource whose launch may still be pending; a rejected launch owns no resource. */
export function cleanupStarted<T>(started: Promise<T> | undefined, close: (resource: T) => Promise<unknown>): Promise<unknown> | undefined {
  return started?.then(close, () => {});
}

/** A timed-out host is terminal; sequence IDs also keep late replies out of later requests. */
export function createInventoryChannel(send: (request: InventoryRequest) => void, limitMs = CLEANUP_LIMIT_MS) {
  let sequence = 0, active: PendingRequest | undefined, timer: ReturnType<typeof setTimeout> | undefined, failure: Error | undefined;
  const queue: PendingRequest[] = [];
  const fail = (error: Error) => {
    failure ??= error; clearTimeout(timer); active?.reject(failure); active = undefined;
    for (const pending of queue.splice(0)) pending.reject(failure);
  };
  const advance = () => {
    if (active || failure || !queue.length) return;
    active = queue.shift()!; reportCleanupProgress();
    timer = setTimeout(() => fail(new Error('Process inventory exceeded its deadline; host is unusable')), limitMs);
    try { send(active.request); } catch (error) { fail(new Error('Process inventory request failed', { cause: error })); }
  };
  const enqueue = (request: Omit<InventoryRequest, 'id'>): Promise<InventoryResult> =>
    failure ? Promise.reject(failure) : new Promise((resolve, reject) => { queue.push({ request: { id: ++sequence, ...request }, resolve, reject }); advance(); });
  return {
    fail,
    async request(pid?: number): Promise<ProcessEntry[]> { return await enqueue({ pid }) as ProcessEntry[]; },
    async terminate(entry: ProcessEntry): Promise<TerminationResult> { return await enqueue({ pid: entry.pid, created: entry.created, operation: 'terminate' }) as TerminationResult; },
    accept(line: string) {
      if (failure) return;
      try {
        const reply = JSON.parse(line) as { id: number; rows?: ProcessEntry[]; result?: unknown; error?: boolean };
        if (!active || reply.id !== active.request.id) return;
        if (reply.error) throw new Error('Inventory host operation failed');
        let value: InventoryResult;
        if (active.request.operation === 'terminate') {
          if (!isTerminationResult(reply.result)) throw new Error('Invalid termination outcome');
          value = reply.result;
        } else {
          if (!Array.isArray(reply.rows)) throw new Error('Invalid process metadata');
          value = reply.rows;
        }
        clearTimeout(timer); active.resolve(value); active = undefined; advance();
      } catch (error) { fail(new Error('Process inventory host returned invalid metadata', { cause: error })); }
    }
  };
}

const execute = promisify(execFile);
const pwsh = join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
const query = `
function Test-ProcessGone($e) {
  while($e.InnerException) { $e = $e.InnerException }
  $e -is [ArgumentException] -or $e -is [InvalidOperationException] -or ($e -is [ComponentModel.Win32Exception] -and $e.NativeErrorCode -eq 87)
}
function Format-Birth($t) { ($t - ($t % 10)).ToString() }
function Stop-RecordedProcess($request) {
  $candidate = $null
  try {
    $candidate = [Diagnostics.Process]::GetProcessById([int]$request.pid)
    # Open and retain the native handle before checking birth. Dispose only after Kill.
    $heldHandle = $candidate.Handle
    if($candidate.HasExited) { return 'not-found' }
    if((Format-Birth $candidate.StartTime.ToFileTimeUtc()) -ne [string]$request.created) { return 'identity-mismatch' }
    $candidate.Kill(); return 'killed'
  } catch { if(Test-ProcessGone $_.Exception) { return 'not-found' }; throw }
  finally { if($candidate) { $candidate.Dispose() } }
}
# One kernel process snapshot (NtQuerySystemInformation): pid, parent, name and creation time for every process in a
# single call, about 0.1 s, where WMI takes seconds on a busy host. Creation times use the same 1-microsecond rounding
# as the targeted read below. The offsets are the 64-bit layout; any other architecture fails closed.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public sealed class LoginProcessRow { public long pid { get; set; } public long parent { get; set; } public string name { get; set; } public string created { get; set; } }
public static class LoginProcessSnapshot {
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int infoClass, IntPtr buffer, int length, out int returned);
  public static List<LoginProcessRow> Take() {
    if (IntPtr.Size != 8) throw new PlatformNotSupportedException("The process snapshot reads the 64-bit layout only");
    int length = 1 << 20, returned; IntPtr buffer = IntPtr.Zero;
    try {
      while (true) {
        buffer = Marshal.AllocHGlobal(length);
        int status = NtQuerySystemInformation(5, buffer, length, out returned);
        if (status == 0) break;
        Marshal.FreeHGlobal(buffer); buffer = IntPtr.Zero;
        if (status != unchecked((int)0xC0000004)) throw new InvalidOperationException("Process snapshot failed: 0x" + status.ToString("X8"));
        length = Math.Max(length * 2, returned + 65536);
      }
      var rows = new List<LoginProcessRow>(); long offset = 0;
      while (true) {
        IntPtr entry = new IntPtr(buffer.ToInt64() + offset);
        int next = Marshal.ReadInt32(entry, 0x00), nameBytes = Marshal.ReadInt16(entry, 0x38) & 0xFFFF;
        long created = Marshal.ReadInt64(entry, 0x20); IntPtr namePointer = Marshal.ReadIntPtr(entry, 0x40);
        rows.Add(new LoginProcessRow {
          pid = Marshal.ReadIntPtr(entry, 0x50).ToInt64(), parent = Marshal.ReadIntPtr(entry, 0x58).ToInt64(),
          name = namePointer == IntPtr.Zero ? "" : Marshal.PtrToStringUni(namePointer, nameBytes / 2),
          created = created > 0 ? (created - (created % 10)).ToString() : ""
        });
        if (next == 0) break; offset += next;
      }
      return rows;
    } finally { if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer); }
  }
}
'@
[Console]::WriteLine('ready')
while($null -ne ($line = [Console]::ReadLine())) {
  $request = $line | ConvertFrom-Json
  try {
    if($request.operation -eq 'terminate') { [pscustomobject]@{id=$request.id;result=(Stop-RecordedProcess $request)} | ConvertTo-Json -Compress; continue }
    if($null -ne $request.pid) {
      $candidate = $null
      try {
        $candidate = [Diagnostics.Process]::GetProcessById([int]$request.pid)
        $rows = @([pscustomobject]@{pid=$candidate.Id;parent=0;name=($candidate.ProcessName+'.exe');created=(Format-Birth $candidate.StartTime.ToFileTimeUtc())})
      } catch { if(Test-ProcessGone $_.Exception) { $rows = @() } else { throw } }
      finally { if($candidate) { $candidate.Dispose() } }
    } else {
      $snapshotStarted = [DateTime]::UtcNow.ToFileTimeUtc()
      $rows = @(foreach($row in [LoginProcessSnapshot]::Take()) {
        if(!$row.created -or [long]$row.created -le $snapshotStarted) { [pscustomobject]@{pid=$row.pid;parent=$row.parent;name=$row.name;created=$row.created} }
      })
    }
    [pscustomobject]@{id=$request.id;rows=$rows} | ConvertTo-Json -Depth 4 -Compress
  } catch { [pscustomobject]@{id=$request.id;error=$true;rows=@()} | ConvertTo-Json -Compress }
}`;

let host: ChildProcessWithoutNullStreams | undefined;
let resolveReady!: () => void, rejectReady!: (error: Error) => void;
const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
void ready.catch(() => {});
let exited: Promise<void> = Promise.resolve();
const channel = createInventoryChannel(request => host!.stdin.write(JSON.stringify(request) + '\n'));

export function warmProcessInventory(): void {
  if (host || process.platform !== 'win32') return;
  host = spawn(existsSync(pwsh) ? pwsh : 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  host.stderr.resume();
  host.stdin.on('error', error => channel.fail(error));
  exited = new Promise<void>(resolve => host!.once('exit', () => resolve()));
  host.on('error', error => { rejectReady(error); channel.fail(error); });
  host.on('exit', () => { const error = new Error('Process inventory host exited'); rejectReady(error); channel.fail(error); });
  createInterface({ input: host.stdout }).on('line', line => line === 'ready' ? resolveReady() : channel.accept(line));
}

async function waitInventoryHostReady(): Promise<void> {
  try { await withDeadline(() => ready, CLEANUP_LIMIT_MS, 'Process inventory exceeded its deadline'); }
  catch (error) { channel.fail(error as Error); throw error; }
}

/** Full snapshots supply ancestry; targeted native reads supply identity only (parent=0). */
export async function processInventory(pid?: number): Promise<ProcessEntry[]> {
  if (pid !== undefined && (!Number.isSafeInteger(pid) || pid <= 0)) throw new Error('Invalid process ID');
  warmProcessInventory();
  if (host) { await waitInventoryHostReady(); return channel.request(pid); }
  const args = pid === undefined ? ['-eo', 'pid=,ppid=,lstart=,comm='] : ['-p', String(pid), '-o', 'pid=,ppid=,lstart=,comm='];
  let stdout: string;
  try { ({ stdout } = await execute('ps', args, { timeout: CLEANUP_LIMIT_MS, env: { ...process.env, LC_ALL: 'C' } })); }
  catch (error) {
    if (pid !== undefined && (error as { code?: number; stdout?: string }).code === 1 && !(error as { stdout?: string }).stdout?.trim()) return [];
    throw error;
  }
  return stdout.trim().split('\n').filter(Boolean).map(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+)$/.exec(line);
    if (!match || !Number.isFinite(Date.parse(match[3]))) throw new Error('POSIX process birth time unavailable');
    return { pid: Number(match[1]), parent: Number(match[2]), name: match[4].split('/').pop()!, created: String(Date.parse(match[3])) };
  });
}

export async function stopProcessInventory(): Promise<void> {
  if (!host) return;
  const child = host;
  await closeOwnedResource(`Process inventory host pid ${child.pid}`, async () => { child.stdin.end(); await exited; }, async () => {
    // ChildProcess.kill uses its owned native handle, not Playwright's PID/shell fallback.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }, () => exited);
}

function birth(entry: ProcessEntry): bigint {
  // Missing metadata fails closed on every platform, including older POSIX inventories.
  if (!/^\d+$/.test(entry.created)) throw new Error(`Creation time unavailable for ${entry.name} pid ${entry.pid}`);
  return BigInt(entry.created);
}

export function sameProcess(recorded: ProcessEntry, current: ProcessEntry | undefined): boolean {
  birth(recorded); if (!current) return false; birth(current);
  return recorded.pid === current.pid && recorded.created === current.created;
}

function descendantsOf(root: ProcessEntry, rows: ProcessEntry[], diagnoseMissingParent = false): ProcessEntry[] {
  birth(root);
  const current = rows.find(row => row.pid === root.pid);
  if ((!current && !diagnoseMissingParent) || (current && !sameProcess(root, current))) return [];
  const descendants = new Map([[root.pid, root]]);
  for (let previous = 0; previous !== descendants.size;) {
    previous = descendants.size;
    for (const row of rows) {
      const parent = descendants.get(row.parent);
      if (parent && !descendants.has(row.pid) && birth(row) >= birth(parent)) descendants.set(row.pid, row);
    }
  }
  return rows.filter(row => descendants.has(row.pid) && row.pid !== root.pid);
}

export function ownedProcesses(root: number | ProcessEntry, rows: ProcessEntry[]): ProcessEntry[] {
  const identity = typeof root === 'number' ? rows.find(row => row.pid === root) : root;
  if (!identity) throw new Error(`Process root ${root} is missing from the ownership inventory`);
  const resources = descendantsOf(identity, rows).filter(row => /^(chrome(?:[-_].*)?|chromium(?:[-_].*)?|headless_shell|workerd)(\.exe)?$/i.test(row.name));
  return mergeOwnedProcesses(resources, ...resources.map(row => descendantsOf(row, rows)));
}

export function mergeOwnedProcesses(...groups: ProcessEntry[][]): ProcessEntry[] {
  return [...new Map(groups.flat().map(row => [`${row.pid}:${row.created}`, row])).values()];
}

export function remainingOwnedProcesses(owned: ProcessEntry[], rows: ProcessEntry[]): ProcessEntry[] {
  const remaining: ProcessEntry[][] = [owned.filter(before => sameProcess(before, rows.find(now => now.pid === before.pid)))];
  for (const before of owned) remaining.push(descendantsOf(before, rows));
  return mergeOwnedProcesses(...remaining);
}

/** Unknown children of an exited parent are ambiguous, never authority to send a signal. */
function unverifiedLineage(owned: ProcessEntry[], rows: ProcessEntry[]): ProcessEntry[] {
  const known = new Set(remainingOwnedProcesses(owned, rows).map(row => `${row.pid}:${row.created}`));
  return mergeOwnedProcesses(...owned.map(root => descendantsOf(root, rows, true))).filter(row => !known.has(`${row.pid}:${row.created}`));
}

/** Windows comparison and kill share the same held handle in the existing host. */
export async function terminateWindowsProcess(entry: ProcessEntry): Promise<TerminationResult> {
  birth(entry);
  if (!Number.isSafeInteger(entry.pid) || entry.pid <= 0) throw new Error('Invalid process ID');
  if (process.platform !== 'win32') throw new Error('Held-handle termination requires Windows');
  warmProcessInventory(); await waitInventoryHostReady();
  return channel.terminate(entry);
}

/** Windows is handle-bound. POSIX retains its non-atomic fresh-check/PID-signal path. */
export async function terminateProcessTree(root: ProcessEntry, rows: ProcessEntry[],
  { inventory = processInventory, terminate, platform = process.platform, heldTerminate = terminateWindowsProcess }:
  { inventory?: Inventory; terminate?: (pid: number) => void; platform?: NodeJS.Platform; heldTerminate?: (entry: ProcessEntry) => Promise<TerminationResult> } = {}): Promise<void> {
  const failures: Error[] = [];
  for (const target of [...descendantsOf(root, rows).reverse(), root]) {
    try {
      if (platform === 'win32' && !terminate) await heldTerminate(target);
      else if (sameProcess(target, (await inventory(target.pid)).find(row => row.pid === target.pid))) {
        if (terminate) terminate(target.pid); else process.kill(target.pid, 'SIGKILL');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failures.push(new Error(`Could not terminate owned ${target.name} pid ${target.pid}`, { cause: error }));
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Owned process termination failed');
}

export async function isProcessAlive(entry: ProcessEntry,
  { inventory = processInventory, probe = (pid: number) => { process.kill(pid, 0); } }: { inventory?: Inventory; probe?: (pid: number) => void } = {}): Promise<boolean> {
  if (!sameProcess(entry, (await inventory(entry.pid)).find(row => row.pid === entry.pid))) return false;
  try { probe(entry.pid); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
}
export async function waitForProcessExit(entry: ProcessEntry, limitMs = CLEANUP_LIMIT_MS, alive: Alive = isProcessAlive): Promise<void> {
  reportCleanupProgress();
  const end = performance.now() + limitMs;
  while (await alive(entry)) {
    if (performance.now() >= end) throw new Error(`Owned ${entry.name} pid ${entry.pid} is still alive`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
export async function waitForProcessesExit(entries: ProcessEntry[], wait = waitForProcessExit): Promise<void> {
  const results = await Promise.allSettled(entries.map(entry => wait(entry)));
  const errors = results.flatMap((result, index) => result.status === 'rejected'
    ? [new Error(`${entries[index].name} pid ${entries[index].pid} exit is unverified`, { cause: result.reason })] : []);
  if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
}
export async function verifyProcessesGone(owned: ProcessEntry[], rows: ProcessEntry[], alive: Alive = isProcessAlive): Promise<void> {
  const remaining = remainingOwnedProcesses(owned, rows), uncertain = unverifiedLineage(owned, rows);
  const candidates = mergeOwnedProcesses(remaining, uncertain);
  const results = await Promise.allSettled(candidates.map(entry => alive(entry)));
  const failures = results.flatMap((result, index) => result.status === 'rejected' || result.value
    ? [new Error(`${candidates[index].name} pid ${candidates[index].pid} remains live or unverified${uncertain.includes(candidates[index]) ? ' (ownership lineage unverified)' : ''}`, { cause: result.status === 'rejected' ? result.reason : undefined })] : []);
  if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join('; '));
}

export async function closeWorkerProcesses(close: () => Promise<unknown>, owned: ProcessEntry[] | undefined,
  { inventory = processInventory, terminate = terminateProcessTree, wait = waitForProcessesExit, limitMs = CLEANUP_LIMIT_MS } = {}): Promise<void> {
  const workers = owned?.filter(row => /^workerd(\.exe)?$/i.test(row.name));
  await closeOwnedResource('Local Worker', close, async () => {
    if (!workers) throw new Error('Local Worker ownership inventory is unavailable');
    const rows = await inventory(), targets = remainingOwnedProcesses(workers, rows);
    const failures = (await Promise.allSettled(targets.map(worker => terminate(worker, rows)))).filter(result => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Worker process termination failed');
    await wait(targets);
  }, async () => {
    if (!workers) throw new Error('Local Worker exit cannot be verified without its ownership inventory');
    await wait(workers);
  }, limitMs);
}
