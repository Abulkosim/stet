// Every write comes from Stet's own pages, as JSON, and small.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameOrigin, secureRequest, publicOrigin, readJson } from '../../src/lib/server/request.ts';
import { allowedOrigins, matchOrigin } from '../../src/lib/server/origins.ts';

const ORIGIN = 'https://stet.example.org';
const h = (o: Record<string, string>) => new Headers(o);
const at = (o: Record<string, string>, host = 'stet.example.org') => h({ host, ...o });
const SET = { STET_ORIGIN: ORIGIN };

test('B1: the allowed origins are STET_ORIGIN (comma-separated) and the adapter\'s ORIGIN; a bad one is said', () => {
  assert.deepEqual(allowedOrigins({ STET_ORIGIN: 'https://a.example.org, https://b.example.org/' }).origins, ['https://a.example.org', 'https://b.example.org']);
  assert.deepEqual(allowedOrigins({ ORIGIN: 'https://reader.example.org' }).origins, ['https://reader.example.org']);
  assert.deepEqual(allowedOrigins({ STET_ORIGIN: 'https://a.example.org', ORIGIN: 'https://a.example.org' }).origins, ['https://a.example.org']);
  assert.deepEqual(allowedOrigins({}).origins, []);
  assert.equal(allowedOrigins({ STET_ORIGIN: 'ftp://a.example.org' }).problems.length, 1);
  assert.equal(allowedOrigins({ STET_ORIGIN: 'https://a.example.org/path' }).problems.length, 1);
});

test('B1: a request is answered only at an allowed host; with none set, only at loopback names', () => {
  assert.equal(matchOrigin('127.0.0.1:5311', {}), 'http://127.0.0.1:5311');
  assert.equal(matchOrigin('localhost:5310', {}), 'http://localhost:5310');
  assert.equal(matchOrigin('[::1]:5311', {}), 'http://[::1]:5311');
  assert.equal(matchOrigin('stet.example.org', {}), null, 'an unknown name, no origin set: refused');
  assert.equal(matchOrigin('rebind.attacker.example', {}), null);
  assert.equal(matchOrigin('stet.example.org', SET), ORIGIN);
  assert.equal(matchOrigin('stet.example.org:443', SET), ORIGIN);
  assert.equal(matchOrigin('127.0.0.1:5311', SET), null, 'with an origin set, the loopback is not another way in');
  assert.equal(matchOrigin('evil.example.com', SET), null);
  assert.equal(matchOrigin(null, {}), null);
  assert.equal(matchOrigin('reader.example.org', { ORIGIN: 'https://reader.example.org' }), 'https://reader.example.org');
});

test('B1: a write\'s Origin must be the allowed origin the request was made to; Sec-Fetch-Site same-origin when sent', () => {
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'same-origin', origin: ORIGIN }), SET), true);
  assert.equal(sameOrigin(at({ origin: ORIGIN }), SET), true);
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:5311' }, '127.0.0.1:5311'), {}), true);
  assert.equal(sameOrigin(at({ origin: ORIGIN }), {}), false, 'no origin set: stet.example.org is not loopback');
  assert.equal(sameOrigin(at({ origin: 'http://stet.example.org' }), SET), false, 'the scheme counts');
  assert.equal(sameOrigin(h({ host: '127.0.0.1:5311', 'x-forwarded-host': 'stet.example.org', origin: ORIGIN }), { ...SET, HOST_HEADER: 'x-forwarded-host' }), true);
  assert.equal(sameOrigin(h({ host: 'stet.example.org', origin: ORIGIN }), { ...SET, HOST_HEADER: 'x-forwarded-host' }), false);
  for (const [o, site] of [['https://evil.example.com', 'cross-site'], ['https://other.example.org', 'same-site'], ['null', ''], [ORIGIN + '.evil.example.com', '']] as const)
    assert.equal(sameOrigin(at({ origin: o, ...(site ? { 'sec-fetch-site': site } : {}) }), SET), false, o);
  assert.equal(sameOrigin(at({}), SET), false, 'no Origin');
  assert.equal(sameOrigin(at({ 'sec-fetch-site': 'none', origin: ORIGIN }), SET), false, 'typed in the address bar');
  assert.equal(sameOrigin(h({ origin: ORIGIN }), SET), false, 'no Host');
});

test('B1: the cookie is Secure exactly when the matched origin is https; the public origin is the matched one', () => {
  assert.equal(secureRequest(at({}), SET), true);
  assert.equal(secureRequest(at({}, 'reader.example.org'), { ORIGIN: 'https://reader.example.org' }), true, 'the adapter\'s ORIGIN alone (Codex P1 8)');
  assert.equal(secureRequest(at({}, '127.0.0.1:5311'), {}), false);
  assert.equal(secureRequest(at({}, 'a.example.org'), { STET_ORIGIN: 'http://a.example.org,https://b.example.org' }), false);
  assert.equal(secureRequest(at({}, 'b.example.org'), { STET_ORIGIN: 'http://a.example.org,https://b.example.org' }), true);
  // a protocol header nobody set up is not believed
  assert.equal(secureRequest(at({ 'x-forwarded-proto': 'https' }, '127.0.0.1:5311'), {}), false);
  assert.equal(publicOrigin(at({}, '127.0.0.1:5311'), {}), 'http://127.0.0.1:5311');
  assert.equal(publicOrigin(at({}), SET), ORIGIN);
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

test('D P2 9: one host under both http and https is refused at start, in plain words', () => {
  const a = allowedOrigins({ STET_ORIGIN: 'http://reader.example.org,https://reader.example.org' });
  assert.equal(a.problems.length, 1);
  assert.match(a.problems[0], /reader\.example\.org.*both http and https/);
  assert.equal(allowedOrigins({ STET_ORIGIN: 'http://reader.example.org:8080', ORIGIN: 'https://reader.example.org:8080' }).problems.length, 1);
  assert.equal(allowedOrigins({ STET_ORIGIN: 'http://reader.example.org,https://reader.example.org:8443' }).problems.length, 0, 'two hosts as a browser sends them');
});

test('app-6: the start-up line names an address that answers', async () => {
  const { answersAt } = await import('../../src/lib/server/origins.ts');
  assert.equal(answersAt(['http://stet.test:5319', 'https://b.example.org'], '127.0.0.1', 5319), 'http://stet.test:5319');
  assert.equal(answersAt([], '127.0.0.1', 5311), 'http://127.0.0.1:5311');
  assert.equal(answersAt([], '0.0.0.0', 3000), 'http://localhost:3000');
  assert.equal(answersAt([], '192.0.2.4', 3000), null, 'listening where no loopback name reaches it');
});

test('app-7 10: origins that one Host could match are refused at start, judged as the matcher judges', () => {
  for (const pair of ['https://reader.example.org,http://reader.example.org:443', 'http://reader.example.org:443,https://reader.example.org', 'http://reader.example.org,https://reader.example.org:80'])
    assert.ok(allowedOrigins({ STET_ORIGIN: pair }).problems.some((x) => /listed under both http and https/.test(x)), pair);
  // two that no Host can confuse are fine
  for (const pair of ['https://reader.example.org,http://reader.example.org:8080', 'https://a.example.org,http://b.example.org'])
    assert.deepEqual(allowedOrigins({ STET_ORIGIN: pair }).problems, [], pair);
});
