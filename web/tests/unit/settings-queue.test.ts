// Settings saves each change as it is made. Changes made while one is on its way wait in
// a queue, as changes to a field, never as a whole copy taken before: each is applied to
// the settings the server last acknowledged. On a conflict the queue stops (review 4,
// finding 5): what changed elsewhere is said, and the reader's waiting changes can be
// made again on top of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Settings } from '../../../shared/settings.ts';
import { SettingsQueue, type PutResult } from '../../src/lib/settings/queue.ts';
import { setDepth, setTime, setTopicOn } from '../../src/lib/settings/model.ts';

const base: Settings = JSON.parse(readFileSync(new URL('../fixtures/settings.json', import.meta.url), 'utf8'));

/** A server with one settings file and its revision, as /api/settings answers. */
function server(start: Settings) {
  let file = structuredClone(start);
  let rev = 1;
  const puts: Settings[] = [];
  return {
    puts,
    phone(f: (s: Settings) => Settings) {
      file = f(file);
      rev++;
    },
    get file() {
      return file;
    },
    async put(next: Settings, baseRev: string): Promise<PutResult> {
      await new Promise((r) => setTimeout(r, 5));
      puts.push(structuredClone(next));
      if (baseRev !== String(rev)) return { ok: false, conflict: { settings: structuredClone(file), revision: String(rev) } };
      file = structuredClone(next);
      rev++;
      return { ok: true, settings: structuredClone(file), revision: String(rev) };
    },
  };
}

test('two waiting edits across a conflict: nothing the other device changed is undone', async () => {
  const srv = server(base);
  const events: string[] = [];
  let dropped: unknown[] = [];
  const q = new SettingsQueue({ settings: structuredClone(base), revision: '1' }, (n, r) => srv.put(n, r), {
    ack: (e) => events.push(`ack ${e.field}`),
    error: (e, text) => events.push(`error ${e.field} ${text}`),
    conflict: (diff, waiting) => {
      events.push(`conflict ${diff.join(' ')}`);
      dropped = waiting;
    },
  });
  // the phone changes depth while the laptop is editing
  srv.phone((s) => ({ ...s, depth: 8 }));
  q.push({ field: 'time', apply: (s) => setTime(s, '06:30'), said: () => '' });
  q.push({ field: 'topic-1', apply: (s) => setTopicOn(s, 1, !s.topics[1].on), said: () => '' });
  await q.idle();
  assert.equal(srv.file.depth, 8, 'the phone\'s depth stands');
  assert.ok(srv.puts.every((p) => p.depth === 8 || srv.puts.indexOf(p) === 0), 'no stale copy is sent after the conflict');
  assert.equal(srv.puts.length, 1, 'the queue stops at the conflict');
  assert.match(events.join('|'), /conflict Stories in an edition: 8 \(was 6\)\./);
  assert.equal(dropped.length, 2, 'both waiting edits are kept for the reader to make again');
  // the page now shows the server's settings, with nothing waiting
  assert.equal(q.view.depth, 8);
  assert.equal(q.view.time, base.time);
  // made again, they go on top of the phone's change
  q.reapply();
  await q.idle();
  assert.equal(srv.file.depth, 8);
  assert.equal(srv.file.time, '06:30');
  assert.equal(srv.file.topics[1].on, !base.topics[1].on);
});

test('edits made while one is on its way apply to what the server acknowledged, in order', async () => {
  const srv = server(base);
  const q = new SettingsQueue({ settings: structuredClone(base), revision: '1' }, (n, r) => srv.put(n, r), { ack() {}, error() {}, conflict() {} });
  q.push({ field: 'depth', apply: (s) => setDepth(s, 4), said: () => '' });
  q.push({ field: 'time', apply: (s) => setTime(s, '05:00'), said: () => '' });
  // the page shows both at once, before the server has answered
  assert.equal(q.view.depth, 4);
  assert.equal(q.view.time, '05:00');
  await q.idle();
  assert.equal(srv.puts.length, 2);
  assert.equal(srv.puts[1].depth, 4, 'the second carries the first');
  assert.deepEqual([srv.file.depth, srv.file.time], [4, '05:00']);
});

test('an edit that does not fit is refused at once and never queued', async () => {
  const srv = server(base);
  const errors: string[] = [];
  const q = new SettingsQueue({ settings: structuredClone(base), revision: '1' }, (n, r) => srv.put(n, r), { ack() {}, error: (_e, t) => errors.push(t), conflict() {} });
  const r = q.push({ field: 'depth', apply: (s) => setDepth(s, 99), said: () => '' });
  assert.ok(r.error);
  await q.idle();
  assert.equal(srv.puts.length, 0);
});

test('review 4, F7: an error is said at the field that was changed, whatever key the check used', async () => {
  // the server refuses with its own field name; the model's checks use names like topic-1
  const fields: string[] = [];
  const q = new SettingsQueue(
    { settings: structuredClone(base), revision: '1' },
    async () => ({ ok: false, text: 'Not changed.', fields: { 'topics.1.on': 'At least one topic stays on.' } }),
    { ack() {}, error: (_e, _t, f) => fields.push(f), conflict() {} },
  );
  q.push({ field: 'on-1', apply: (s) => setTopicOn(s, 1, !s.topics[1].on), said: () => '' });
  await q.idle();
  assert.deepEqual(fields, ['on-1']);
});

test('C: a reset has a generation: an old completion never removes a newer edit', async () => {
  let release!: () => void;
  const puts: Settings[] = [];
  let rev = 1;
  const q = new SettingsQueue({ settings: structuredClone(base), revision: '1' }, async (n, r) => {
    puts.push(structuredClone(n));
    if (puts.length === 1) await new Promise<void>((res) => (release = res));
    rev++;
    return { ok: true, settings: structuredClone(n), revision: String(rev) };
  }, { ack() {}, error() {}, conflict() {} });
  q.push({ field: 'depth', apply: (s) => setDepth(s, 4), said: () => '' });
  await new Promise((r) => setTimeout(r, 5));
  // new page data arrives while the first is on its way, then the reader changes the time
  q.reset({ settings: { ...structuredClone(base), depth: 4 }, revision: '2' });
  q.push({ field: 'time', apply: (s) => setTime(s, '05:15'), said: () => '' });
  assert.equal(q.view.time, '05:15');
  release();
  await q.idle();
  assert.equal(q.view.time, '05:15', 'the newer edit is still there');
  assert.ok(puts.some((p) => p.time === '05:15'), 'and it was sent');
  assert.equal(q.acked.settings.time, '05:15');
});

test('C: edits a conflict set aside stay until made again or dismissed, through a reset and a new edit', async () => {
  const srv = server(base);
  const q = new SettingsQueue({ settings: structuredClone(base), revision: '1' }, (n, r) => srv.put(n, r), { ack() {}, error() {}, conflict() {} });
  srv.phone((s) => ({ ...s, depth: 8 }));
  q.push({ field: 'time', apply: (s) => setTime(s, '06:30'), said: () => '' });
  await q.idle();
  assert.equal(q.setAside.length, 1);
  q.reset({ settings: srv.file, revision: '2' });
  q.push({ field: 'depth', apply: (s) => setDepth(s, 5), said: () => '' });
  await q.idle();
  assert.equal(q.setAside.length, 1, 'still there');
  q.reapply();
  await q.idle();
  assert.equal(q.setAside.length, 0);
  assert.equal(srv.file.time, '06:30');
  srv.phone((s) => ({ ...s, depth: 3 }));
  q.push({ field: 'time', apply: (s) => setTime(s, '07:45'), said: () => '' });
  await q.idle();
  assert.equal(q.setAside.length, 1);
  q.dismiss();
  assert.equal(q.setAside.length, 0);
  assert.equal(srv.file.time, '06:30', 'dismissed: not made');
});
