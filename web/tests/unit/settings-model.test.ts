// Settings: each change the reader can make, checked as the shared validator checks it,
// and the words Settings uses for health, runs and sent links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSettings, type Settings, type SourceStatus } from '../../../shared/settings.ts';
import {
  parseKeywords, keywordsText, setTopicOn, renameTopic, setKeywords, setTime, setZone, setDepth, setSourceOn,
  addSource, removeSource, fieldProblems, healthWords, errorWords, runWords, nextReady, linkRows, zoneLabel,
} from '../../src/lib/settings/model.ts';

const base: Settings = JSON.parse(readFileSync(new URL('../fixtures/settings.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-06T08:00:00Z');
const ok = (r: { settings?: Settings; error?: string }) => {
  assert.ok(r.settings, `expected a change, got: ${r.error}`);
  assert.deepEqual(validateSettings(r.settings), []);
  return r.settings!;
};

test('the fixture settings are valid', () => assert.deepEqual(validateSettings(base), []));

test('keywords: comma separated, trimmed, lower-case, no repeats or blanks', () => {
  assert.deepEqual(parseKeywords('Claude Code, codex,  MCP,,codex, '), ['claude code', 'codex', 'mcp']);
  assert.equal(keywordsText(['claude code', 'mcp']), 'claude code, mcp');
  assert.deepEqual(parseKeywords(''), []);
});

test('topics: one to five on, never more, never none', () => {
  const s = ok(setTopicOn(base, 4, true));
  assert.equal(s.topics.filter((t) => t.on).length, 5);
  const more = setTopicOn({ ...s, topics: [...s.topics, { name: 'Hardware', keywords: [], on: false }] }, 5, true);
  assert.match(more.error ?? '', /five/);
  let one = base;
  for (const i of [1, 2, 3]) one = ok(setTopicOn(one, i, false));
  assert.equal(one.topics.filter((t) => t.on).length, 1);
  assert.match(setTopicOn(one, 0, false).error ?? '', /at least one/i);
});

test('topics: a rename needs a name of at most 28 characters, not used by another topic', () => {
  assert.equal(ok(renameTopic(base, 0, '  Coding agents ')).topics[0].name, 'Coding agents');
  assert.match(renameTopic(base, 0, '').error ?? '', /name/);
  assert.match(renameTopic(base, 0, 'x'.repeat(29)).error ?? '', /28/);
  assert.match(renameTopic(base, 0, 'models').error ?? '', /already/);
  assert.equal(ok(renameTopic(base, 1, 'Models')).topics[1].name, 'Models', 'its own name again is fine');
});

test('topics: words, at most 40 of at most 40 characters each', () => {
  assert.deepEqual(ok(setKeywords(base, 0, 'Agents, CLI')).topics[0].keywords, ['agents', 'cli']);
  assert.match(setKeywords(base, 0, Array.from({ length: 41 }, (_, i) => `w${i}`).join(',')).error ?? '', /40/);
  assert.match(setKeywords(base, 0, 'x'.repeat(41)).error ?? '', /40/);
});

test('time, zone and depth: checked, with the reason beside the field', () => {
  assert.equal(ok(setTime(base, '06:30')).time, '06:30');
  assert.match(setTime(base, '25:00').error ?? '', /time/i);
  assert.match(setTime(base, '').error ?? '', /time/i);
  assert.equal(ok(setZone(base, 'Europe/Berlin')).timezone, 'Europe/Berlin');
  assert.match(setZone(base, 'Mars/Olympus').error ?? '', /zone/i);
  assert.equal(ok(setDepth(base, 9)).depth, 9);
  assert.match(setDepth(base, 10).error ?? '', /3 to 9/);
  assert.match(setDepth(base, 2.5).error ?? '', /3 to 9/);
});

test('sources: on and off by id, said once', () => {
  const off = ok(setSourceOn(base, 'openai-news', false));
  assert.ok(off.sourcesOff.includes('openai-news'));
  assert.equal(ok(setSourceOn(off, 'openai-news', false)).sourcesOff.filter((x) => x === 'openai-news').length, 1);
  assert.ok(!ok(setSourceOn(off, 'openai-news', true)).sourcesOff.includes('openai-news'));
});

test('add a feed, a GitHub repository or a YouTube channel by URL; each address is checked for its type', () => {
  const feed = addSource(base, { type: 'feed', url: ' https://www.interconnects.ai/feed ', name: '' }, NOW);
  const s1 = ok(feed);
  const added = s1.sourcesAdded.at(-1)!;
  assert.equal(added.url, 'https://www.interconnects.ai/feed');
  assert.equal(added.name, 'interconnects.ai');
  assert.match(added.id, /^user-[a-z0-9-]+$/);
  assert.equal(added.addedAt, NOW.toISOString());

  const gh = ok(addSource(base, { type: 'github', url: 'github.com/astral-sh/ruff/', name: '' }, NOW)).sourcesAdded.at(-1)!;
  assert.equal(gh.url, 'https://github.com/astral-sh/ruff');
  assert.equal(gh.name, 'astral-sh/ruff');
  assert.match(addSource(base, { type: 'github', url: 'https://github.com/astral-sh', name: '' }, NOW).error ?? '', /owner\/repository/);
  assert.match(addSource(base, { type: 'github', url: 'https://gitlab.com/a/b', name: '' }, NOW).error ?? '', /github\.com/);

  const yt = ok(addSource(base, { type: 'youtube', url: 'https://www.youtube.com/channel/UCrDwWp7EBBv4NwvScIpBDOA', name: 'Anthropic' }, NOW)).sourcesAdded.at(-1)!;
  assert.equal(yt.url, 'https://www.youtube.com/channel/UCrDwWp7EBBv4NwvScIpBDOA');
  assert.equal(yt.name, 'Anthropic');
  const handle = ok(addSource(base, { type: 'youtube', url: 'https://youtube.com/@aiDotEngineer/videos', name: '' }, NOW)).sourcesAdded.at(-1)!;
  assert.equal(handle.url, 'https://www.youtube.com/@aiDotEngineer');
  assert.equal(handle.name, '@aiDotEngineer');
  assert.match(addSource(base, { type: 'youtube', url: 'https://www.youtube.com/watch?v=sof3vW4mHTs', name: '' }, NOW).error ?? '', /channel/);
});

test('add: private, local, credentialed and odd addresses are refused, and so is the same one twice', () => {
  for (const url of ['http://localhost/feed', 'http://10.0.0.1/rss', 'https://user:pw@example.org/feed', 'https://intranet.local/rss', 'ftp://example.org/feed', 'javascript:alert(1)', 'https://example.org:8443/feed', '']) {
    const r = addSource(base, { type: 'feed', url, name: '' }, NOW);
    assert.ok(r.error, url);
    assert.equal(r.field, 'url');
  }
  assert.match(addSource(base, { type: 'feed', url: 'https://buttondown.com/swyx/rss', name: '' }, NOW).error ?? '', /already/);
  assert.match(addSource(base, { type: 'feed', url: 'https://example.org/feed', name: 'n'.repeat(81) }, NOW).error ?? '', /80/);
  const full = { ...base, sourcesAdded: Array.from({ length: 40 }, (_, i) => ({ id: `user-s${i}`, name: `S${i}`, type: 'feed' as const, url: `https://s${i}.example.org/feed`, addedAt: NOW.toISOString() })) };
  assert.match(addSource(full, { type: 'feed', url: 'https://more.example.org/feed', name: '' }, NOW).error ?? '', /40/);
});

test('add: ids stay unique when names repeat; remove takes an added source out', () => {
  let s = base;
  s = ok(addSource(s, { type: 'feed', url: 'https://a.example.org/feed', name: 'Same' }, NOW));
  s = ok(addSource(s, { type: 'feed', url: 'https://b.example.org/feed', name: 'Same' }, NOW));
  const ids = s.sourcesAdded.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  const gone = ok(removeSource(s, ids[0]));
  assert.ok(!gone.sourcesAdded.some((a) => a.id === ids[0]));
  assert.ok(removeSource(s, 'openai-news').error, 'only added sources can be removed');
});

test('the validator\'s problems, put beside the field they belong to, in plain words', () => {
  const p = fieldProblems(['time: must be HH:MM', 'topics[2].name: duplicate', 'topics: one to five must be switched on', 'sourcesAdded[0].url: must be a public http(s) url', 'schemaVersion: must be 1']);
  assert.equal(p.time, 'Give a time as hours and minutes, like 07:00.');
  assert.match(p['topic-2'], /already/);
  assert.match(p.topics, /one to five/i);
  assert.match(p['added-0'], /public/);
  assert.match(p.form, /schemaVersion/);
});

const src = (o: Partial<SourceStatus>): SourceStatus => ({ id: 's', name: 'S', type: 'feed', kind: 'blog', on: true, added: false, itemsInWindow: 0, ...o });

test('health in words: read, failed, flagged, off, not read yet', () => {
  const z = 'Asia/Tashkent';
  assert.equal(healthWords(src({ lastOk: '2026-12-06T01:03:00Z', itemsInWindow: 12 }), z, NOW).text, 'Read at 06:03, 12 items in the window.');
  assert.equal(healthWords(src({ lastOk: '2026-12-06T01:03:00Z', itemsInWindow: 1 }), z, NOW).text, 'Read at 06:03, 1 item in the window.');
  const failed = healthWords(src({ lastOk: '2026-12-01T01:40:00Z', lastError: 'http-404' }), z, NOW);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.text, 'Failed on the last run: the page was not found (404). Last read 1 December.');
  const never = healthWords(src({ lastError: 'timeout' }), z, NOW);
  assert.equal(never.text, 'Failed on the last run: it did not answer in time. Never read yet.');
  const flagged = healthWords(src({ lastOk: '2026-12-01T01:40:00Z', lastError: 'failed-3-runs' }), z, NOW);
  assert.equal(flagged.state, 'flagged');
  assert.match(flagged.text, /^Flagged: it failed three runs in a row\./);
  assert.equal(healthWords(src({ lastOk: '2026-11-20T01:40:00Z', lastError: 'quiet-7-days' }), z, NOW).text, 'Flagged: nothing new for seven days, though it used to publish every week. Last read 20 November.');
  assert.equal(healthWords(src({ on: false, lastOk: '2026-12-06T01:03:00Z' }), z, NOW).text, 'Off. The next edition leaves it out.');
  assert.equal(healthWords(src({}), z, NOW).text, 'Not read yet. The next run reads it.');
});

test('the pipeline\'s health field: failing and quiet sources in plain words', () => {
  const z = 'Asia/Tashkent';
  const failing = healthWords(src({ lastOk: '2026-12-01T01:40:00Z', lastError: 'http-404', health: 'failing', failures: 4 }), z, NOW);
  assert.equal(failing.state, 'flagged');
  assert.equal(failing.text, 'Failed the last 4 runs: the page was not found (404). Last read 1 December.');
  const quiet = healthWords(src({ lastOk: '2026-12-06T04:35:00Z', itemsInWindow: 0, health: 'quiet' }), z, NOW);
  assert.equal(quiet.state, 'flagged');
  assert.equal(quiet.text, 'Nothing new for a week, though it used to publish every week. Read at 09:35.');
  // failing twice, not yet flagged: the count is said
  const twice = healthWords(src({ lastOk: '2026-12-06T04:34:00Z', lastError: 'network', failures: 2 }), z, NOW);
  assert.equal(twice.state, 'failed');
  assert.equal(twice.text, 'Failed the last 2 runs: the network failed on the way. Last read 6 December.');
});

test('the run\'s warnings, attempts and giving up, in plain words', () => {
  const z = 'Asia/Tashkent';
  assert.equal(
    runWords({ startedAt: '2026-12-05T21:40:00Z', finishedAt: '2026-12-05T22:04:00Z', ok: true, date: '2026-12-06', number: 2, warnings: ['settings-invalid'] }, z),
    'The last run finished at 03:04 GMT+5 on 6 December and made No. 2. Your last change could not be used; the defaults ran.',
  );
  assert.equal(
    runWords({ startedAt: '2026-12-06T06:40:00Z', finishedAt: '2026-12-06T06:52:00Z', ok: false, date: '2026-12-06', error: 'writer-timeout', attempts: 3, gaveUp: true }, z),
    "The last run failed at 11:52 GMT+5 on 6 December: the writer took too long. Today's edition failed three times. It will try again tomorrow.",
  );
  assert.equal(
    runWords({ startedAt: '2026-12-06T06:40:00Z', finishedAt: '2026-12-06T06:52:00Z', ok: false, date: '2026-12-06', error: 'writer-timeout', attempts: 2 }, z),
    'The last run failed at 11:52 GMT+5 on 6 December: the writer took too long. That was try 2 of 3; the next check tries again.',
  );
  assert.match(runWords({ startedAt: '2026-12-05T21:40:00Z', finishedAt: '2026-12-05T22:04:00Z', ok: true, date: '2026-12-06', warnings: ['new-code'] }, z), /A warning Stet has no words for yet \("new-code"\)\.$/);
});

test('error codes in words; an unknown code is quoted, not hidden', () => {
  assert.equal(errorWords('http-404'), 'the page was not found (404)');
  assert.equal(errorWords('http-503'), 'the site had an error (503)');
  assert.equal(errorWords('http-429'), 'the site asked Stet to slow down (429)');
  assert.equal(errorWords('not-a-feed'), 'the address is not a feed');
  assert.equal(errorWords('mystery-thing'), 'an error Stet has no words for yet ("mystery-thing")');
  assert.equal(errorWords('<b>x</b>'), 'an error Stet has no words for yet ("<b>x</b>")');
});

test('the last run and the next edition, in words, in the reader\'s zone', () => {
  const z = 'Asia/Tashkent';
  assert.equal(runWords({ startedAt: '2026-12-05T21:40:00Z', finishedAt: '2026-12-05T22:04:00Z', ok: true, date: '2026-12-06', number: 2 }, z), 'The last run finished at 03:04 GMT+5 on 6 December and made No. 2.');
  assert.equal(runWords({ startedAt: '2026-12-06T06:40:00Z', finishedAt: '2026-12-06T06:52:00Z', ok: false, date: '2026-12-06', error: 'writer-timeout' }, z), 'The last run failed at 11:52 GMT+5 on 6 December: the writer took too long. It is tried again at the next check, at most twice.');
  assert.equal(runWords({ startedAt: '2026-12-06T06:40:00Z', ok: true, date: '2026-12-06' }, z), 'A run started at 11:40 GMT+5 on 6 December and has not finished.');
  // the next edition: the next time the clock in the reader's zone reads the edition time
  assert.equal(nextReady({ ...base, time: '07:00', timezone: z }, NOW), 'Monday 7 December, 07:00 GMT+5');
  assert.equal(nextReady({ ...base, time: '23:30', timezone: z }, NOW), 'Sunday 6 December, 23:30 GMT+5');
  assert.equal(nextReady({ ...base, time: '13:00', timezone: 'Europe/London' }, NOW), 'Sunday 6 December, 13:00 GMT');
});

test('links the reader sent: newest first, one row per address, with their state in words', () => {
  const rows = linkRows(
    [
      { url: 'https://a.example.org/1', addedAt: '2026-12-05T08:00:00Z' },
      { url: 'https://b.example.org/2', addedAt: '2026-12-05T09:00:00Z', note: 'for later' },
      { url: 'https://c.example.org/3', addedAt: '2026-12-05T10:00:00Z' },
      { url: 'https://a.example.org/1', addedAt: '2026-12-05T11:00:00Z' },
    ],
    { links: { 'https://a.example.org/1': { status: 'read', edition: '2026-12-06' }, 'https://b.example.org/2': { status: 'failed', error: 'http-403' } } },
  );
  assert.deepEqual(rows.map((r) => [r.url, r.status, r.words]), [
    ['https://a.example.org/1', 'read', 'Read for the edition of 6 December.'],
    ['https://c.example.org/3', 'waiting', 'Waiting for the next edition.'],
    ['https://b.example.org/2', 'failed', 'Could not be read: the site refused (403).'],
  ]);
  assert.equal(rows[2].note, 'for later');
  // no state from the pipeline yet: every link waits
  assert.ok(linkRows([{ url: 'https://a.example.org/1', addedAt: '2026-12-05T08:00:00Z' }], null).every((r) => r.status === 'waiting'));
});

test('a read link says where it ended, and links there while that edition is the one shown', () => {
  const sent = ['s', 'c', 'r', 'old', 'gone'].map((k, i) => ({ url: `https://${k}.example.org/`, addedAt: `2026-12-05T0${i}:00:00Z` }));
  const state = {
    links: {
      'https://s.example.org/': { status: 'read' as const, edition: '2026-12-06', where: 'story' as const, storyId: 'st-1' },
      'https://c.example.org/': { status: 'read' as const, edition: '2026-12-06', where: 'cut' as const, trimId: 'tr-1' },
      'https://r.example.org/': { status: 'read' as const, edition: '2026-12-06', where: 'rest' as const },
      'https://old.example.org/': { status: 'read' as const, edition: '2026-12-05', where: 'story' as const, storyId: 'st-0' },
      'https://gone.example.org/': { status: 'read' as const, edition: '2026-12-06', where: 'story' as const, storyId: 'not-there' },
    },
  };
  const shown = { date: '2026-12-06', stories: new Set(['st-1']), trims: new Set(['tr-1']), rest: true };
  const rows = Object.fromEntries(linkRows(sent, state, shown).map((r) => [r.url.split('/')[2].split('.')[0], r]));
  assert.deepEqual(rows.s.place, { href: '/#st-1', text: "In today's edition" });
  assert.deepEqual(rows.c.place, { href: '/#cut', text: 'In the cut list' });
  assert.deepEqual(rows.r.place, { href: '/rest', text: 'In The rest' });
  // an older edition, or a story the shown edition does not have: said, not linked
  assert.equal(rows.old.place, undefined);
  assert.equal(rows.old.words, 'Read for the edition of 5\u00a0December, as a story.');
  assert.equal(rows.gone.place, undefined);
  assert.equal(rows.s.words, 'Read for the edition of 6\u00a0December.');
  // nothing shown on Today: no links
  assert.ok(linkRows(sent, state, null).every((r) => !r.place));
});

test('zone labels for the time zone list: name and offset', () => {
  assert.equal(zoneLabel('Asia/Tashkent', NOW), 'Asia/Tashkent, GMT+5');
  assert.equal(zoneLabel('UTC', NOW), 'UTC');
});
