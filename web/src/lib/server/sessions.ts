// Devices signed in with the owner key. The right key gives a device a random 256-bit
// session id, in its cookie; data/reader/sessions.json keeps only the id's SHA-256, with
// when it was first and last used.
//
// - A session ends on the server when its cookie would (SESSION_MAX_AGE_S after sign-in),
//   and at once when the device signs out: the record goes, so a copied cookie stops working.
// - Checking a session only reads. Every change to the file (sign in, sign out, last-used)
//   is made by this data folder's one writer (lock.ts), inside a write request.
// - At most 20 devices: the 21st sign-in is always kept, and the one used longest ago goes.
// - The file is tied to the key it was made under by an scrypt verifier with a random salt
//   kept beside it, so a copy of the file is no fast way to test guesses at the key. A new
//   key on the server ends every session. (A file from e7acb82, with its fast key tag, reads
//   as no sessions: each device signs in once more.)

import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { linkNew, readJsonFile, serial, writeAtomic } from './files.ts';

export const MAX_SESSIONS = 20;
/** how long a session lasts, on the server and in its cookie: 400 days, the most a browser keeps one */
export const SESSION_MAX_AGE_S = 400 * 86_400;
/** last-used times are written at most this often per device */
const TOUCH_MS = 60 * 60_000;
const MAX_FILE = 64 * 1024;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

interface Rec {
  hash: string;
  createdAt: string;
  lastUsedAt: string;
}
interface File {
  schema: 2;
  salt: string;
  verifier: string;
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
const handleOf = (hash: string) => sha(`handle\0${hash}`).slice(0, 12);
const ID = /^[A-Za-z0-9_-]{43}$/;
const HEX = (n: number) => new RegExp(`^[0-9a-f]{${n}}$`);
const isIso = (v: unknown) => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

// the verifier for this key and a salt, worked out once per salt in this process
const verifiers = new Map<string, string>();
function verifierOf(key: string, salt: string): string {
  const k = `${salt}\0${sha(key)}`;
  let v = verifiers.get(k);
  if (!v) {
    v = scryptSync(key, Buffer.from(salt, 'hex'), 32, SCRYPT).toString('hex');
    verifiers.set(k, v);
  }
  return v;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** How the file is read: replaced in tests, to fail a read on purpose (app-7 2). */
export const io = { read: (path: string, max: number) => readJsonFile(path, max) };

function readFile(p: P): File | null {
  const r = io.read(FILE(p), MAX_FILE);
  return r.state === 'ok' ? fileOf(r.value) : null;
}

function fileOf(value: unknown): File | null {
  const v = value as Partial<File> | null;
  if (!v || v.schema !== 2 || typeof v.salt !== 'string' || !HEX(32).test(v.salt) || typeof v.verifier !== 'string' || !HEX(64).test(v.verifier) || !Array.isArray(v.sessions)) return null;
  return v as File;
}

/** The sessions made under this key, or none (no file, another key's, or one not understood). */
function read(p: P, key: string): Rec[] {
  const f = readFile(p);
  if (!f || !same(f.verifier, verifierOf(key, f.salt))) return [];
  return f.sessions.filter((s): s is Rec => !!s && typeof s.hash === 'string' && HEX(64).test(s.hash) && isIso(s.createdAt) && isIso(s.lastUsedAt)).slice(0, MAX_SESSIONS);
}

/** Changes the sessions under this key, one change at a time; a file under another key starts again with a new salt. */
function change(p: P, key: string, fn: (s: Rec[]) => Rec[]): Promise<void> {
  return serial(FILE(p), async () => {
    const r = io.read(FILE(p), MAX_FILE);
    const f = r.state === 'ok' ? fileOf(r.value) : null;
    // a file there but damaged or not understood: a copy of it is kept before it is written over (impeccable app-7 b)
    if (r.state !== 'missing' && !f) await keepDamaged(p, new Date());
    const ours = !!f && same(f.verifier, verifierOf(key, f.salt));
    const salt = ours ? f!.salt : randomBytes(16).toString('hex');
    const file: File = { schema: 2, salt, verifier: verifierOf(key, salt), sessions: fn(ours ? read(p, key) : []) };
    await writeAtomic(FILE(p), JSON.stringify(file, null, 1) + '\n');
  });
}

/** Links the damaged file to sessions.unreadable-<time>.json, a name not taken; never replaces a file. */
async function keepDamaged(p: P, at: Date): Promise<void> {
  const first = `sessions.unreadable-${at.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-')}.json`;
  for (let n = 1; n <= 50; n++) {
    const name = n === 1 ? first : first.replace(/\.json$/, `-${n}.json`);
    if (await linkNew(FILE(p), join(p.data, 'reader', name))) {
      console.error(`stet: reader/sessions.json could not be read; kept as reader/${name}, and a new one is written`);
      return;
    }
  }
  throw new SessionsUnreadable();
}

const live = (s: Rec, now: Date) => now.getTime() - Date.parse(s.createdAt) < SESSION_MAX_AGE_S * 1000;

/** Signs a device in: its new session id, for the cookie. Only the writer calls this. */
export async function newSession(p: P, key: string, now = new Date()): Promise<string> {
  const id = randomBytes(32).toString('base64url');
  const at = now.toISOString();
  await change(p, key, (s) => [
    // the others, used most recently first (the hash breaks a tie), room left for the new one
    ...s
      .filter((x) => live(x, now))
      .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt) || a.hash.localeCompare(b.hash))
      .slice(0, MAX_SESSIONS - 1),
    { hash: sha(id), createdAt: at, lastUsedAt: at },
  ]);
  return id;
}

function find(p: P, key: string, id: unknown, now: Date): Rec | null {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  const hash = sha(id);
  const rec = read(p, key).find((s) => same(s.hash, hash));
  return rec && live(rec, now) ? rec : null;
}

/** True when `id` is a live session under this key. Reads only. */
export function hasSession(p: P, key: string, id: unknown, now = new Date()): boolean {
  return !!find(p, key, id, now);
}

/** Notes that a device was used, now and then. Only the writer calls this, inside a write request. */
export async function touchSession(p: P, key: string, id: unknown, now = new Date()): Promise<void> {
  const rec = find(p, key, id, now);
  if (!rec || now.getTime() - Date.parse(rec.lastUsedAt) <= TOUCH_MS) return;
  await change(p, key, (s) => s.map((x) => (x.hash === rec.hash ? { ...x, lastUsedAt: now.toISOString() } : x)));
}

/** The signed-in devices, first signed in first. */
export function listSessions(p: P, key: string, currentId: string | undefined, now = new Date()): Device[] {
  const mine = typeof currentId === 'string' && ID.test(currentId) ? sha(currentId) : null;
  return read(p, key)
    .filter((s) => live(s, now))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map((s) => ({ id: handleOf(s.hash), firstUsed: s.createdAt, lastUsed: s.lastUsedAt, current: s.hash === mine }));
}

/** A sessions file that is there and cannot be read (D P1 2): no sign-out can be confirmed. */
export class SessionsUnreadable extends Error {
  code = 'sessions-unreadable';
}

/** False when the sessions file is there and cannot be read whole: not the same as "no sessions". */
export function sessionsReadable(p: P): boolean {
  return io.read(FILE(p), MAX_FILE).state !== 'damaged';
}

/**
 * Drops records, whatever key they were made under; nothing else in the file changes. Only
 * the writer calls this. A file that is there and cannot be read is a failure, never "no
 * such session": once it reads again, a copy of the cookie would work (D P1 2).
 */
function drop(p: P, keep: (s: Rec) => boolean, check?: (sessions: Rec[]) => void): Promise<void> {
  return serial(FILE(p), async () => {
    // one read, inside the change: no file is "no sessions"; a file that cannot be read is a failure (app-7 2)
    const r = io.read(FILE(p), MAX_FILE);
    if (r.state === 'missing') return;
    if (r.state !== 'ok') throw new SessionsUnreadable('sessions.json could not be read');
    const f = fileOf(r.value);
    // a file not understood holds no session that works
    if (!f) return;
    const all = f.sessions.filter((s) => s && typeof s.hash === 'string');
    check?.(all);
    const sessions = all.filter(keep);
    await writeAtomic(FILE(p), JSON.stringify({ ...f, sessions }, null, 1) + '\n');
  });
}

/** The device asking is no longer signed in, seen inside the change itself (app-7 3). */
export class NotSignedIn extends Error {
  code = 'no-key';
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

/**
 * Signs out every device but this one (app-6, E). That this one is still signed in is checked
 * in the same read that picks who stays, so two devices doing this at once never sign each
 * other out (app-7 3).
 */
export function endOtherSessions(p: P, id: unknown, now = new Date()): Promise<void> {
  if (typeof id !== 'string' || !ID.test(id)) return Promise.reject(new NotSignedIn());
  const hash = sha(id);
  return drop(p, (s) => s.hash === hash, (all) => {
    const me = all.find((s) => same(s.hash, hash));
    if (!me || !isIso(me.createdAt) || !live(me, now)) throw new NotSignedIn();
  });
}

/** Signs every device out. */

export function endAllSessions(p: P): Promise<void> {
  return drop(p, () => false);
}
