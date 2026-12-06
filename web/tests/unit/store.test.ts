import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStore, memoryBackend, localBackend, pickBackend, storyItem, trimItem, upgrade, isWhole, IDS_KEY, type Backend, type SavedItem } from '../../src/lib/save/store.ts';
import type { Edition } from '../../../shared/edition.ts';

const fixture: Edition = JSON.parse(readFileSync(new URL('../fixtures/edition.json', import.meta.url), 'utf8'));

class FakeStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

const item = (id: string, kind: 'story' | 'trim' = 'story'): Omit<SavedItem, 'savedAt'> => ({
  id, kind, edition: { number: 1, date: '2026-12-05' }, title: `Title ${id}`, source: 'Src', url: `https://example.com/${id}`,
});

test('toggle saves, then unsaves; the list is newest first', async () => {
  const s = await createStore(memoryBackend());
  assert.equal(await s.toggle(item('a'), new Date('2026-12-05T08:00:00Z')), true);
  assert.equal(await s.toggle(item('b', 'trim'), new Date('2026-12-05T09:00:00Z')), true);
  assert.deepEqual(s.list().map((i) => i.id), ['b', 'a']);
  assert.ok(s.has('a'));
  assert.equal(await s.toggle(item('a')), false);
  assert.ok(!s.has('a'));
  assert.deepEqual(s.list().map((i) => i.id), ['b']);
});

test('saved items survive a reload (a new store over the same storage)', async () => {
  const ls = new FakeStorage();
  const first = await createStore(localBackend(ls as unknown as Storage));
  await first.toggle(item('x'), new Date('2026-12-05T10:00:00Z'));
  const again = await createStore(localBackend(ls as unknown as Storage));
  assert.deepEqual(again.list().map((i) => [i.id, i.savedAt]), [['x', '2026-12-05T10:00:00.000Z']]);
});

test('the ids are mirrored for the pre-paint script', async () => {
  const mirror = new FakeStorage();
  const s = await createStore(memoryBackend(), mirror);
  assert.equal(mirror.getItem(IDS_KEY), '[]');
  await s.toggle(item('a'));
  assert.equal(mirror.getItem(IDS_KEY), '["a"]');
  await s.toggle(item('a'));
  assert.equal(mirror.getItem(IDS_KEY), '[]');
});

test('a failed write is rolled back', async () => {
  const broken: Backend = { ...memoryBackend(), put: async () => { throw new Error('quota'); } };
  const mirror = new FakeStorage();
  const s = await createStore(broken, mirror);
  await assert.rejects(s.toggle(item('a')), /quota/);
  assert.equal(s.has('a'), false);
  assert.equal(mirror.getItem(IDS_KEY), '[]');
});

test('pickBackend falls back: IndexedDB that fails to open, then localStorage, then memory', async () => {
  const failing = { open() { throw new Error('denied'); } } as unknown as IDBFactory;
  const ls = new FakeStorage() as unknown as Storage;
  assert.equal((await pickBackend({ indexedDB: failing, localStorage: ls })).name, 'localstorage');
  const throwing = { setItem() { throw new Error('private'); }, removeItem() {} } as unknown as Storage;
  assert.equal((await pickBackend({ indexedDB: failing, localStorage: throwing })).name, 'memory');
  assert.equal((await pickBackend({})).name, 'memory');
});

test('a story is saved whole, so it reads later without the edition', async () => {
  const story = fixture.stories[2];
  const s = await createStore(memoryBackend());
  await s.toggle(storyItem(story, fixture));
  const [it] = s.list();
  assert.equal(it.kind, 'story');
  assert.deepEqual(it.story, story);
  assert.equal(it.title, story.headline);
  assert.deepEqual(it.edition, { number: fixture.number, date: fixture.date, timezone: fixture.timezone });
  assert.ok(isWhole(it));
  const trim = fixture.trims[0];
  await s.toggle(trimItem(trim, fixture));
  assert.deepEqual(s.list().find((i) => i.kind === 'trim')!.trim, trim);
});

test('items saved by the first version are kept, and made whole by their own edition', async () => {
  const story = fixture.stories[1];
  const v1: SavedItem = {
    id: story.id, kind: 'story', savedAt: '2026-12-05T08:00:00.000Z',
    edition: { number: fixture.number, date: fixture.date },
    title: story.headline, delta: story.delta, source: story.primary.name, url: story.primary.url,
  };
  const ls = new FakeStorage();
  ls.setItem('stet:saved', JSON.stringify({ [v1.id]: v1 }));
  const s = await createStore(localBackend(ls as unknown as Storage));
  assert.equal(s.list().length, 1);
  assert.equal(isWhole(s.list()[0]), false);
  // another edition (same id, different number) does not touch it
  assert.deepEqual(upgrade(s.list(), { ...fixture, number: 2 }), []);
  const next = upgrade(s.list(), fixture);
  assert.equal(next.length, 1);
  await s.replace(next);
  const [it] = s.list();
  assert.equal(it.savedAt, v1.savedAt, 'keeps when it was saved');
  assert.deepEqual(it.story, story);
  // and the upgrade is written through
  const again = await createStore(localBackend(ls as unknown as Storage));
  assert.ok(isWhole(again.list()[0]));
});

test('reactive proxies never reach the backend: an item handed back by the page is saved as plain data', async () => {
  // like IndexedDB: the backend clones what it is given, and a Proxy cannot be cloned
  const kept = new Map<string, SavedItem>();
  const cloning: Backend = {
    ...memoryBackend(),
    put: async (it) => void kept.set(it.id, structuredClone(it)),
    all: async () => [...kept.values()],
    delete: async (id) => void kept.delete(id),
  };
  const deep = <T extends object>(o: T): T =>
    new Proxy(o, { get: (t, k) => { const v = Reflect.get(t, k); return v && typeof v === 'object' ? deep(v) : v; } });
  const s = await createStore(cloning);
  const story = storyItem(fixture.stories[0], fixture);
  const trim = trimItem(fixture.trims[0], fixture);
  for (const it of [story, trim]) {
    assert.equal(await s.toggle(deep(it)), true);
    assert.equal(await s.toggle(deep(it)), false);
    assert.equal(await s.toggle(deep({ ...it })), true, 'saved again after an unsave');
  }
  await s.replace([deep({ ...s.list()[0] })]);
  const again = await createStore(cloning);
  assert.deepEqual(again.list().map((i) => i.id).sort(), [story.id, trim.id].sort());
});

// ------------------------------------------------------------------ what earlier versions stored

/** A backend over records as they were stored, whatever their shape; puts and deletes are logged. */
function storedBackend(records: unknown[]) {
  const m = new Map<string, unknown>(records.map((r, i) => [typeof (r as { id?: unknown })?.id === 'string' ? (r as { id: string }).id : `#${i}`, r]));
  const log: string[] = [];
  const b: Backend = {
    name: 'memory',
    all: async () => [...m.values()] as SavedItem[],
    put: async (it) => { log.push(`put ${it.id}`); m.set(it.id, it); },
    delete: async (id) => { log.push(`delete ${id}`); m.delete(id); },
  };
  return { b, m, log };
}

test('Saved opens what the first slice stored (451d87b) and what e7acb82 stored', async () => {
  const story = fixture.stories[0];
  const trim = fixture.trims[0];
  // 451d87b: a whole story and a whole cut item, and a version-1 item that kept the headline only
  const first = [
    { id: story.id, kind: 'story', savedAt: '2026-12-01T08:00:00.000Z', edition: { number: 1, date: '2026-12-01' }, title: story.headline, source: story.primary.name, url: story.primary.url, story },
    { id: trim.id, kind: 'trim', savedAt: '2026-12-01T08:01:00.000Z', edition: { number: 1, date: '2026-12-01', timezone: 'Asia/Tashkent' }, title: trim.title, source: trim.source, url: trim.url, trim },
    { id: 'v1-story', kind: 'story', savedAt: '2026-11-30T08:00:00.000Z', edition: { number: 0, date: '2026-11-30' }, title: 'An old headline', source: 'S', url: 'https://example.com/v1', delta: { kind: 'lead', segments: [] } },
  ];
  // e7acb82: the same, a row of the rest, and items that came from another device's sync
  const second = [
    ...first,
    { id: 'r-1', kind: 'rest', savedAt: '2026-12-06T08:00:00.000Z', edition: { number: 2, date: '2026-12-06' }, title: 'A thread', source: 'S', url: 'https://x.com/a/status/1', rest: { id: 'r-1', title: 'A thread', source: 'S', kind: 'post', url: 'https://x.com/a/status/1', section: 'threads' } },
  ];
  for (const [name, recs] of [['451d87b', first], ['e7acb82', second]] as const) {
    const ls = new FakeStorage();
    ls.setItem('stet:saved', JSON.stringify(Object.fromEntries(recs.map((r) => [r.id, r]))));
    const s = await createStore(localBackend(ls as unknown as Storage));
    assert.deepEqual(s.list().map((i) => i.id).sort(), recs.map((r) => r.id).sort(), `${name}: every item is listed`);
    assert.deepEqual(s.unknown(), 0, `${name}: nothing unread`);
  }
});

test('a stored record Saved cannot understand is kept: not listed, never dropped or rewritten', async () => {
  const odd = [
    { id: 'from-the-future', kind: 'podcast', savedAt: '2027-01-01T00:00:00.000Z', title: 'A later kind' },
    { id: 'half', kind: 'story' },
    { id: 'no-time', kind: 'trim', savedAt: 'yesterday', edition: { number: 1, date: '2026-12-01' }, title: 't', source: 's', url: 'https://example.com/t' },
  ];
  const { b, m, log } = storedBackend([...odd, { ...item('ok'), savedAt: '2026-12-05T08:00:00.000Z' }]);
  const before = JSON.stringify([...m.entries()].filter(([k]) => k !== 'ok'));
  const s = await createStore(b);
  assert.deepEqual(s.list().map((i) => i.id), ['ok']);
  assert.equal(s.unknown(), 3);
  // saving, unsaving and an upgrade leave them alone
  await s.toggle(item('new'));
  await s.toggle(item('ok'));
  await s.replace(odd as unknown as SavedItem[]);
  // an item with the same id as one it cannot read is not saved over it
  await assert.rejects(s.toggle({ ...item('from-the-future') }), /kept/);
  assert.equal(JSON.stringify([...m.entries()].filter(([k]) => odd.some((o) => o.id === k))), JSON.stringify(JSON.parse(before).filter(([k]: [string]) => odd.some((o) => o.id === k))));
  assert.ok(!log.some((l) => odd.some((o) => l.endsWith(` ${o.id}`))), log.join(', '));
});

test('a localStorage entry that does not read is left as it is: nothing is written over it', async () => {
  const ls = new FakeStorage();
  ls.setItem('stet:saved', '{not json');
  const s = await createStore(localBackend(ls as unknown as Storage));
  assert.deepEqual(s.list(), []);
  await assert.rejects(s.toggle(item('a')));
  assert.equal(ls.getItem('stet:saved'), '{not json');
});

test('a saved row of the rest is kept whole, like a story', async () => {
  const s = await createStore(memoryBackend());
  const rest = { ...item('x-1'), kind: 'rest' as const, rest: { id: 'x-1', title: 'Hello', source: 'S', kind: 'post' as const, url: 'https://x.com/a/status/1', section: 'threads' as const } };
  await s.toggle(rest);
  assert.equal(s.list()[0].rest?.section, 'threads');
  assert.equal(isWhole(s.list()[0]), true);
});
