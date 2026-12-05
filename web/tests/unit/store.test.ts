import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryBackend, localBackend, pickBackend, IDS_KEY, type Backend, type SavedItem } from '../../src/lib/save/store.ts';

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
