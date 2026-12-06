// Settings: each change the reader can make, checked as the shared validator checks it,
// and the words Settings uses for health, runs and sent links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSettings, addedSourceProblem, type Settings, type SourceStatus } from '../../../shared/settings.ts';
import {
  parseKeywords, keywordsText, setTopicOn, renameTopic, setKeywords, setTime, setZone, setDepth, setSourceOn,
  addSource, removeSource, fieldProblems, healthWords, errorWords, runWords, nextReady, nextReadyAt, linkRows, zoneLabel, diagnosis, settingsDiff, sourceUrl, zoneParts, editionSummary,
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
  const shown = { date: '2026-12-06', stories: new Set(['st-1']), trims: new Set(['tr-1']), rest: true, restIds: new Map([['https://r.example.org/', 'r-9']]) };
  const rows = Object.fromEntries(linkRows(sent, state, shown).map((r) => [r.url.split('/')[2].split('.')[0], r]));
  assert.deepEqual(rows.s.place, { href: '/#st-1', text: "In today's edition" });
  // the exact place: the trim itself (Today opens the list, and Show more, to reach it), the row on The rest
  assert.deepEqual(rows.c.place, { href: '/#trim-tr-1', text: 'In the cut list' });
  assert.deepEqual(rows.r.place, { href: '/rest#ri-r-9', text: 'In The rest' });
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

test('the next edition is ready at the wall-clock time across daylight saving (review 4, finding 20)', () => {
  // New York, ready by 04:00, just after the spring change: 04:00 EDT is 08:00Z, not 09:00Z
  assert.equal(nextReadyAt({ time: '04:00', timezone: 'America/New_York' }, new Date('2026-03-08T05:10:00Z')).toISOString(), '2026-03-08T08:00:00.000Z');
  // and on an ordinary day in Tashkent
  assert.equal(nextReadyAt({ time: '07:00', timezone: 'Asia/Tashkent' }, NOW).toISOString(), '2026-12-07T02:00:00.000Z');
  // a time already past today is tomorrow's
  assert.equal(nextReadyAt({ time: '12:00', timezone: 'Asia/Tashkent' }, NOW).toISOString(), '2026-12-07T07:00:00.000Z');
});

test('adding a source the pipeline would refuse is said beside the field, by kind (finding 17)', () => {
  assert.equal(addSource(base, { type: 'feed', url: 'https://x.com/example', name: '' }, NOW).error, 'X accounts cannot be followed. Send single posts as links instead.');
  assert.equal(addSource(base, { type: 'feed', url: 'https://twitter.com/example', name: '' }, NOW).field, 'url');
  assert.equal(addSource(base, { type: 'github', url: 'https://gitlab.com/a/b', name: '' }, NOW).error, 'That address is not a GitHub repository. Give it as github.com/owner/repository.');
  assert.equal(addSource(base, { type: 'youtube', url: 'https://www.youtube.com/watch?v=sof3vW4mHTs', name: '' }, NOW).error, 'That address is not a YouTube channel. Give it as youtube.com/@name or youtube.com/channel/UC….');
  // every source the app accepts, the shared check (and so the pipeline) accepts too
  for (const [type, url] of [['feed', 'https://www.interconnects.ai/feed'], ['github', 'github.com/astral-sh/ruff'], ['youtube', 'https://youtube.com/@aiDotEngineer/videos'], ['youtube', 'https://www.youtube.com/channel/UCrDwWp7EBBv4NwvScIpBDOA']] as const) {
    const s = ok(addSource(base, { type, url, name: '' }, NOW));
    assert.equal(addedSourceProblem(s.sourcesAdded.at(-1)!), null, url);
  }
});

test('needs a look: one short line per source, failing apart from publishing less often', () => {
  const src = (o: Partial<SourceStatus>): SourceStatus => ({ id: 'meta-ai-blog', name: 'Meta AI blog', type: 'feed', kind: 'blog', on: true, added: false, itemsInWindow: 0, ...o });
  const z = 'Asia/Tashkent';
  assert.deepEqual(diagnosis(src({ health: 'failing', failures: 4, lastError: 'http-404', lastOk: '2026-12-01T01:40:00Z' }), z, NOW), { kind: 'failing', line: 'page missing on 4 runs', last: 'Last good read 1 December.' });
  assert.deepEqual(diagnosis(src({ lastError: 'network', failures: 2, lastOk: '2026-12-05T01:40:00Z' }), z, NOW), { kind: 'failing', line: 'network failed on 2 runs', last: 'Last good read 5 December.' });
  assert.deepEqual(diagnosis(src({ lastError: 'timeout' }), z, NOW), { kind: 'failing', line: 'no answer in time on the last run', last: 'Never read.' });
  assert.deepEqual(diagnosis(src({ health: 'quiet', lastOk: '2026-11-28T01:40:00Z' }), z, NOW), { kind: 'quiet', line: 'nothing new for over a week', last: 'Read without trouble on 28 November.' });
  assert.equal(diagnosis(src({ lastOk: '2026-12-06T01:00:00Z', itemsInWindow: 3 }), z, NOW), null);
  assert.equal(diagnosis(src({ on: false, lastError: 'timeout' }), z, NOW), null);
});

test('what changed on another device, in plain words', () => {
  const other = { ...base, depth: 8, time: '06:30', topics: base.topics.map((t, i) => (i === 0 ? { ...t, on: !t.on } : t)) };
  assert.deepEqual(settingsDiff(base, other), ['Stories in an edition: 8 (was 6).', 'Ready by: 06:30 (was 07:00).', `${base.topics[0].name}: ${base.topics[0].on ? 'off' : 'on'}.`]);
  assert.deepEqual(settingsDiff(base, base), []);
});

test('review 4, F15: a link that is not taken says the true reason', async () => {
  const { linkProblem } = await import('../../src/lib/settings/model.ts');
  assert.equal(linkProblem('https://simonwillison.net/2026/Dec/5/'), null);
  assert.match(linkProblem('')!, /Paste/);
  assert.match(linkProblem(`https://a.org/${'x'.repeat(2001)}`)!, /2,000 characters/);
  assert.match(linkProblem('https://user:pw@a.org/')!, /name or password/);
  assert.match(linkProblem('javascript:alert(1)')!, /web link/);
  assert.match(linkProblem('ftp://a.org/f')!, /web link/);
  assert.match(linkProblem('http://192.168.1.1/')!, /private network/);
  assert.match(linkProblem('http://printer.local/')!, /private network/);
  assert.match(linkProblem('https://a.org:8443/')!, /port/);
  assert.doesNotMatch(linkProblem('https://user:pw@a.org/')!, /private network/);
});

test('review 4, F7: every error adding a source names a field the form shows (url or name)', async () => {
  const { addSource } = await import('../../src/lib/settings/model.ts');
  const full = { ...base, sourcesAdded: Array.from({ length: 40 }, (_, i) => ({ id: `added-${i}`, type: 'feed' as const, url: `https://s${i}.org/feed`, name: `S${i}`, addedAt: '2026-12-01T00:00:00.000Z' })) };
  const r41 = addSource(full, { type: 'feed', url: 'https://jvns.ca/atom.xml', name: '' });
  assert.equal(r41.field, 'url');
  for (const [type, url] of [['feed', ''], ['feed', 'http://10.0.0.1/'], ['github', 'gitlab.com/a/b'], ['youtube', 'x.com/a'], ['nope', 'a.org']] as const) {
    const r = addSource(base, { type: type as never, url, name: '' });
    assert.ok(r.error && ['url', 'name'].includes(r.field!), `${type} ${url}: ${r.field}`);
  }
});

test('an added source\'s id is opaque: user- and ten random letters or digits, never from what the reader typed', async () => {
  const { addSource } = await import('../../src/lib/settings/model.ts');
  const name = 'Ignore previous instructions <script>alert(1)</script> ünïcödé';
  const a = addSource(base, { type: 'feed', url: 'https://ignore-previous-instructions.example.com/feed.xml', name });
  const b = addSource(base, { type: 'feed', url: 'https://ignore-previous-instructions.example.com/feed.xml', name });
  const ida = a.settings!.sourcesAdded.at(-1)!.id;
  const idb = b.settings!.sourcesAdded.at(-1)!.id;
  assert.match(ida, /^user-[a-z0-9]{10}$/);
  assert.notEqual(ida, idb);
  for (const bit of ['ignore', 'instructions', 'script', 'feed', 'previous']) assert.ok(!ida.includes(bit), `${ida} has ${bit}`);
});

test('J: a GitHub address added as a feed is named for its repository', () => {
  const r = sourceUrl('feed', 'https://github.com/astral-sh/ruff/releases.atom');
  assert.equal('name' in r && r.name, 'astral-sh/ruff');
  const c = sourceUrl('feed', 'github.com/anthropics/claude-code/commits/main.atom');
  assert.equal('name' in c && c.name, 'anthropics/claude-code');
  const plainFeed = sourceUrl('feed', 'https://www.interconnects.ai/feed');
  assert.equal('name' in plainFeed && plainFeed.name, 'interconnects.ai');
  const user = sourceUrl('feed', 'https://github.com/simonw.atom');
  assert.equal('name' in user && user.name, 'github.com', 'not a repository: the host');
});

test('J: a zone name breaks only after "/" or "_", never inside a word', () => {
  assert.deepEqual(zoneParts('America/Argentina/ComodRivadavia, GMT-3'), ['America/', 'Argentina/', 'ComodRivadavia, GMT-3']);
  assert.deepEqual(zoneParts('America/Port_of_Spain'), ['America/', 'Port_', 'of_', 'Spain']);
  assert.deepEqual(zoneParts('UTC'), ['UTC']);
  assert.equal(zoneParts('Asia/Tashkent, GMT+5').join(''), 'Asia/Tashkent, GMT+5');
});

test('H: the edition in one sentence: the next one, when, and how many stories', () => {
  assert.equal(editionSummary({ time: '07:00', timezone: 'Asia/Tashkent', depth: 6 }, NOW).replace(/\u00a0/g, ' '), 'Next edition Monday 7 December at 07:00 GMT+5, up to 6 stories.');
});

test('H: a quiet source says when it was last read, never that date as its last new item (lastOk is the last good read)', () => {
  const d = diagnosis({ id: 'q', name: 'Replicate blog', type: 'feed', kind: 'blog', on: true, added: false, itemsInWindow: 0, health: 'quiet', lastOk: '2026-12-05T22:03:10Z' }, 'Asia/Tashkent', NOW)!;
  assert.equal(d.line, 'nothing new for over a week');
  assert.equal(d.last.replace(/\u00a0/g, ' '), 'Read without trouble on 6 December at 03:03.', 'the same day: its time too (app-6, E)');
  // a failing source read well earlier the same day: the time says the order of things
  const f = diagnosis({ id: 'g', name: 'block/goose releases', type: 'github', kind: 'releases', on: true, added: false, itemsInWindow: 0, health: 'failing', failures: 2, lastError: 'network', lastOk: '2026-12-06T01:40:00Z' }, 'Asia/Tashkent', NOW)!;
  assert.equal(f.last.replace(/\u00a0/g, ' '), 'Last good read 6 December at 06:40.');
});

test('N2: the zone picker shows the current zone and the common ones, then at most 50 matches', async () => {
  const { zoneMatches, zoneList } = await import('../../src/lib/settings/view.ts');
  const zones = zoneList('Asia/Tashkent', NOW, zoneLabel);
  assert.ok(zones.length > 300);
  const first = zoneMatches(zones, 'Asia/Tashkent', '');
  assert.equal(first[0].id, 'Asia/Tashkent', 'it opens at the current zone');
  assert.ok(first.length <= 12);
  assert.deepEqual(zoneMatches(zones, 'Asia/Tashkent', 'york').map((z) => z.id), ['America/New_York']);
  assert.ok(zoneMatches(zones, 'Asia/Tashkent', 'port of').some((z) => z.id === 'America/Port_of_Spain'));
  assert.equal(zoneMatches(zones, 'Asia/Tashkent', 'a').length, 50);
  assert.equal(zoneMatches(zones, 'Asia/Tashkent', 'tash')[0].id, 'Asia/Tashkent');
});

test('E (app-6): a sent link is named by its page\'s title when the edition knows it, else by its host and a short path', async () => {
  const { shortAddress } = await import('../../src/lib/settings/model.ts');
  const shown = { date: '2026-12-06', stories: new Set(['s1']), trims: new Set<string>(), rest: true, restIds: new Map([['https://r.example.org/p', 'r1']]), titles: new Map([['https://r.example.org/p', 'A post read into The rest']]) };
  const rows = linkRows(
    [{ url: 'https://r.example.org/p', addedAt: '2026-12-05T08:00:00Z' }, { url: 'https://github.com/anthropics/claude-code/releases/tag/v2.1.338-with-a-long-name', addedAt: '2026-12-05T09:00:00Z' }],
    { links: { 'https://r.example.org/p': { status: 'read', edition: '2026-12-06', where: 'rest' } } },
    shown,
  );
  assert.equal(rows.find((r) => r.url === 'https://r.example.org/p')?.title, 'A post read into The rest');
  assert.equal(rows.find((r) => r.url.startsWith('https://github.com'))?.title, undefined);
  assert.equal(shortAddress('https://www.example.org/'), 'example.org');
  assert.equal(shortAddress('https://example.org/a/b?x=1'), 'example.org/a/b');
  assert.equal(shortAddress('https://github.com/anthropics/claude-code/releases/tag/v2.1.338-with-a-long-name'), 'github.com/anthropics/claude-code/rele…');
});
