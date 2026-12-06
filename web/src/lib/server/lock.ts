// One writer per data folder (review 4, finding 18). Every write here is read, checked and
// replaced by one process (files.ts serial() orders them inside it); a second web process
// on the same folder would check against what the first is about to replace. So the first
// process to write takes data/reader/writer.lock (its pid and when it started); another
// live process that finds it serves read-only and says so. A lock left by a process that
// is gone (or a pid now used by another program) is taken over. The lock goes when the
// process exits.

import { openSync, writeSync, closeSync, unlinkSync, readFileSync, mkdirSync, lstatSync, constants } from 'node:fs';
import { join } from 'node:path';

const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = constants;

export type Writer = 'mine' | 'other';

/** When a process started, from /proc (Linux), so a reused pid is told apart; null elsewhere. */
export function startOf(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // the 22nd field, counted after the command name (which may hold spaces) ends
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const held = new Map<string, string>();
let hooked = false;

function release() {
  for (const file of held.values()) {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8'));
      if (v?.pid === process.pid) unlinkSync(file);
    } catch {
      /* gone already */
    }
  }
  held.clear();
}

/** Who holds the lock now, without taking it. */
export function lockHolder(dataDir: string): Writer | 'none' {
  if (held.has(dataDir)) return 'mine';
  const file = join(dataDir, 'reader', 'writer.lock');
  let v: { pid?: unknown; start?: unknown };
  let age = 0;
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return 'other';
    age = Date.now() - st.mtimeMs;
    v = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'none';
    // half written: by a process still writing it, or by one that died doing so
    return e instanceof SyntaxError && age > 5_000 ? 'none' : 'other';
  }
  const pid = typeof v?.pid === 'number' ? v.pid : NaN;
  if (!Number.isInteger(pid) || pid <= 0) return 'none';
  if (pid === process.pid) return 'mine';
  if (!alive(pid)) return 'none';
  const start = startOf(pid);
  if (typeof v.start === 'string' && start !== null && start !== v.start) return 'none';
  return 'other';
}

/** Takes the lock for this process if it can: 'mine', or 'other' when a live process has it. */
export function takeWriter(dataDir: string): Writer {
  if (held.has(dataDir)) return 'mine';
  const dir = join(dataDir, 'reader');
  const file = join(dir, 'writer.lock');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, start: startOf(process.pid), at: new Date().toISOString() }) + '\n');
      } finally {
        closeSync(fd);
      }
      held.set(dataDir, file);
      if (!hooked) {
        hooked = true;
        process.once('exit', release);
      }
      return 'mine';
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return 'other';
    }
    const who = lockHolder(dataDir);
    if (who === 'other') return 'other';
    if (who === 'mine') {
      held.set(dataDir, file);
      return 'mine';
    }
    // left by a process that is gone: take it over
    try {
      unlinkSync(file);
    } catch {
      /* another process took it over first */
    }
  }
  return lockHolder(dataDir) === 'mine' ? 'mine' : 'other';
}

/** For tests: forget the locks this process holds (and remove their files). */
export function releaseAll(): void {
  release();
}
