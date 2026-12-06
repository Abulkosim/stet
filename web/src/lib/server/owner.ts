// The owner key. Every write (settings, sent links, saved sync) needs it; reading never does.
//
// - The key comes from STET_OWNER_KEY in the server's environment. It is never logged,
//   never echoed, and never stored on the device.
// - A guess is compared in constant time: both sides are hashed to the same length first,
//   then compared with timingSafeEqual.
// - The device keeps a token derived from the key and the time it was given (an HMAC), in
//   an httpOnly, SameSite=Strict cookie. Changing the key on the server ends every token.
// - Wrong keys are rate limited per address, in memory: five a minute, then a wait that
//   doubles each time, up to an hour.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Owner } from '../owner.ts';

export const COOKIE = 'stet_owner';
/** Not a secret: tells the page's script that this device has the key, so it syncs Saved. */
export const HINT = 'stet_keyed';
export const TOKEN_MAX_AGE_MS = 400 * 86_400_000;

/** The key set on the server, or '' when writes are off. Read on each call, so a test can set it. */
export function serverKey(env: Record<string, string | undefined> = process.env): string {
  return typeof env.STET_OWNER_KEY === 'string' ? env.STET_OWNER_KEY.trim() : '';
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** True when `given` is the key. Constant time in the key's content; false when no key is set. */
export function keyMatches(given: unknown, key: string): boolean {
  if (!key || typeof given !== 'string' || !given) return false;
  return timingSafeEqual(digest(given), digest(key));
}

function mac(key: string, issuedAt: number): string {
  return createHmac('sha256', key).update(`stet-owner-v1:${issuedAt}`).digest('hex');
}

/** The cookie's value: the version, when it was given, and an HMAC of both under the key. */
export function tokenFor(key: string, issuedAt: number): string {
  return `v1.${issuedAt}.${mac(key, issuedAt)}`;
}

export function tokenValid(token: string | undefined, key: string, now: number, maxAge = TOKEN_MAX_AGE_MS): boolean {
  if (!key || typeof token !== 'string') return false;
  const m = /^v1\.(\d{1,15})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return false;
  const issued = Number(m[1]);
  if (issued > now + 5_000 || now - issued > maxAge) return false;
  return timingSafeEqual(Buffer.from(m[2], 'hex'), Buffer.from(mac(key, issued), 'hex'));
}


export function ownerOf(cookie: string | undefined, env?: Record<string, string | undefined>, now = Date.now()): Owner {
  const key = serverKey(env);
  if (!key) return 'off';
  return tokenValid(cookie, key, now) ? 'ok' : 'none';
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
