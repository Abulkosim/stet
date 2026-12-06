// Review 4, F1 and F15: a refused or failed write says its true cause in plain words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusal, failure } from '../../src/lib/said.ts';

test('a refusal says what the server said, after what did not happen', () => {
  assert.equal(refusal('Not sent', 401, { error: 'no-key', message: 'This device does not have the owner key yet. Enter it in Settings.' }, 'http://127.0.0.1:3000'), 'Not sent. This device does not have the owner key yet. Enter it in Settings.');
  assert.equal(refusal('Not sent', 503, { error: 'no-data', message: 'This server has no data folder set, so nothing can be changed.' }, 'http://x'), 'Not sent. This server has no data folder set, so nothing can be changed.');
});

test('a 403 from the origin check is not "could not be reached": it names the address', () => {
  const s = refusal('Not sent', 403, { error: 'cross-origin', message: "Changes are taken only from Stet's own pages." }, 'http://192.168.1.5:3000');
  assert.doesNotMatch(s, /could not be reached/);
  assert.match(s, /http:\/\/192\.168\.1\.5:3000/);
  assert.match(s, /STET_ORIGIN/);
});

test('no answer, a server failure and no connection are three different things', () => {
  assert.equal(failure('Not sent', false), 'Not sent: no connection.');
  assert.equal(failure('Not sent', true), 'Not sent: Stet did not answer. Try again.');
  assert.equal(refusal('Not sent', 500, null, 'http://x'), 'Not sent: Stet failed on its side (error 500). Try again; if it keeps failing, its log says why.');
  assert.equal(refusal('Not sent', 502, null, 'http://x'), 'Not sent: Stet did not answer (error 502). Try again.');
});
