// Every write comes from Stet's own pages, as JSON, and small.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameOrigin, secureRequest, publicOrigin, readJson } from '../../src/lib/server/request.ts';

const ORIGIN = 'https://stet.example.org';
const h = (o: Record<string, string>) => new Headers(o);
const at = (o: Record<string, string>, host = 'stet.example.org') => h({ host, ...o });

test('same origin: an Origin whose host is the request\'s Host, and Sec-Fetch-Site same-origin when sent', () => {
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'same-origin', origin: ORIGIN }), {}), true);
  assert.equal(sameOrigin(at({ origin: ORIGIN }), {}), true);
  // review 4, finding 3: plain http on the loopback, no ORIGIN set anywhere
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:5311' }, '127.0.0.1:5311'), {}), true);
  // with STET_ORIGIN set, the origin must be exactly it
  assert.equal(sameOrigin(at({ origin: ORIGIN }), { STET_ORIGIN: ORIGIN }), true);
  assert.equal(sameOrigin(at({ origin: 'http://stet.example.org' }), { STET_ORIGIN: ORIGIN }), false);
  // behind a proxy that names the host in its own header
  assert.equal(sameOrigin(h({ host: '127.0.0.1:5311', 'x-forwarded-host': 'stet.example.org', origin: ORIGIN }), { HOST_HEADER: 'x-forwarded-host' }), true);
  assert.equal(sameOrigin(h({ host: 'stet.example.org', origin: ORIGIN }), { HOST_HEADER: 'x-forwarded-host' }), false);
});

test('not the same origin: another site, a sibling, no Origin, or a host that differs', () => {
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.com' }), {}), false);
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'same-site', origin: 'https://other.example.org' }), {}), false);
  assert.equal(sameOrigin(at({ origin: 'https://evil.example.com' }), {}), false);
  assert.equal(sameOrigin(at({ origin: 'null' }), {}), false);
  assert.equal(sameOrigin(at({}), {}), false, 'a write that says nothing of where it came from');
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'same-origin' }), {}), false, 'no Origin: refused');
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'none', origin: ORIGIN }), {}), false, 'typed in the address bar: not a write from a page');
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'same-origin', origin: 'https://evil.example.com' }), {}), false);
  assert.equal(sameOrigin(at({ origin: ORIGIN + '.evil.example.com' }), {}), false);
  assert.equal(sameOrigin(h({ origin: ORIGIN }), {}), false, 'no Host');
});

test('review 4, finding 3: the cookie is Secure when the request came over https, as STET_ORIGIN or the protocol header says', () => {
  assert.equal(secureRequest(at({}), {}), false);
  assert.equal(secureRequest(at({}), { STET_ORIGIN: ORIGIN }), true);
  assert.equal(secureRequest(at({}), { STET_ORIGIN: 'http://127.0.0.1:5311' }), false);
  assert.equal(secureRequest(at({ 'x-forwarded-proto': 'https' }), { PROTOCOL_HEADER: 'x-forwarded-proto' }), true);
  assert.equal(secureRequest(at({ 'x-forwarded-proto': 'http' }), { PROTOCOL_HEADER: 'x-forwarded-proto' }), false);
  // a header no proxy was configured to set is not believed
  assert.equal(secureRequest(at({ 'x-forwarded-proto': 'https' }), {}), false);
  assert.equal(publicOrigin(at({}, '127.0.0.1:5311'), {}), 'http://127.0.0.1:5311');
  assert.equal(publicOrigin(at({}, '127.0.0.1:5311'), { STET_ORIGIN: ORIGIN }), ORIGIN);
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
