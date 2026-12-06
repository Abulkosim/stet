// Review 4, F11: a link shared with no connection is kept on the device and sent later,
// once there is a connection and the device has the key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Outbox } from '../../src/lib/outbox.ts';

function store() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

test('kept once, sent later, gone when the server has it', async () => {
  const s = store();
  const box = new Outbox(s);
  box.keep('https://a.org/x', new Date('2026-12-06T08:00:00Z'));
  box.keep('https://a.org/x', new Date('2026-12-06T08:01:00Z'));
  assert.equal(box.list().length, 1, 'the same link is kept once');
  assert.equal(new Outbox(s).list()[0].url, 'https://a.org/x', 'kept across loads');
  const sent: string[] = [];
  const r = await box.flush(async (url) => (sent.push(url), { status: 'sent' }));
  assert.deepEqual(sent, ['https://a.org/x']);
  assert.equal(r.sent, 1);
  assert.equal(box.list().length, 0);
});

test('no connection or no key: it stays; a refusal for the address itself: it goes, said', async () => {
  const box = new Outbox(store());
  box.keep('https://a.org/1');
  box.keep('https://a.org/2');
  let r = await box.flush(async () => ({ status: 'later' }));
  assert.equal(box.list().length, 2);
  assert.equal(r.sent, 0);
  r = await box.flush(async (u) => (u.endsWith('1') ? { status: 'refused', why: 'Not sent. That is not a public web address.' } : { status: 'later' }));
  assert.deepEqual(box.list().map((l) => l.url), ['https://a.org/2']);
  assert.deepEqual(r.refused, [{ url: 'https://a.org/1', why: 'Not sent. That is not a public web address.' }]);
});

test('a damaged store is an empty outbox, not an error', () => {
  const s = store();
  s.setItem('stet:outbox', '{not json');
  assert.deepEqual(new Outbox(s).list(), []);
  s.setItem('stet:outbox', JSON.stringify([{ url: 'javascript:alert(1)', at: 'x' }, { url: 'https://ok.org/', at: '2026-12-06T08:00:00.000Z' }]));
  assert.deepEqual(new Outbox(s).list().map((l) => l.url), ['https://ok.org/']);
});
