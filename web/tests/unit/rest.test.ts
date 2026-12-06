// The rest: what each row says at a glance (what it is, who, when) and how sections read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { restSections, sectionName, rowMeta, when, emptyLine, moreLine, restSummary, restItem, orderWords, REST_ORDER } from '../../src/lib/rest/rest.ts';
import { validateEdition, type Edition, type RestItem } from '../../../shared/edition.ts';

const fixture: Edition = JSON.parse(readFileSync(new URL('../fixtures/edition.json', import.meta.url), 'utf8'));
const ZONE = 'Asia/Tashkent';

test('the fixture has a deeper layer that passes the validator, with every case the screens must hold', () => {
  assert.deepEqual(validateEdition(fixture), []);
  const rest = fixture.rest!;
  assert.deepEqual(rest.map((s) => s.kind), REST_ORDER);
  assert.ok(rest.some((s) => s.more > 0), 'a section with more than it lists');
  assert.ok(rest.flatMap((s) => s.items).some((i) => i.storyId), 'an item in the edition');
  assert.ok(rest.find((s) => s.kind === 'threads')!.items.length === 40, 'threads at the limit of 40');
  assert.ok(rest.flatMap((s) => s.items).some((i) => i.title.length > 120), 'a long title');
  assert.ok(rest.flatMap((s) => s.items).some((i) => /^https:\/\/\S{60,}/.test(i.title)), 'a title that is one long address');
  assert.ok(rest.find((s) => s.kind === 'videos')!.items.every((i) => /^Not transcribed/.test(i.note ?? '')));
});

test('sections come in a fixed order, a missing kind is an empty section, and an edition without rest has none', () => {
  const only = restSections({ rest: [{ kind: 'repos', items: [], more: 0 }, { kind: 'threads', items: [], more: 2 }] })!;
  assert.deepEqual(only.map((s) => [s.kind, s.total]), [['threads', 2], ['videos', 0], ['changelogs', 0], ['repos', 0]]);
  assert.equal(restSections({}), null);
  assert.equal(restSections({ rest: undefined }), null);
});

test('section names are plain words', () => {
  assert.deepEqual(REST_ORDER.map(sectionName), ['Threads', 'Videos', 'Changelogs', 'Repositories']);
});

test('when: a time on the edition\'s day, a day and time before it, in the edition\'s zone', () => {
  assert.equal(when('2026-12-05T21:48:00Z', ZONE, '2026-12-06'), '02:48');
  assert.equal(when('2026-12-05T10:00:00Z', ZONE, '2026-12-06'), '5 December, 15:00');
  assert.equal(when('2026-12-05T10:00:00Z', 'UTC', '2026-12-05'), '10:00');
  assert.equal(when(undefined, ZONE, '2026-12-06'), '');
  assert.equal(when('not a date', ZONE, '2026-12-06'), '');
});

const post: RestItem = { id: 'x-1', title: 'Hello', source: 'Simon Willison', kind: 'post', url: 'https://x.com/simonw/status/1', by: '@simonw', published: '2026-12-05T20:31:00Z' };

test('a post says what it is, who wrote it and when', () => {
  assert.deepEqual(rowMeta(post, 'threads', 'UTC', '2026-12-05'), { what: 'Post', who: 'Simon Willison @simonw', when: '20:31', count: '', note: '' });
  assert.equal(rowMeta({ ...post, kind: 'thread' }, 'threads', 'UTC', '2026-12-05').what, 'Thread');
  // a name that is the handle is said once
  assert.equal(rowMeta({ ...post, source: 'simonw' }, 'threads', 'UTC', '2026-12-05').who, '@simonw');
  assert.equal(rowMeta({ ...post, source: '@simonw' }, 'threads', 'UTC', '2026-12-05').who, '@simonw');
});

test('a video keeps its note in plain sight; a changelog and a repository say their count in words', () => {
  const vid = rowMeta({ ...post, kind: 'video', by: undefined, source: 'Anthropic', note: 'Not transcribed' }, 'videos', 'UTC', '2026-12-05');
  assert.equal(vid.note, 'Not transcribed');
  assert.equal(vid.what, '');
  assert.equal(rowMeta({ ...post, kind: 'release', count: 3 }, 'changelogs', 'UTC', '2026-12-05').count, '3 releases');
  assert.equal(rowMeta({ ...post, kind: 'release', count: 1 }, 'changelogs', 'UTC', '2026-12-05').count, '1 release');
  assert.equal(rowMeta({ ...post, kind: 'repo', count: 4 }, 'repos', 'UTC', '2026-12-05').count, 'Linked by 4 items');
  assert.equal(rowMeta({ ...post, kind: 'repo', by: undefined, source: 'GitHub', count: 1 }, 'repos', 'UTC', '2026-12-05').who, 'GitHub');
});

test('empty and more lines say what is true in plain words', () => {
  assert.equal(emptyLine('videos', 48), 'No new videos from the channels Stet follows in the 48 hours before this edition.');
  assert.equal(emptyLine('threads', 24), 'No posts from X in the 24 hours before this edition.');
  assert.equal(moreLine({ more: 46 }), '46 more were seen. The rest lists the first 40 of each kind.');
  assert.equal(moreLine({ more: 0 }), '');
});

test('the summary counts every section, said once', () => {
  const s = restSections(fixture)!;
  assert.equal(restSummary(s), `${s[0].total} threads, ${s[1].total} videos, ${s[2].total} changelogs and ${s[3].total} repositories`);
  assert.equal(restSummary(restSections({ rest: [] })!), 'nothing of any kind');
});

test('a row of the rest as a saved item, whole, with where it came from', () => {
  const it = restItem(post, 'threads', { number: 3, date: '2026-12-05', timezone: ZONE });
  assert.equal(it.kind, 'rest');
  assert.equal(it.id, 'x-1');
  assert.deepEqual(it.rest, { ...post, section: 'threads' });
  assert.equal(it.title, 'Hello');
  assert.equal(it.url, post.url);
  assert.deepEqual(it.edition, { number: 3, date: '2026-12-05', timezone: ZONE });
});

test('a changelog row: what the count covers, and its product named once', () => {
  const rel = { ...post, kind: 'release' as const, by: undefined, title: 'Claude Code 2.1.338', source: 'anthropics/claude-code releases', count: 3, versions: '2.1.336 to 2.1.338' };
  assert.equal(rowMeta(rel, 'changelogs', 'UTC', '2026-12-05').count, '3\u00a0releases, 2.1.336 to 2.1.338');
  assert.equal(rowMeta({ ...rel, versions: undefined }, 'changelogs', 'UTC', '2026-12-05').count, '3\u00a0releases');
  // a title that already names the source does not say it twice
  const log = { ...rel, kind: 'changelog' as const, title: 'Gemini API changelog, 5 December', source: 'Gemini API changelog', count: 1, versions: undefined };
  assert.equal(rowMeta(log, 'changelogs', 'UTC', '2026-12-05').who, '');
  assert.equal(rowMeta(rel, 'changelogs', 'UTC', '2026-12-05').who, 'anthropics/claude-code releases');
});

test('the deck says how each section is ordered, as it is', () => {
  const at = (h: number) => `2026-12-05T${String(h).padStart(2, '0')}:00:00Z`;
  const newest = [{ kind: 'threads' as const, name: 'Threads', more: 0, total: 2, items: [{ ...post, published: at(20) }, { ...post, published: at(10) }] }];
  assert.equal(orderWords(newest), 'newest first');
  const ranked = [{ ...newest[0], items: [{ ...post, published: at(10) }, { ...post, published: at(20) }] }];
  assert.equal(orderWords(ranked), 'in the order the run ranked them');
  // the pipeline puts rows already in today's edition last; when that is so, it is said
  const lastIn = [{ ...newest[0], items: [{ ...post, published: at(10) }, { ...post, published: at(20) }, { ...post, published: at(5), storyId: 's1' }] }];
  assert.equal(orderWords(lastIn), "in the order the run ranked them, with those already in today's edition last");
  const mixed = [{ ...newest[0], items: [{ ...post, published: at(10), storyId: 's1' }, { ...post, published: at(20) }] }];
  assert.equal(orderWords(mixed), 'in the order the run ranked them');
});
