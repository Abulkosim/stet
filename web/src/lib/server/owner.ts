// The owner key. Every write (settings, sent links) needs it; reading never does.
//
// - The key comes from STET_OWNER_KEY in the server's environment. It is never logged,
//   never echoed, and never stored on the device. A key shorter than 24 characters is
//   refused: writes stay off and Settings says why (review 4, finding 10).
// - A guess is compared in constant time: both sides are hashed to the same length first,
//   then compared with timingSafeEqual.
// - The right key gives the device a random session id (sessions.ts) in an httpOnly,
//   SameSite=Strict cookie; the server keeps only its hash, so signing out ends it for good.
// - Wrong keys are rate limited per address, in memory: five a minute, then a wait that
//   doubles each time, up to an hour.

import { createHash, timingSafeEqual } from 'node:crypto';
import type { Owner } from '../owner.ts';
import { hasSession, sessionsReadable, SESSION_MAX_AGE_S } from './sessions.ts';
import { dataDir } from '../edition/source.server.ts';

export const COOKIE = 'stet_owner';
export { SESSION_MAX_AGE_S };
export const MIN_KEY = 24;

type Env = Record<string, string | undefined>;
const raw = (env: Env) => (typeof env.STET_OWNER_KEY === 'string' ? env.STET_OWNER_KEY.trim() : '');

/** The key set on the server, or '' when writes are off (none set, or one too short to trust). */
export function serverKey(env: Env = process.env): string {
  const k = raw(env);
  return k.length >= MIN_KEY ? k : '';
}

/** A key is set but shorter than MIN_KEY: writes are refused, and Settings says so. */
export function keyTooShort(env: Env = process.env): boolean {
  const k = raw(env);
  return k.length > 0 && k.length < MIN_KEY;
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** True when `given` is the key. Constant time in the key's content; false when no key is set. */
export function keyMatches(given: unknown, key: string): boolean {
  if (!key || typeof given !== 'string' || !given) return false;
  return timingSafeEqual(digest(given), digest(key));
}

/** Where this device stands: no key on the server, not signed in, or signed in. */
export function ownerOf(cookie: string | undefined, env: Env = process.env, now = new Date()): Owner {
  const key = serverKey(env);
  if (!key) return 'off';
  const dir = dataDir(env).dir;
  if (!dir) return 'none';
  return hasSession({ data: dir }, key, cookie, now) ? 'ok' : 'none';
}

/**
 * True when this device sent its cookie but the list of signed-in devices cannot be read: it
 * may well have the key, so the page says that is not known, never "no key" (impeccable app-7 a).
 */
export function devicesUnknown(cookie: string | undefined, env: Env = process.env): boolean {
  if (!cookie || !serverKey(env)) return false;
  const dir = dataDir(env).dir;
  return !!dir && !sessionsReadable({ data: dir });
}

// ------------------------------------------------------------------ rate limit

interface Entry {
  fails: number[]; // times of wrong keys in the last minute
  strikes: number; // waits served so far
  until: number; // locked until
  seen: number;
}

export interface LimiterOptions {
  perMinute?: number;
  base?: number; // the first wait, ms
  max?: number; // the longest wait, ms
  now?: () => number;
  maxEntries?: number;
}

export class Limiter {
  #m = new Map<string, Entry>();
  #o: Required<LimiterOptions>;
  constructor(o: LimiterOptions = {}) {
    this.#o = { perMinute: 5, base: 60_000, max: 3_600_000, now: () => Date.now(), maxEntries: 10_000, ...o };
  }
  #get(addr: string): Entry {
    const now = this.#o.now();
    let e = this.#m.get(addr);
    if (!e) {
      // bounded: the address seen longest ago goes first (a Map keeps insertion order)
      while (this.#m.size >= this.#o.maxEntries) this.#m.delete(this.#m.keys().next().value!);
      e = { fails: [], strikes: 0, until: 0, seen: now };
      this.#m.set(addr, e);
    }
    // a day without a wrong key forgets the waits served
    if (now - e.seen > 86_400_000 && now >= e.until) e.strikes = 0;
    e.seen = now;
    e.fails = e.fails.filter((t) => now - t < 60_000);
    return e;
  }
  /** May this address try a key now? */
  check(addr: string): { ok: true } | { ok: false; retryAfter: number } {
    const e = this.#get(addr);
    const now = this.#o.now();
    if (now < e.until) return { ok: false, retryAfter: Math.ceil((e.until - now) / 1000) };
    return { ok: true };
  }
  /** A wrong key: how many tries are left this minute, and the wait if none are. */
  fail(addr: string): { left: number; retryAfter?: number } {
    const e = this.#get(addr);
    const now = this.#o.now();
    e.fails.push(now);
    if (e.fails.length >= this.#o.perMinute) {
      const wait = Math.min(this.#o.base * 2 ** e.strikes, this.#o.max);
      e.strikes++;
      e.until = now + wait;
      e.fails = [];
      return { left: 0, retryAfter: Math.ceil(wait / 1000) };
    }
    return { left: this.#o.perMinute - e.fails.length };
  }
  /** The right key: the count starts again (a wait already running is served in full). */
  succeed(addr: string): void {
    const e = this.#get(addr);
    e.fails = [];
    e.strikes = 0;
  }
  size(): number {
    return this.#m.size;
  }
}

/** The one limiter of this server process. */
export const limiter = new Limiter();
