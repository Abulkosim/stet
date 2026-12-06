// The owner key: checked in constant time, never kept in the cookie, wrong guesses slowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyMatches, tokenFor, tokenValid, Limiter, TOKEN_MAX_AGE_MS } from '../../src/lib/server/owner.ts';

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

test('the cookie holds a token derived from the key, never the key itself', () => {
  const t = tokenFor(KEY, 1_000);
  assert.ok(!t.includes(KEY));
  assert.ok(!t.includes(Buffer.from(KEY).toString('base64')));
  assert.match(t, /^v1\.\d+\.[0-9a-f]{64}$/);
  assert.equal(tokenValid(t, KEY, 2_000), true);
});

test('a token stops working when the key changes, when tampered with, or when too old', () => {
  const t = tokenFor(KEY, 1_000);
  assert.equal(tokenValid(t, KEY + '-rotated', 2_000), false);
  assert.equal(tokenValid(t.replace(/.$/, (c) => (c === '0' ? '1' : '0')), KEY, 2_000), false);
  assert.equal(tokenValid(t.replace('v1.1000.', 'v1.9999.'), KEY, 20_000), false);
  assert.equal(tokenValid(t, KEY, 1_000 + TOKEN_MAX_AGE_MS + 1), false);
  assert.equal(tokenValid(tokenFor(KEY, 50_000), KEY, 1_000), false, 'issued in the future');
  assert.equal(tokenValid(undefined, KEY, 2_000), false);
  assert.equal(tokenValid('', KEY, 2_000), false);
  assert.equal(tokenValid('garbage', KEY, 2_000), false);
  assert.equal(tokenValid(t, '', 2_000), false, 'no key on the server');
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
