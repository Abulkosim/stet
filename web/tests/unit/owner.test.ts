// The owner key: checked in constant time, never kept in the cookie, wrong guesses slowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { keyMatches, Limiter, serverKey, keyTooShort, ownerOf } from '../../src/lib/server/owner.ts';
import { newSession, endSession, endAllSessions, endDevice, listSessions } from '../../src/lib/server/sessions.ts';

// a made-up key, for tests only
const KEY = 'test-owner-key-not-a-secret-7f3a';

test('the right key matches; a wrong, empty, shorter, longer or non-string one does not', () => {
  assert.equal(keyMatches(KEY, KEY), true);
  assert.equal(keyMatches('test-owner-key-not-a-secret-7f3b', KEY), false);
  assert.equal(keyMatches('', KEY), false);
  assert.equal(keyMatches(KEY.slice(0, -1), KEY), false);
  assert.equal(keyMatches(KEY + 'x', KEY), false);
  assert.equal(keyMatches(undefined, KEY), false);
  assert.equal(keyMatches(42, KEY), false);
  assert.equal(keyMatches({ toString: () => KEY }, KEY), false);
});

test('no key on the server: nothing matches, not even an empty string', () => {
  assert.equal(keyMatches('', ''), false);
  assert.equal(keyMatches('x', ''), false);
});

const folder = () => {
  const data = mkdtempSync(join(tmpdir(), 'stet-owner-'));
  return { data, config: resolve(import.meta.dirname, '../../../config') };
};
const envFor = (p: { data: string }, key = KEY) => ({ STET_OWNER_KEY: key, STET_DATA_DIR: p.data });

test('review 4, finding 10: a key shorter than 24 characters turns every write off', () => {
  assert.equal(serverKey({ STET_OWNER_KEY: 'x' }), '');
  assert.equal(keyTooShort({ STET_OWNER_KEY: 'x' }), true);
  assert.equal(keyTooShort({ STET_OWNER_KEY: 'a'.repeat(23) }), true);
  assert.equal(serverKey({ STET_OWNER_KEY: 'a'.repeat(24) }), 'a'.repeat(24));
  assert.equal(keyTooShort({ STET_OWNER_KEY: 'a'.repeat(24) }), false);
  assert.equal(keyTooShort({}), false, 'no key at all is "off", not "too short"');
  const p = folder();
  assert.equal(ownerOf('anything', { STET_OWNER_KEY: 'short', STET_DATA_DIR: p.data }), 'off');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 10: the cookie holds a random session id; only its hash is stored', async () => {
  const p = folder();
  const id = await newSession(p, KEY, new Date('2026-12-06T08:00:00Z'));
  assert.match(id, /^[A-Za-z0-9_-]{43}$/, '256 random bits');
  const file = readFileSync(join(p.data, 'reader/sessions.json'), 'utf8');
  assert.ok(!file.includes(id), 'the id is not on disk');
  assert.ok(!file.includes(KEY), 'nor the key');
  assert.equal(ownerOf(id, envFor(p)), 'ok');
  assert.equal(ownerOf(id.slice(0, -1) + (id.endsWith('A') ? 'B' : 'A'), envFor(p)), 'none');
  assert.equal(ownerOf(undefined, envFor(p)), 'none');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 10: a token issued before sign out fails after it', async () => {
  const p = folder();
  const id = await newSession(p, KEY);
  const other = await newSession(p, KEY);
  assert.equal(ownerOf(id, envFor(p)), 'ok');
  await endSession(p, id);
  assert.equal(ownerOf(id, envFor(p)), 'none', 'a copied cookie stops working');
  assert.equal(ownerOf(other, envFor(p)), 'ok', 'the other device stays signed in');
  await endAllSessions(p);
  assert.equal(ownerOf(other, envFor(p)), 'none');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 10: the old HMAC token of 0103da9 is not a session', async () => {
  const p = folder();
  const { createHmac } = await import('node:crypto');
  const old = `v1.${Date.now()}.${createHmac('sha256', KEY).update(`stet-owner-v1:${Date.now()}`).digest('hex')}`;
  assert.equal(ownerOf(old, envFor(p)), 'none');
  rmSync(p.data, { recursive: true });
});

test('review 4, finding 10: at most 20 devices, the one used longest ago goes first; a new key ends them all', async () => {
  const p = folder();
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  const ids: string[] = [];
  for (let i = 0; i < 21; i++) ids.push(await newSession(p, KEY, new Date(t0 + i * 60_000)));
  const list = listSessions(p, KEY, ids[20]);
  assert.equal(list.length, 20);
  assert.equal(ownerOf(ids[0], envFor(p)), 'none', 'the oldest was dropped');
  assert.equal(ownerOf(ids[1], envFor(p)), 'ok');
  assert.equal(list.filter((d) => d.current).length, 1);
  assert.ok(list.every((d) => /^[0-9a-f]{12}$/.test(d.id) && !ids.includes(d.id)), 'a short public handle, not the id or its hash');
  await endDevice(p, list.find((d) => !d.current)!.id);
  assert.equal(listSessions(p, KEY, ids[20]).length, 19);
  assert.equal(ownerOf(ids[20], envFor(p, KEY + '-rotated')), 'none', 'a new key on the server ends every session');
  rmSync(p.data, { recursive: true });
});

test('rate limit: five wrong keys a minute, then a wait that grows', () => {
  let now = 0;
  const l = new Limiter({ now: () => now });
  const ip = '203.0.113.7';
  for (let i = 0; i < 4; i++) {
    assert.equal(l.check(ip).ok, true);
    assert.equal(l.fail(ip).left, 4 - i);
  }
  assert.equal(l.check(ip).ok, true);
  const fifth = l.fail(ip);
  assert.equal(fifth.left, 0);
  assert.equal(fifth.retryAfter, 60);
  const locked = l.check(ip);
  assert.equal(locked.ok, false);
  assert.equal(!locked.ok && locked.retryAfter, 60);
  // another address is not held up
  assert.equal(l.check('198.51.100.1').ok, true);
  now += 61_000;
  assert.equal(l.check(ip).ok, true);
  for (let i = 0; i < 5; i++) l.fail(ip);
  const second = l.check(ip);
  assert.equal(!second.ok && second.retryAfter, 120, 'the second wait is twice the first');
  now += 121_000;
  for (let i = 0; i < 5; i++) l.fail(ip);
  const third = l.check(ip);
  assert.equal(!third.ok && third.retryAfter, 240);
});

test('rate limit: wrong keys spread over more than a minute are not held up', () => {
  let now = 0;
  const l = new Limiter({ now: () => now });
  for (let i = 0; i < 12; i++) {
    assert.equal(l.check('a').ok, true, `try ${i}`);
    l.fail('a');
    now += 15_000;
  }
});

test('rate limit: the right key clears the count, but not a wait in progress', () => {
  let now = 0;
  const l = new Limiter({ now: () => now });
  for (let i = 0; i < 4; i++) l.fail('a');
  l.succeed('a');
  for (let i = 0; i < 4; i++) l.fail('a');
  assert.equal(l.check('a').ok, true);
  l.fail('a');
  assert.equal(l.check('a').ok, false);
  l.succeed('a');
  assert.equal(l.check('a').ok, false, 'a wait is served in full');
});

test('rate limit: the wait never grows past an hour, and memory stays bounded', () => {
  let now = 0;
  const l = new Limiter({ now: () => now, maxEntries: 100 });
  for (let round = 0; round < 12; round++) {
    for (let i = 0; i < 5; i++) l.fail('a');
    const c = l.check('a');
    assert.ok(!c.ok && c.retryAfter <= 3600);
    now += 3_600_001;
  }
  for (let i = 0; i < 1000; i++) l.fail(`10.0.${i >> 8}.${i & 255}`);
  assert.ok(l.size() <= 100);
});
