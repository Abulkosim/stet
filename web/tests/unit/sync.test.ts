// Saved across devices: ordered by the server's revisions, not by device clocks; small
// batches; limits on the merged file (review 4, findings 4, 12 and 13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyChanges, changesSince, cleanEntries, cleanStored, emptyFile, readFile, batches, toApply, firstSync, localEntries, MAX_ENTRIES, MAX_BATCH, MAX_BATCH_BYTES, TOMB_DAYS, type Entry } from '../../src/lib/save/sync.ts';
import { createStore, memoryBackend, type SavedItem } from '../../src/lib/save/store.ts';
import { syncSaved } from '../../src/lib/server/data.ts';
import { pushPull } from '../../src/lib/save/sync.client.ts';
import { markPending, loadSync } from '../../src/lib/save/pending.ts';

const NOW = new Date('2026-12-06T08:00:00Z');
const item = (id: string, savedAt: string, extra: Partial<SavedItem> = {}): SavedItem => ({
  id, kind: 'trim', savedAt, edition: { number: 1, date: '2026-12-05' }, title: `Title ${id}`, source: 'Src', url: `https://example.com/${id}`, ...extra,
});
const live = (id: string, at: string): Entry => ({ id, at, item: item(id, at) });
const gone = (id: string, at: string): Entry => ({ id, at });

test('applyChanges: each change is the newest version of its id, in the order received', () => {
  const a = applyChanges(emptyFile(), [live('a', '2026-12-05T08:00:00Z'), live('b', '2026-12-05T08:00:00Z')], NOW);
  assert.ok(a.ok);
  // a removal made later on a device whose clock is behind still wins: it came later
  const b = applyChanges(a.ok ? a.file : emptyFile(), [gone('a', '2026-01-01T00:00:00Z')], NOW);
  assert.ok(b.ok);
  assert.deepEqual(b.ok && b.file.entries.map((e) => [e.id, !!e.item, e.rev]), [['a', false, 3], ['b', true, 2]]);
  assert.equal(b.ok && b.file.entries[0].got, NOW.toISOString(), 'stamped with the server time');
});

test('review 4, finding 13: a time more than a day ahead is refused whole', () => {
  const r = applyChanges(emptyFile(), [live('a', '2026-12-05T08:00:00Z'), gone('x', '2036-01-01T00:00:00Z')], NOW);
  assert.deepEqual(r, { ok: false, error: 'clock' });
  assert.ok(applyChanges(emptyFile(), [gone('x', new Date(NOW.getTime() + 3_600_000).toISOString())], NOW).ok, 'an hour ahead is a clock, not a lie');
});

test(`removals are forgotten ${TOMB_DAYS} days after the server got them; a device behind that gets the whole list`, () => {
  const a = applyChanges(emptyFile(), [gone('x', '2026-12-06T07:00:00Z'), live('k', '2026-12-06T07:00:00Z')], NOW);
  assert.ok(a.ok);
  const later = new Date(NOW.getTime() + (TOMB_DAYS + 1) * 86_400_000);
  const b = applyChanges(a.ok ? a.file : emptyFile(), [], later);
  assert.ok(b.ok && b.file.entries.map((e) => e.id).join() === 'k' && b.file.floor === 1);
  assert.equal(b.ok && changesSince(b.file, 0).full, true);
  assert.equal(b.ok && changesSince(b.file, 2).full, false);
});

test('review 4, finding 4: the merged file never holds more than MAX_ENTRIES', () => {
  const many = Array.from({ length: MAX_ENTRIES }, (_, i) => gone(`t${i}`, '2026-12-05T08:00:00Z'));
  const a = applyChanges(emptyFile(), many, NOW);
  assert.ok(a.ok);
  assert.deepEqual(applyChanges(a.ok ? a.file : emptyFile(), [live('one-more', '2026-12-06T07:00:00Z')], NOW), { ok: false, error: 'full' });
});

test('a version 1 file is read with revisions in its order', () => {
  const f = readFile({ schema: 1, entries: [live('b', '2026-12-05T09:00:00Z'), gone('a', '2026-12-05T08:00:00Z')] }, NOW);
  assert.deepEqual(f?.entries.map((e) => [e.id, e.rev]), [['a', 1], ['b', 2]]);
  assert.equal(readFile({ schema: 3 }), null);
  assert.equal(readFile('x'), null);
});

test('cleanEntries and cleanStored keep only well-formed entries from an untrusted list', () => {
  const out = cleanEntries([
    live('a', '2026-12-05T08:00:00Z'),
    gone('b', '2026-12-05T08:00:00Z'),
    { id: '', at: '2026-12-05T08:00:00Z' },
    { id: 'c', at: 'yesterday' },
    { id: 'd', at: '2026-12-05T08:00:00Z', item: item('other', '2026-12-05T08:00:00Z') },
    { id: 'e', at: '2026-12-05T08:00:00Z', item: item('e', '2026-12-05T09:00:00Z') },
    { id: 'g'.repeat(400), at: '2026-12-05T08:00:00Z' },
    { id: 'h', at: '2026-12-05T08:00:00Z', item: { ...item('h', '2026-12-05T08:00:00Z'), kind: 'video' } },
    { id: 'i', at: '2026-12-05T08:00:00Z', item: { ...item('i', '2026-12-05T08:00:00Z'), url: 'javascript:alert(1)' } },
    { id: 'j', at: '2026-12-05T08:00:00Z', item: item('j', '2026-12-05T08:00:00Z', { why: 'x'.repeat(60_000) }) },
    null,
    'x',
  ]);
  assert.deepEqual(out?.map((e) => e.id), ['a', 'b']);
  assert.equal(cleanEntries({ not: 'a list' }), null);
  assert.equal(cleanEntries(Array.from({ length: MAX_BATCH + 1 }, (_, i) => gone(`t${i}`, '2026-12-05T08:00:00Z')), MAX_BATCH), null);
  assert.deepEqual(cleanStored([{ ...gone('a', '2026-12-05T08:00:00Z'), rev: 1, got: NOW.toISOString() }, { ...gone('b', '2026-12-05T08:00:00Z'), rev: -1, got: NOW.toISOString() }])?.map((e) => e.id), ['a']);
});

test('review 4, finding 12: batches stay within their count and bytes', () => {
  const big = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, at: '2026-12-05T08:00:00Z', item: item(`s${i}`, '2026-12-05T08:00:00Z', { why: 'w'.repeat(20_000) }) }));
  const bs = batches(big);
  assert.ok(bs.length >= 3);
  assert.ok(bs.every((b) => JSON.stringify(b).length <= MAX_BATCH_BYTES && b.length <= MAX_BATCH));
  assert.equal(bs.flat().length, 30);
});

test('toApply leaves what is pending here; with a whole list, what the server lacks goes', () => {
  const mine = [item('a', '2026-12-05T08:00:00Z'), item('p', '2026-12-05T08:00:00Z'), item('old', '2026-12-01T08:00:00Z')];
  const remote = [{ ...gone('a', '2026-12-05T09:00:00Z'), rev: 5, got: NOW.toISOString() }, { ...gone('p', '2026-12-05T09:00:00Z'), rev: 6, got: NOW.toISOString() }, { ...live('n', '2026-12-05T10:00:00Z'), rev: 7, got: NOW.toISOString() }];
  const r = toApply(mine, remote, new Set(['p']), false);
  assert.deepEqual(r.del, ['a']);
  assert.deepEqual(r.put.map((i) => i.id), ['n']);
  assert.deepEqual(toApply(mine, remote, new Set(['p']), true).del, ['a', 'old']);
});

test('firstSync: what this device holds is sent when the server has no version, or got its version earlier', () => {
  const remote = [{ ...gone('a', '2026-12-05T07:00:00Z'), rev: 1, got: '2026-12-05T07:00:00Z' }, { ...gone('b', '2026-12-05T07:00:00Z'), rev: 2, got: '2026-12-06T07:00:00Z' }];
  const local = localEntries([item('a', '2026-12-05T09:00:00Z'), item('b', '2026-12-05T09:00:00Z'), item('c', '2026-12-05T09:00:00Z')], { d: '2026-12-05T09:00:00Z' });
  assert.deepEqual(firstSync(local, remote).send.map((e) => e.id), ['a', 'c']);
});

// ------------------------------------------------------------------ two devices and the real server code

function server() {
  const p = { data: mkdtempSync(join(tmpdir(), 'stet-sync-')), config: '/nonexistent' };
  let now = NOW;
  const sizes: number[] = [];
  const f: typeof fetch = async (_u, init) => {
    const body = String(init?.body ?? '');
    sizes.push(Buffer.byteLength(body));
    const b = JSON.parse(body);
    const changes = cleanEntries(b.changes, MAX_BATCH);
    if (!changes) return new Response(JSON.stringify({ error: 'invalid' }), { status: 400 });
    const r = await syncSaved(p, b.since, changes, now);
    return new Response(JSON.stringify(r.ok ? { rev: r.rev, full: r.full, entries: r.entries } : { error: r.error }), { status: r.ok ? 200 : r.status });
  };
  return { p, fetch: f, sizes, at: (d: Date) => (now = d), done: () => rmSync(p.data, { recursive: true }) };
}
function memStorage(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 } as Storage;
}
async function device(s: ReturnType<typeof server>) {
  const ls = memStorage();
  const store = await createStore(memoryBackend(), undefined, ls);
  const deps = { fetch: s.fetch, storage: ls, online: () => true };
  return {
    store, ls,
    async toggle(id: string, at: Date) {
      markPending(ls, id);
      await store.toggle({ ...item(id, at.toISOString()) }, at);
    },
    sync: () => pushPull(store, deps),
    ids: () => store.list().map((i) => i.id).sort(),
  };
}

test('review 4, finding 13: a phone set to 2036 cannot hide a save made today', async () => {
  const s = server();
  const phone = await device(s);
  const laptop = await device(s);
  await phone.toggle('x', new Date('2026-12-05T08:00:00Z'));
  assert.equal((await phone.sync()).pushed, 'ok');
  assert.equal((await laptop.sync()).pushed, 'ok');
  assert.deepEqual(laptop.ids(), ['x']);
  // the phone's clock jumps to 2036, and it removes x: refused, said, kept on the phone to go up later
  await phone.toggle('x', new Date('2036-01-01T00:00:00Z'));
  assert.deepEqual(await phone.sync(), { pushed: 'failed', why: 'clock' });
  assert.ok('x' in loadSync(phone.ls).pending);
  // the laptop's save of x still stands on the server
  assert.equal((await laptop.sync()).pushed, 'ok');
  assert.deepEqual(laptop.ids(), ['x']);
  s.done();
});

test('changes go up as changes, and both devices end with the same list, whatever the clocks', async () => {
  const s = server();
  const a = await device(s);
  const b = await device(s);
  await a.toggle('one', new Date('2026-12-06T07:00:00Z'));
  await a.toggle('two', new Date('2026-12-06T07:00:00Z'));
  await a.sync();
  await b.sync();
  assert.deepEqual(b.ids(), ['one', 'two']);
  // b's clock is behind; it removes one after seeing it: the removal wins
  await b.toggle('one', new Date('2026-12-01T00:00:00Z'));
  await b.sync();
  await a.sync();
  assert.deepEqual(a.ids(), ['two']);
  // the second sync of a device that changed nothing sends nothing
  s.sizes.length = 0;
  await a.sync();
  assert.deepEqual(JSON.parse(JSON.stringify(s.sizes.length)), 1);
  assert.ok(s.sizes[0] < 100, 'only the revision, no list');
  s.done();
});

test('review 4, finding 12: a 600 KiB collection syncs in requests under 512 KiB', async () => {
  const s = server();
  const a = await device(s);
  for (let i = 0; i < 40; i++) {
    const at = new Date(NOW.getTime() - i * 60_000);
    markPending(a.ls, `big${i}`);
    await a.store.toggle({ ...item(`big${i}`, at.toISOString(), { why: 'w'.repeat(16_000) }) }, at);
  }
  const total = JSON.stringify(a.store.list()).length;
  assert.ok(total > 600 * 1024, `${total}`);
  assert.equal((await a.sync()).pushed, 'ok');
  assert.ok(s.sizes.every((n) => n < 512 * 1024), s.sizes.join(','));
  assert.ok(s.sizes.length >= 3);
  const b = await device(s);
  await b.sync();
  assert.equal(b.ids().length, 40);
  s.done();
});

test('review 4, finding 4: a damaged server file fails the sync for the device, which keeps its changes', async () => {
  const s = server();
  const a = await device(s);
  await a.toggle('k', new Date('2026-12-06T07:00:00Z'));
  await a.sync();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(s.p.data, 'reader/saved.json'), '{"schema":2,');
  await a.toggle('m', new Date('2026-12-06T07:30:00Z'));
  assert.deepEqual(await a.sync(), { pushed: 'failed', why: 'damaged' });
  assert.deepEqual(a.ids(), ['k', 'm']);
  assert.ok('m' in loadSync(a.ls).pending);
  s.done();
});
