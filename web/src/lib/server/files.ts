// Files the app writes in the data folder, written whole or not at all. A missing
// folder is made with mode 700 (only the app's user reads or writes there).
// - writeAtomic: a temp file in the same folder, written, fsynced, renamed over the old
//   one, then the folder fsynced, so a reader sees the old file or the new, never half.
// - appendLine: one line added with O_APPEND in a single write, then fsynced; nothing
//   that was there is rewritten (the inbox, which the pipeline reads).
// - serial: changes to one file run one at a time in this process.

import { open, mkdir, rename, unlink } from 'node:fs/promises';
import { readFileSync, constants } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';

export async function writeAtomic(path: string, text: string): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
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
  const d = await open(dir, constants.O_RDONLY);
  try {
    await d.sync();
  } finally {
    await d.close();
  }
}

export async function appendLine(path: string, line: string): Promise<void> {
  if (/[\r\n]/.test(line)) throw new Error('appendLine takes one line');
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const fh = await open(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, 0o644);
  try {
    // one write call: with O_APPEND the line lands whole at the end
    await fh.write(Buffer.from(line + '\n', 'utf8'));
    await fh.sync();
  } finally {
    await fh.close();
  }
}

export type FileRead = { state: 'missing' } | { state: 'damaged'; problems: string[] } | { state: 'ok'; value: unknown; text: string };

/** A JSON file the app reads: missing, damaged (with why), or its value and text. */
export function readJsonFile(path: string, maxBytes = 8 * 1024 * 1024): FileRead {
  let text: string;
  try {
    const buf = readFileSync(path);
    if (buf.byteLength > maxBytes) return { state: 'damaged', problems: [`${basename(path)}: larger than ${maxBytes} bytes`] };
    text = buf.toString('utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' };
    return { state: 'damaged', problems: [`${basename(path)}: could not be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`] };
  }
  try {
    return { state: 'ok', value: JSON.parse(text), text };
  } catch (e) {
    return { state: 'damaged', problems: [`${basename(path)}: not valid JSON: ${(e as Error).message}`] };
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
