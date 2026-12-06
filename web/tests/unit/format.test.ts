import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline, sentences, splitWhy, plural, longDate, windowLine, isVersionTitle, zonedTime, clock, dayMonthOf, zoneOf, evidenceLine } from '../../src/lib/edition/format.ts';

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
  // long code with spaces wraps at its spaces; a leading slash is not a break point
  const [s] = inline('`/plugin install <git address> --scope user`');
  assert.equal(s.parts, undefined);
  assert.equal(s.nb, undefined);
  // camelCase may break between its humps; short code keeps to one line at normal sizes
  const [c] = inline('`toolCallConcurrency: 3`');
  assert.deepEqual(c.parts, ['tool', 'Call', 'Concurrency: 3']);
  assert.equal(c.nb, true);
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
  assert.equal(windowLine({ from: '2026-12-03T22:04:01.873Z', to: '2026-12-05T22:04:01.873Z' }), 'News from the 48 hours to 22:04 UTC');
  assert.equal(zonedTime('2026-12-05T07:02:00Z'), '07:02 UTC');
});

test('every time is shown in the edition zone, with its short name', () => {
  const at = '2026-12-05T22:04:00Z';
  assert.equal(zonedTime(at, 'Asia/Tashkent'), '03:04 GMT+5');
  assert.equal(clock(at, 'Asia/Tashkent'), '03:04');
  assert.equal(dayMonthOf(at, 'Asia/Tashkent'), '6 December');
  assert.equal(dayMonthOf(at), '5 December');
  assert.equal(zonedTime('2026-12-06T00:30:00Z', 'Europe/London'), '00:30 GMT');
  assert.equal(windowLine({ from: '2026-12-03T22:04:00Z', to: at }, 'Asia/Tashkent'), 'News from the 48 hours to 03:04 GMT+5');
  // no zone, or one that does not exist: UTC
  assert.equal(zoneOf({}), 'UTC');
  assert.equal(zoneOf({ timezone: 'Mars/Olympus' }), 'UTC');
  assert.equal(zoneOf({ timezone: 'Asia/Tashkent' }), 'Asia/Tashkent');
});

test('evidence reads as what was read, not as a link', () => {
  assert.equal(evidenceLine('full'), 'Full text read');
  assert.equal(evidenceLine('partial'), 'Part of the text read');
  assert.equal(evidenceLine('listing'), 'From the listing only');
});

test('version-only titles are recognised', () => {
  for (const t of ['v0.2.190', '0.13.13', 'ai@6.0.343', 'v2.4.5-rc.1']) assert.ok(isVersionTitle(t), t);
  for (const t of ['anthropic-sdk-python 2.17.0', 'Vercel CLI supports OIDC']) assert.ok(!isVersionTitle(t), t);
});
