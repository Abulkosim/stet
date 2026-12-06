// Saved across devices: merged by id, the newest change wins, removals kept for 30 days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge, cleanEntries, localEntries, reconcile, TOMB_DAYS, MAX_ENTRIES, type Entry } from '../../src/lib/save/sync.ts';
import type { SavedItem } from '../../src/lib/save/store.ts';

const NOW = new Date('2026-12-06T08:00:00Z');
const item = (id: string, savedAt: string, title = `Title ${id}`): SavedItem => ({
  id, kind: 'trim', savedAt, edition: { number: 1, date: '2026-12-05' }, title, source: 'Src', url: `https://example.com/${id}`,
});
const live = (id: string, at: string, title?: string): Entry => ({ id, at, item: item(id, at, title) });
const gone = (id: string, at: string): Entry => ({ id, at });
const byId = (es: Entry[]) => Object.fromEntries(es.map((e) => [e.id, e.item ? `live ${e.at}` : `gone ${e.at}`]));

test('merge: the union of both sides', () => {
  const m = merge([live('a', '2026-12-05T08:00:00Z')], [live('b', '2026-12-05T09:00:00Z')], NOW);
  assert.deepEqual(byId(m), { a: 'live 2026-12-05T08:00:00Z', b: 'live 2026-12-05T09:00:00Z' });
});

test('merge: the newest change wins, whichever side it is on', () => {
  const phone = [live('a', '2026-12-05T08:00:00Z', 'old'), gone('b', '2026-12-05T12:00:00Z')];
  const laptop = [live('a', '2026-12-05T10:00:00Z', 'new'), live('b', '2026-12-05T11:00:00Z')];
  const m = merge(phone, laptop, NOW);
  assert.deepEqual(byId(m), { a: 'live 2026-12-05T10:00:00Z', b: 'gone 2026-12-05T12:00:00Z' });
  assert.equal(m.find((e) => e.id === 'a')!.item!.title, 'new');
  // and the same the other way round
  assert.deepEqual(byId(merge(laptop, phone, NOW)), byId(m));
});

test('merge: saved again after a removal comes back', () => {
  const m = merge([gone('a', '2026-12-05T10:00:00Z')], [live('a', '2026-12-05T11:00:00Z')], NOW);
  assert.deepEqual(byId(m), { a: 'live 2026-12-05T11:00:00Z' });
});

test('merge: a removal at the same moment as a save wins', () => {
  const m = merge([live('a', '2026-12-05T10:00:00Z')], [gone('a', '2026-12-05T10:00:00Z')], NOW);
  assert.deepEqual(byId(m), { a: 'gone 2026-12-05T10:00:00Z' });
});

test(`merge: removals older than ${TOMB_DAYS} days are forgotten; saved items never are`, () => {
  const old = new Date(NOW.getTime() - (TOMB_DAYS + 1) * 86_400_000).toISOString();
  const recent = new Date(NOW.getTime() - (TOMB_DAYS - 1) * 86_400_000).toISOString();
  const m = merge([gone('a', old), gone('b', recent), live('c', old)], [], NOW);
  assert.deepEqual(byId(m), { b: `gone ${recent}`, c: `live ${old}` });
});

test('merge: newest first, and the order does not depend on the sides', () => {
  const a = [live('x', '2026-12-05T01:00:00Z'), live('y', '2026-12-05T03:00:00Z')];
  const b = [gone('z', '2026-12-05T02:00:00Z')];
  assert.deepEqual(merge(a, b, NOW).map((e) => e.id), ['y', 'z', 'x']);
  assert.deepEqual(merge(b, a, NOW).map((e) => e.id), ['y', 'z', 'x']);
});

test('cleanEntries keeps only well-formed entries from an untrusted list', () => {
  const good = live('a', '2026-12-05T08:00:00Z');
  const out = cleanEntries([
    good,
    gone('b', '2026-12-05T08:00:00Z'),
    { id: '', at: '2026-12-05T08:00:00Z' },
    { id: 'c', at: 'yesterday' },
    { id: 'd', at: '2026-12-05T08:00:00Z', item: { ...item('other', '2026-12-05T08:00:00Z') } },
    { id: 'e', at: '2026-12-05T08:00:00Z', item: { ...item('e', '2026-12-05T09:00:00Z') } },
    { id: 'f', at: '2026-12-05T08:00:00Z', item: { id: 'f', savedAt: '2026-12-05T08:00:00Z' } },
    { id: 'g'.repeat(400), at: '2026-12-05T08:00:00Z' },
    { id: 'h', at: '2026-12-05T08:00:00Z', item: { ...item('h', '2026-12-05T08:00:00Z'), kind: 'video' } },
    { id: 'i', at: '2026-12-05T08:00:00Z', item: { ...item('i', '2026-12-05T08:00:00Z'), url: 'javascript:alert(1)' } },
    null,
    'x',
  ]);
  assert.deepEqual(out?.map((e) => e.id), ['a', 'b']);
  assert.equal(cleanEntries({ not: 'a list' }), null);
  assert.equal(cleanEntries(Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => gone(`t${i}`, '2026-12-05T08:00:00Z'))), null);
});

test('localEntries: saved items and removals as entries', () => {
  const es = localEntries([item('a', '2026-12-05T08:00:00Z')], { b: '2026-12-05T09:00:00Z' });
  assert.deepEqual(byId(es), { a: 'live 2026-12-05T08:00:00Z', b: 'gone 2026-12-05T09:00:00Z' });
});

test('reconcile: what to put and remove on this device to match the merged list', () => {
  const local = [item('a', '2026-12-05T08:00:00Z'), item('b', '2026-12-05T08:00:00Z'), item('keep', '2026-12-05T08:00:00Z')];
  const remote = [live('a', '2026-12-05T10:00:00Z', 'newer elsewhere'), gone('b', '2026-12-05T09:00:00Z'), live('new', '2026-12-05T07:00:00Z'), live('keep', '2026-12-05T08:00:00Z')];
  const r = reconcile(local, {}, remote, NOW);
  assert.deepEqual(r.put.map((i) => [i.id, i.title]), [['a', 'newer elsewhere'], ['new', 'Title new']]);
  assert.deepEqual(r.del, ['b']);
  assert.deepEqual(r.tombs, { b: '2026-12-05T09:00:00Z' });
});

test('reconcile: a change made here while the sync was on its way is kept', () => {
  // saved here at 11:00, after the server had it removed at 10:00
  const r = reconcile([item('a', '2026-12-05T11:00:00Z')], {}, [gone('a', '2026-12-05T10:00:00Z')], NOW);
  assert.deepEqual(r.del, []);
  assert.deepEqual(r.put, []);
  // removed here at 12:00, after the server's copy from 10:00
  const r2 = reconcile([], { a: '2026-12-05T12:00:00Z' }, [live('a', '2026-12-05T10:00:00Z')], NOW);
  assert.deepEqual(r2.put, []);
  assert.deepEqual(r2.tombs, { a: '2026-12-05T12:00:00Z' });
});
