// Every write comes from Stet's own pages, as JSON, and small.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameOrigin, readJson } from '../../src/lib/server/request.ts';

const ORIGIN = 'https://stet.example.org';
const h = (o: Record<string, string>) => new Headers(o);

test('same origin: Sec-Fetch-Site same-origin, or an Origin header that matches', () => {
  assert.equal(sameOrigin(h({ 'sec-fetch-site': 'same-origin', origin: ORIGIN }), ORIGIN), true);
  assert.equal(sameOrigin(h({ origin: ORIGIN }), ORIGIN), true);
  assert.equal(sameOrigin(h({ 'sec-fetch-site': 'same-origin' }), ORIGIN), true);
});

test('not the same origin: another site, a sibling, none said, or a mismatch between the two', () => {
  assert.equal(sameOrigin(h({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.com' }), ORIGIN), false);
  assert.equal(sameOrigin(h({ 'sec-fetch-site': 'same-site', origin: 'https://other.example.org' }), ORIGIN), false);
  assert.equal(sameOrigin(h({ origin: 'https://evil.example.com' }), ORIGIN), false);
  assert.equal(sameOrigin(h({ origin: 'null' }), ORIGIN), false);
  assert.equal(sameOrigin(h({}), ORIGIN), false, 'a write that says nothing of where it came from');
  assert.equal(sameOrigin(h({ 'sec-fetch-site': 'none' }), ORIGIN), false, 'typed in the address bar: not a write from a page');
  assert.equal(sameOrigin(h({ 'sec-fetch-site': 'same-origin', origin: 'https://evil.example.com' }), ORIGIN), false);
  assert.equal(sameOrigin(h({ origin: ORIGIN + '.evil.example.com' }), ORIGIN), false);
});

const req = (body: string, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  new Request('https://stet.example.org/api/x', { method: 'POST', body, headers });

test('readJson: JSON within the limit is read', async () => {
  const r = await readJson(req('{"a":1}'), 100);
  assert.deepEqual(r, { ok: true, value: { a: 1 } });
  const c = await readJson(req('[1]', { 'content-type': 'application/json; charset=utf-8' }), 100);
  assert.equal(c.ok, true);
});

test('readJson: not JSON, too big (said or sent), or not parseable is refused with its status', async () => {
  const form = await readJson(req('a=1', { 'content-type': 'application/x-www-form-urlencoded' }), 100);
  assert.equal(!form.ok && form.status, 415);
  const plain = await readJson(req('{}', { 'content-type': 'text/plain' }), 100);
  assert.equal(!plain.ok && plain.status, 415);
  const big = await readJson(req(JSON.stringify({ s: 'x'.repeat(500) })), 100);
  assert.equal(!big.ok && big.status, 413);
  const said = await readJson(req('{}', { 'content-type': 'application/json', 'content-length': '5000' }), 100);
  assert.equal(!said.ok && said.status, 413);
  const bad = await readJson(req('{"a":'), 100);
  assert.equal(!bad.ok && bad.status, 400);
});
