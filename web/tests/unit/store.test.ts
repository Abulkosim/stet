import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStore, memoryBackend, localBackend, pickBackend, storyItem, trimItem, upgrade, isWhole, IDS_KEY, TOMBS_KEY, type Backend, type SavedItem } from '../../src/lib/save/store.ts';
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

test('a corrupt localStorage entry reads as empty, not as an error', async () => {
  const ls = new FakeStorage();
  ls.setItem('stet:saved', '{not json');
  const s = await createStore(localBackend(ls as unknown as Storage));
  assert.deepEqual(s.list(), []);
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

// ------------------------------------------------------------------ saved across devices

test('a removal leaves a tombstone with its time; saving again clears it', async () => {
  const tombs = new FakeStorage();
  const s = await createStore(memoryBackend(), undefined, tombs as unknown as Storage);
  await s.toggle(item('a'), new Date('2026-12-05T08:00:00Z'));
  assert.deepEqual(s.tombs(), {});
  await s.toggle(item('a'), new Date('2026-12-05T09:00:00Z'));
  assert.deepEqual(s.tombs(), { a: '2026-12-05T09:00:00.000Z' });
  assert.deepEqual(JSON.parse(tombs.getItem(TOMBS_KEY)!), { a: '2026-12-05T09:00:00.000Z' });
  await s.toggle(item('a'), new Date('2026-12-05T10:00:00Z'));
  assert.deepEqual(s.tombs(), {});
});

test('apply: items from another device are put, removals there are removed here, the mirror follows', async () => {
  const mirror = new FakeStorage();
  const s = await createStore(memoryBackend(), mirror, new FakeStorage() as unknown as Storage);
  await s.toggle(item('a'), new Date('2026-12-05T08:00:00Z'));
  await s.toggle(item('b'), new Date('2026-12-05T08:30:00Z'));
  // removals are kept 30 days from now, whenever the test runs
  const recent = new Date(Date.now() - 3_600_000).toISOString();
  await s.apply([{ ...item('c'), savedAt: '2026-12-05T09:00:00.000Z' }], ['a'], { a: recent, old: '2020-01-01T00:00:00.000Z' });
  assert.deepEqual(s.list().map((i) => i.id), ['c', 'b']);
  assert.deepEqual(s.tombs(), { a: recent });
  assert.deepEqual(JSON.parse(mirror.getItem(IDS_KEY)!), ['c', 'b']);
});

test('a saved row of the rest is kept whole, like a story', async () => {
  const s = await createStore(memoryBackend());
  const rest = { ...item('x-1'), kind: 'rest' as const, rest: { id: 'x-1', title: 'Hello', source: 'S', kind: 'post' as const, url: 'https://x.com/a/status/1', section: 'threads' as const } };
  await s.toggle(rest);
  assert.equal(s.list()[0].rest?.section, 'threads');
  assert.equal(isWhole(s.list()[0]), true);
});
