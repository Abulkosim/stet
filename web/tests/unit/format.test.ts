import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline, sentences, splitWhy, plural, longDate, windowLine, isVersionTitle, utcTime } from '../../src/lib/edition/format.ts';

test('inline splits code between backticks and keeps spaces exactly', () => {
  assert.deepEqual(inline('ends `claude -p` and'), [
    { code: false, s: 'ends ' },
    { code: true, s: 'claude -p', nb: true },
    { code: false, s: ' and' },
  ]);
  assert.deepEqual(inline('no code here'), [{ code: false, s: 'no code here' }]);
  // an unmatched backtick stays as text
  assert.deepEqual(inline('a ` b'), [{ code: false, s: 'a ` b' }]);
  assert.equal(inline('`a``b`').map((r) => r.s).join('|'), 'a|b');
});

test('long code may break after _ / . : but never loses a character', () => {
  const [r] = inline('`CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR=1`');
  assert.equal(r.code, true);
  assert.equal(r.nb, undefined);
  assert.deepEqual(r.parts, ['CLAUDE_', 'CODE_', 'DISABLE_', 'UNCHECKED_', 'ACTIONS_', 'ERROR=1']);
  assert.equal(r.parts!.join(''), r.s);
  // long code with spaces wraps at its spaces, no break points added
  const [s] = inline('`/plugin install <git address> --scope user`');
  assert.equal(s.parts, undefined);
  assert.equal(s.nb, undefined);
});

test('sentences split after a stop and a capital, never inside code', () => {
  assert.deepEqual(sentences('One. Two `a. B` three. `x` four.'), ['One.', 'Two `a. B` three.', '`x` four.']);
  assert.deepEqual(sentences('Ollama 0.40.21 and llama.cpp v1.1.1 support it.'), ['Ollama 0.40.21 and llama.cpp v1.1.1 support it.']);
  assert.deepEqual(sentences('Ends at e.g. noon. Then'), ['Ends at e.g. noon.', 'Then']);
});

test('splitWhy shows one sentence, or two when both are short', () => {
  const long = 'A'.repeat(150) + '. ' + 'B'.repeat(80) + '.';
  assert.deepEqual(splitWhy(long), { lead: 'A'.repeat(150) + '.', rest: 'B'.repeat(80) + '.' });
  assert.deepEqual(splitWhy('Short one. Short two. Third.'), { lead: 'Short one. Short two.', rest: 'Third.' });
  assert.deepEqual(splitWhy('Only one.'), { lead: 'Only one.', rest: '' });
});

test('numbers and dates read plainly', () => {
  assert.equal(plural(1, 'story', 'stories'), '1 story');
  assert.equal(plural(1234, 'item', 'items'), '1,234 items');
  assert.equal(longDate('2026-12-05'), 'Saturday 5 December');
  assert.equal(windowLine({ from: '2026-12-03T22:04:01.873Z', to: '2026-12-05T22:04:01.873Z' }), 'The 48 hours to 22:04 UTC');
  assert.equal(utcTime('2026-12-05T07:02:00Z'), '07:02 UTC');
});

test('version-only titles are recognised', () => {
  for (const t of ['v0.2.190', '0.13.13', 'ai@6.0.343', 'v2.4.5-rc.1']) assert.ok(isVersionTitle(t), t);
  for (const t of ['anthropic-sdk-python 2.17.0', 'Vercel CLI supports OIDC']) assert.ok(!isVersionTitle(t), t);
});
