// Devices signed in with the owner key (review 4, finding 10). The right key gives a device
// a random 256-bit session id, in its cookie; data/reader/sessions.json keeps only the id's
// SHA-256, with when it was first and last used. Signing out deletes the record, so a
// copied cookie stops working at once. At most 20 devices: a 21st drops the one used
// longest ago. The file also keeps a tag of the key it was made under, so a new key on the
// server ends every session.

import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readJsonFile, serial, writeAtomic } from './files.ts';

export const MAX_SESSIONS = 20;
/** last-used times are written at most this often per device */
const TOUCH_MS = 60 * 60_000;

interface Rec {
  hash: string;
  createdAt: string;
  lastUsedAt: string;
}
interface File {
  schema: 1;
  keyTag: string;
  sessions: Rec[];
}

export interface Device {
  /** a short public handle (not the id, not its hash) */
  id: string;
  firstUsed: string;
  lastUsed: string;
  current: boolean;
}

type P = { data: string };
const FILE = (p: P) => join(p.data, 'reader', 'sessions.json');
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const tagOf = (key: string) => sha(`stet-sessions-v1\0${key}`).slice(0, 32);
const handleOf = (hash: string) => sha(`handle\0${hash}`).slice(0, 12);
const ID = /^[A-Za-z0-9_-]{43}$/;
const isIso = (v: unknown) => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

function read(p: P, key: string): Rec[] {
  const r = readJsonFile(FILE(p), 64 * 1024);
  if (r.state !== 'ok') return [];
  const v = r.value as Partial<File> | null;
  if (!v || v.schema !== 1 || v.keyTag !== tagOf(key) || !Array.isArray(v.sessions)) return [];
  return v.sessions.filter((s): s is Rec => !!s && typeof s.hash === 'string' && /^[0-9a-f]{64}$/.test(s.hash) && isIso(s.createdAt) && isIso(s.lastUsedAt)).slice(0, MAX_SESSIONS);
}

function write(p: P, key: string, sessions: Rec[]): Promise<void> {
  const file: File = { schema: 1, keyTag: tagOf(key), sessions };
  return writeAtomic(FILE(p), JSON.stringify(file, null, 1) + '\n');
}

const change = (p: P, key: string, fn: (s: Rec[]) => Rec[]) => serial(FILE(p), () => write(p, key, fn(read(p, key))));

/** Signs a device in: its new session id, for the cookie. */
export async function newSession(p: P, key: string, now = new Date()): Promise<string> {
  const id = randomBytes(32).toString('base64url');
  const at = now.toISOString();
  await change(p, key, (s) =>
    [...s, { hash: sha(id), createdAt: at, lastUsedAt: at }]
      .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt))
      .slice(0, MAX_SESSIONS),
  );
  return id;
}

/** True when `id` is a live session under this key. Notes the use, now and then. */
export function hasSession(p: P, key: string, id: unknown, now = new Date()): boolean {
  if (typeof id !== 'string' || !ID.test(id)) return false;
  const hash = sha(id);
  const rec = read(p, key).find((s) => s.hash === hash);
  if (!rec) return false;
  if (now.getTime() - Date.parse(rec.lastUsedAt) > TOUCH_MS) {
    void change(p, key, (s) => s.map((x) => (x.hash === hash ? { ...x, lastUsedAt: now.toISOString() } : x))).catch(() => {});
  }
  return true;
}

/** The signed-in devices, first signed in first. */
export function listSessions(p: P, key: string, currentId: string | undefined): Device[] {
  const mine = typeof currentId === 'string' && ID.test(currentId) ? sha(currentId) : null;
  return read(p, key)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map((s) => ({ id: handleOf(s.hash), firstUsed: s.createdAt, lastUsed: s.lastUsedAt, current: s.hash === mine }));
}

/** Read without the key: used to drop records whatever key they were made under. */
function readAny(p: P): File | null {
  const r = readJsonFile(FILE(p), 64 * 1024);
  if (r.state !== 'ok') return null;
  const v = r.value as Partial<File> | null;
  return v && v.schema === 1 && typeof v.keyTag === 'string' && Array.isArray(v.sessions) ? (v as File) : null;
}

function drop(p: P, keep: (s: Rec) => boolean): Promise<void> {
  return serial(FILE(p), async () => {
    const f = readAny(p);
    if (!f) return;
    const sessions = f.sessions.filter((s) => s && typeof s.hash === 'string' && keep(s));
    await writeAtomic(FILE(p), JSON.stringify({ ...f, sessions }, null, 1) + '\n');
  });
}

/** Signs this device out, on the server: its cookie no longer works anywhere. */
export function endSession(p: P, id: unknown): Promise<void> {
  if (typeof id !== 'string' || !ID.test(id)) return Promise.resolve();
  const hash = sha(id);
  return drop(p, (s) => s.hash !== hash);
}

/** Signs one listed device out, by its public handle. */
export function endDevice(p: P, handle: string): Promise<void> {
  return drop(p, (s) => handleOf(s.hash) !== handle);
}

/** Signs every device out. */
export function endAllSessions(p: P): Promise<void> {
  return drop(p, () => false);
}
