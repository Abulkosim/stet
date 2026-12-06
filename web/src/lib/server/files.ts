// Files the app writes in the data folder, written whole or not at all, and files it reads,
// read within a limit. A missing folder is made with mode 700 (only the app's user reads or
// writes there); a folder or file that is a symbolic link, or not this process's own, is
// refused, so no write can be led outside data/reader/ (review 4, finding 8).
// - writeAtomic: a temp file in the same folder (O_EXCL, O_NOFOLLOW), written, fsynced,
//   renamed over the old one, then the folder fsynced, so a reader sees the old file or the
//   new, never half.
// - appendLine: one record added with O_APPEND (O_NOFOLLOW, a regular file only). A partial
//   last line left by a crash is closed off first, so the new record is a line of its own;
//   every byte is written (bytesWritten checked) and fsynced before the caller is told.
// - readBounded / readJsonFile / scanLines: open with O_NOFOLLOW and O_NONBLOCK, a regular
//   file only (checked before any byte is read), and never read more than the limit plus one byte.
// - serial: changes to one file run one at a time in this process (lock.ts keeps other
//   processes out of the folder).

import { open, mkdir, rename, unlink, lstat, chmod, link } from 'node:fs/promises';
import { openSync, readSync, closeSync, fstatSync, lstatSync, constants } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';

const { O_WRONLY, O_RDONLY, O_RDWR, O_CREAT, O_EXCL, O_APPEND, O_NOFOLLOW, O_NONBLOCK } = constants;

/** A folder or file the app will not write through: a link, not a folder, or not its own. */
export class UnsafePath extends Error {
  code = 'unsafe-path';
}

const uid = () => (typeof process.getuid === 'function' ? process.getuid() : -1);

/** Makes `dir` if missing (mode 700) and checks it is a real folder this process owns; closes it to others. */
export async function privateDir(dir: string): Promise<void> {
  try {
    await mkdir(dirname(dir), { recursive: true, mode: 0o700 });
    await mkdir(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const st = await lstat(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new UnsafePath(`${basename(dir)}: not a real folder`);
  if (uid() >= 0 && st.uid !== uid()) throw new UnsafePath(`${basename(dir)}: not this process's folder`);
  if (st.mode & 0o077) await chmod(dir, 0o700);
}

/** A file about to be replaced or appended to: missing, or a regular file (never a link). */
async function plainOrMissing(path: string): Promise<void> {
  try {
    const st = await lstat(path);
    if (!st.isFile()) throw new UnsafePath(`${basename(path)}: not a regular file`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

export async function writeAtomic(path: string, text: string): Promise<void> {
  const dir = dirname(path);
  await privateDir(dir);
  await plainOrMissing(path);
  const tmp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  try {
    await fh.writeFile(text, 'utf8');
    await fh.sync();
  } catch (e) {
    await fh.close().catch(() => {});
    await unlink(tmp).catch(() => {});
    throw e;
  }
  await fh.close();
  try {
    await rename(tmp, path);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
  const d = await open(dir, O_RDONLY);
  try {
    await d.sync();
  } finally {
    await d.close();
  }
}

/**
 * Gives `from` a second name, `to`, only if `to` is free: a hard link never replaces what is
 * there (rename would). False when the name is taken (app-7 1).
 */
export async function linkNew(from: string, to: string): Promise<boolean> {
  try {
    await link(from, to);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

/**
 * Writes a whole new file at `path`, only if there is none: written aside and synced, then
 * linked into place, which fails rather than replace a file that appeared meanwhile. False
 * when one did (app-7 1).
 */
export async function installNew(path: string, text: string): Promise<boolean> {
  const dir = dirname(path);
  await privateDir(dir);
  const tmp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  try {
    await fh.writeFile(text, 'utf8');
    await fh.sync();
  } finally {
    await fh.close().catch(() => {});
  }
  try {
    if (!(await linkNew(tmp, path))) return false;
  } finally {
    await unlink(tmp).catch(() => {});
  }
  const d = await open(dir, O_RDONLY);
  try {
    await d.sync();
  } finally {
    await d.close();
  }
  return true;
}

/** Adds one line at the end. Resolves only when the whole record is on disk. */
export function appendLine(path: string, line: string): Promise<void> {
  if (/[\r\n]/.test(line)) return Promise.reject(new Error('appendLine takes one line'));
  return serial(`append:${path}`, async () => {
    await privateDir(dirname(path));
    await plainOrMissing(path);
    const isNew = fileBytes(path) === 0;
    const fh = await open(path, O_RDWR | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600);
    try {
      const st = await fh.stat();
      if (!st.isFile()) throw new UnsafePath(`${basename(path)}: not a regular file`);
      let lead = '';
      if (st.size > 0) {
        const last = Buffer.alloc(1);
        await fh.read(last, 0, 1, st.size - 1);
        // a record cut short (a crash, a short write): it stays a damaged line of its own
        if (last[0] !== 0x0a) lead = '\n';
      }
      const buf = Buffer.from(lead + line + '\n', 'utf8');
      let done = 0;
      while (done < buf.length) {
        const { bytesWritten } = await fh.write(buf, done, buf.length - done);
        if (bytesWritten <= 0) throw new Error('appendLine: nothing written');
        done += bytesWritten;
      }
      await fh.sync();
    } finally {
      await fh.close();
    }
    // a file just made: its name is on disk too before the caller is told
    if (isNew) {
      const d = await open(dirname(path), O_RDONLY);
      try {
        await d.sync();
      } finally {
        await d.close();
      }
    }
  });
}

export type Bounded = { state: 'missing' } | { state: 'damaged'; problems: string[] } | { state: 'ok'; buf: Buffer; over: boolean };

/**
 * A regular file's bytes, at most `maxBytes`. With `partial`, a longer file gives its first
 * maxBytes and `over`; without, it is refused as damaged. Never reads more than maxBytes + 1.
 */
export function readBounded(path: string, maxBytes: number, partial = false): Bounded {
  let fd: number;
  try {
    // non-blocking: a pipe or a device at this path is opened without waiting, then refused below
    fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { state: 'missing' };
    if (code === 'ELOOP') return { state: 'damaged', problems: [`${basename(path)}: a link, not a file`] };
    return { state: 'damaged', problems: [`${basename(path)}: could not be read (${code ?? 'error'})`] };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { state: 'damaged', problems: [`${basename(path)}: not a regular file`] };
    if (st.size > maxBytes && !partial) return { state: 'damaged', problems: [`${basename(path)}: larger than ${maxBytes} bytes`] };
    const buf = Buffer.alloc(Math.min(st.size, maxBytes) + 1);
    let n = 0;
    while (n < buf.length) {
      const got = readSync(fd, buf, n, buf.length - n, n);
      if (!got) break;
      n += got;
    }
    if (n > maxBytes) {
      if (!partial) return { state: 'damaged', problems: [`${basename(path)}: larger than ${maxBytes} bytes`] };
      return { state: 'ok', buf: buf.subarray(0, maxBytes), over: true };
    }
    return { state: 'ok', buf: buf.subarray(0, n), over: false };
  } catch (e) {
    return { state: 'damaged', problems: [`${basename(path)}: could not be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`] };
  } finally {
    closeSync(fd);
  }
}

export type FileRead = { state: 'missing' } | { state: 'damaged'; problems: string[]; text?: string } | { state: 'ok'; value: unknown; text: string };

/** A JSON file the app reads: missing, damaged (with why), or its value and text. */
export function readJsonFile(path: string, maxBytes = 8 * 1024 * 1024): FileRead {
  const r = readBounded(path, maxBytes);
  if (r.state !== 'ok') return r;
  const text = r.buf.toString('utf8');
  try {
    return { state: 'ok', value: JSON.parse(text), text };
  } catch (e) {
    return { state: 'damaged', problems: [`${basename(path)}: not valid JSON: ${(e as Error).message}`], text };
  }
}

export interface Scan {
  state: 'missing' | 'damaged' | 'ok';
  /** whole lines, empty ones left out, at most maxLines */
  lines: string[];
  /** the file ends with a line that has no newline yet */
  partialTail: boolean;
  /** there was more than the limits let through */
  over: boolean;
  problems: string[];
}

/** The complete lines of a JSONL file, within a byte and a line limit. */
export function scanLines(path: string, o: { maxBytes: number; maxLines: number }): Scan {
  const r = readBounded(path, o.maxBytes, true);
  if (r.state === 'missing') return { state: 'missing', lines: [], partialTail: false, over: false, problems: [] };
  if (r.state === 'damaged') return { state: 'damaged', lines: [], partialTail: false, over: false, problems: r.problems };
  const buf = r.buf;
  const end = buf.lastIndexOf(0x0a);
  const partialTail = !r.over && end < buf.length - 1;
  let over = r.over;
  const lines: string[] = [];
  // line by line up to the line limit, never the whole window split at once
  for (let at = 0; at <= end; ) {
    const nl = buf.indexOf(0x0a, at);
    const line = buf.toString('utf8', at, nl);
    at = nl + 1;
    if (!line.trim()) continue;
    if (lines.length >= o.maxLines) {
      over = true;
      break;
    }
    lines.push(line);
  }
  return { state: 'ok', lines, partialTail, over, problems: [] };
}

/** A file's size in bytes, 0 when it is missing. */
export function fileBytes(path: string): number {
  try {
    return lstatSync(path).size;
  } catch {
    return 0;
  }
}

const queues = new Map<string, Promise<unknown>>();

/** Runs fn after every earlier fn for the same key has finished. */
export function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  queues.set(key, tail);
  tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}
