import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline, sentences, splitWhy, plural, longDate, windowLine, isVersionTitle, zonedTime, clock, dayMonthOf, zoneOf, evidenceLine, tail, accountLines, groupTrims, discussionOf } from '../../src/lib/edition/format.ts';

test('a flag in code never breaks: "--" stays with its word (review N6)', () => {
  const [, r] = inline('reopen with `codex resume --cloud` today');
  assert.equal(r.code, true);
  assert.deepEqual(r.parts, [{ s: 'codex resume ' }, { s: '--cloud', nb: true }]);
  assert.equal(r.parts!.map((p) => p.s).join(''), r.s);
  const [, q] = inline('in `claude -p` runs');
  assert.deepEqual(q.parts, [{ s: 'claude ' }, { s: '-p', nb: true }]);
  // a flag with its own break characters is still one piece
  const [f] = inline('`--max_tokens 5`');
  assert.deepEqual(f.parts, [{ s: '--max_tokens', nb: true }, { s: ' 5' }]);
});

test('inline splits code between backticks and keeps spaces exactly', () => {
  assert.deepEqual(inline('ends `claude -p` and'), [
    { code: false, s: 'ends ' },
    { code: true, s: 'claude -p', nb: true, parts: [{ s: 'claude ' }, { s: '-p', nb: true }] },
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
  assert.deepEqual(r.parts!.map((p) => p.s), ['CLAUDE_', 'CODE_', 'DISABLE_', 'UNCHECKED_', 'ACTIONS_', 'ERROR=1']);
  assert.equal(r.parts!.map((p) => p.s).join(''), r.s);
  // long code with spaces wraps at its spaces; a leading slash is not a break point
  const [s] = inline('`/plugin install <git address> --scope user`');
  assert.deepEqual(s.parts, [{ s: '/plugin install <git address> ' }, { s: '--scope', nb: true }, { s: ' user' }]);
  assert.equal(s.nb, undefined);
  // camelCase may break between its humps; short code keeps to one line at normal sizes
  const [c] = inline('`toolCallConcurrency: 3`');
  assert.deepEqual(c.parts!.map((p) => p.s), ['tool', 'Call', 'Concurrency: 3']);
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

test('numbers and dates read plainly; a number never parts from its noun (review N11)', () => {
  assert.equal(plural(1, 'story', 'stories'), '1\u00A0story');
  assert.equal(plural(1234, 'item', 'items'), '1,234\u00A0items');
  assert.equal(longDate('2026-12-05'), 'Saturday 5 December');
  assert.equal(windowLine({ from: '2026-12-03T22:04:01.873Z', to: '2026-12-05T22:04:01.873Z' }), 'News from the 48\u00A0hours to 22:04 UTC');
  assert.equal(zonedTime('2026-12-05T07:02:00Z'), '07:02 UTC');
});

test('every time is shown in the edition zone, with its short name', () => {
  const at = '2026-12-05T22:04:00Z';
  assert.equal(zonedTime(at, 'Asia/Tashkent'), '03:04 GMT+5');
  assert.equal(clock(at, 'Asia/Tashkent'), '03:04');
  assert.equal(dayMonthOf(at, 'Asia/Tashkent'), '6 December');
  assert.equal(dayMonthOf(at), '5 December');
  assert.equal(zonedTime('2026-12-06T00:30:00Z', 'Europe/London'), '00:30 GMT');
  assert.equal(windowLine({ from: '2026-12-03T22:04:00Z', to: at }, 'Asia/Tashkent'), 'News from the 48\u00A0hours to 03:04 GMT+5');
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

test('tail splits before the last word, never inside code', () => {
  assert.deepEqual(tail('Copilot usage metrics API'), { head: 'Copilot usage metrics ', last: 'API' });
  assert.deepEqual(tail('Run `codex resume --cloud`'), { head: 'Run ', last: '`codex resume --cloud`' });
  assert.deepEqual(tail('one'), { head: '', last: 'one' });
  assert.deepEqual(tail('odd ` tick'), { head: 'odd ` ', last: 'tick' });
  // review 4, F10: a title in a script without spaces, or a bare address, is one long
  // "word"; held on one line it is clipped. Only its last characters stay with the mark.
  const cjk = tail('東京で新しい言語モデルの評価方法が発表された');
  assert.ok(cjk.last.length <= 2 && cjk.head + cjk.last === '東京で新しい言語モデルの評価方法が発表された', JSON.stringify(cjk));
  const url = tail('https://example.org/a/very/long/path/to/a/post');
  assert.ok(url.last.length <= 2, JSON.stringify(url));
  // an address set as code is not split inside its backticks, nor held on one line
  const code = tail('`https://example.org/a/very/long/path/to/a/post`');
  assert.deepEqual(code, { head: '`https://example.org/a/very/long/path/to/a/post`', last: '' });
  assert.deepEqual(tail('Copilot usage metrics API'), { head: 'Copilot usage metrics ', last: 'API' });
});

test('the account is short lines, each a number and its noun, that add up to the items seen', () => {
  const a = accountLines({ itemsSeen: 122, kept: 6, routine: 76, merged: 21 }, 19);
  const sp = (s: string) => s.replace(/\u00A0/g, ' ');
  assert.equal(sp(a.total), '122 items');
  assert.deepEqual(a.lines.map(sp), ['6 kept', '19 cut with a reason', '76 routine releases', '21 repeats of the same news']);
  // each line is a number and its noun, joined so they never part
  for (const l of [a.total, ...a.lines]) assert.match(l, /^\d[\d,]*\u00A0\p{L}/u);
  const n = (s: string) => Number(s.replace(/\D.*$/, ''));
  assert.equal(a.lines.reduce((s, l) => s + n(l), 0), n(a.total));
  // parts that are none are left out; one is singular
  assert.deepEqual(accountLines({ itemsSeen: 8, kept: 6, routine: 1, merged: 0 }, 1).lines.map(sp), ['6 kept', '1 cut with a reason', '1 routine release']);
});

test('cut items that share a reason three or more times come together under it', () => {
  const t = (id: string, why: string) => ({ id, why });
  const blocks = groupTrims([t('a', 'minor update'), t('b', 'own reason'), t('c', 'Minor update'), t('d', 'outside'), t('e', 'minor update '), t('f', 'outside')]);
  assert.deepEqual(
    blocks.map((b) => [b.why, b.trims.map((x) => x.id)]),
    [['minor update', ['a', 'c', 'e']], ['own reason', ['b']], ['outside', ['d']], ['outside', ['f']]],
  );
});

test('a discussion line only from a whole discussion', () => {
  assert.deepEqual(discussionOf({ points: 1234, comments: 1, url: 'https://news.ycombinator.com/item?id=1' }), { url: 'https://news.ycombinator.com/item?id=1', line: '1,234\u00A0points, 1\u00A0comment' });
  assert.equal(discussionOf(undefined), null);
  assert.equal(discussionOf({ points: '12', comments: 3, url: 'https://x.y' }), null);
  assert.equal(discussionOf({ points: 12, comments: 3 }), null);
  assert.equal(discussionOf({ points: 12, comments: 3, url: 'javascript:alert(1)' }), null);
});

test('code with an inner hyphen is one piece, broken only if it cannot fit (review 3, R12)', () => {
  const [r] = inline('`llama-server`');
  assert.deepEqual(r.parts, [{ s: 'llama-server', unit: true }]);
  const [s] = inline('`@ai-sdk/tool-web-fetch`');
  assert.deepEqual(s.parts, [{ s: '@ai-sdk/', unit: true }, { s: 'tool-web-fetch', unit: true }]);
  // a flag stays a flag
  const [f] = inline('`--max-tokens 5`');
  assert.deepEqual(f.parts, [{ s: '--max-tokens', nb: true }, { s: ' 5' }]);
});

test('only the hyphenated word is a unit, never the spaces around it; a version number never splits at its dot', () => {
  const [r] = inline('`/plugin enable browser-use`');
  assert.deepEqual(r.parts, [{ s: '/plugin enable ' }, { s: 'browser-use', unit: true }]);
  const [v] = inline('`amazon/ergo-1.0`');
  assert.deepEqual(v.parts, [{ s: 'amazon/' }, { s: 'ergo-1.0', unit: true }]);
});
