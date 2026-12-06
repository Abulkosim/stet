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
  box.keep('https://a.org/x', 'inst000000000001', new Date('2026-12-06T08:00:00Z'));
  box.keep('https://a.org/x', 'inst000000000001', new Date('2026-12-06T08:01:00Z'));
  assert.equal(box.list().length, 1, 'the same link is kept once');
  assert.equal(new Outbox(s).list()[0].url, 'https://a.org/x', 'kept across loads');
  const sent: string[] = [];
  const r = await box.flush('inst000000000001', async (k) => (sent.push(k.url), { status: 'sent' }));
  assert.deepEqual(sent, ['https://a.org/x']);
  assert.equal(r.sent, 1);
  assert.equal(box.list().length, 0);
});

test('no connection or no key: it stays; a refusal for the address itself: it goes, said', async () => {
  const box = new Outbox(store());
  box.keep('https://a.org/1', 'inst000000000001');
  box.keep('https://a.org/2', 'inst000000000001');
  let r = await box.flush('inst000000000001', async () => ({ status: 'later' }));
  assert.equal(box.list().length, 2);
  assert.equal(r.sent, 0);
  r = await box.flush('inst000000000001', async (k) => (k.url.endsWith('1') ? { status: 'refused', why: 'Not sent. That is not a public web address.' } : { status: 'later' }));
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

test('D: keep says kept, full or failed, truly; a full outbox drops nothing to make room', () => {
  const box = new Outbox(store());
  for (let i = 0; i < 50; i++) assert.equal(box.keep(`https://a.org/${i}`, 'inst000000000001'), 'kept');
  assert.equal(box.keep('https://a.org/0', 'inst000000000001'), 'kept', 'kept already');
  assert.equal(box.keep('https://a.org/new', 'inst000000000001'), 'full');
  assert.equal(box.list().length, 50);
  assert.equal(box.list()[0].url, 'https://a.org/0', 'the oldest is still there');
  const broken = new Outbox({ getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} });
  assert.equal(broken.keep('https://a.org/x', null), 'failed');
  // a store that takes the write and keeps nothing
  const forgetful = new Outbox({ getItem: () => null, setItem: () => {}, removeItem: () => {} });
  assert.equal(forgetful.keep('https://a.org/x', null), 'failed', 'read back, not assumed');
});

test('D: a link is sent only to the Stet it was kept for; others wait to be asked', async () => {
  const box = new Outbox(store());
  box.keep('https://a.org/mine', 'inst000000000001');
  box.keep('https://a.org/before', null);
  box.keep('https://a.org/elsewhere', 'inst000000000002');
  const sent: [string, string][] = [];
  const r = await box.flush('inst000000000001', async (k) => (sent.push([k.url, k.installation!]), { status: 'sent' }));
  assert.deepEqual(sent, [['https://a.org/mine', 'inst000000000001']]);
  assert.equal(r.sent, 1);
  assert.deepEqual(r.ask.map((k) => k.url), ['https://a.org/before', 'https://a.org/elsewhere']);
  assert.deepEqual(box.list().map((k) => k.url), ['https://a.org/before', 'https://a.org/elsewhere'], 'kept until the reader says');
  // the reader says: send this one here
  box.bind('https://a.org/elsewhere', 'inst000000000001');
  await box.flush('inst000000000001', async (k) => (sent.push([k.url, k.installation!]), { status: 'sent' }));
  assert.deepEqual(sent.at(-1), ['https://a.org/elsewhere', 'inst000000000001']);
  // with no installation known on this page, nothing is sent
  const none = await box.flush(null, async () => assert.fail('sent with no installation known'));
  assert.equal(none.sent, 0);
});

test('D: a queued link goes only on the inbox\'s own acknowledgement', async () => {
  const { ackOf } = await import('../../src/lib/send.ts');
  const ok = (body: unknown, status = 200, type = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
  assert.equal(await ackOf(ok({ ok: true, duplicate: false, installation: 'inst000000000001' }), 'inst000000000001'), true);
  assert.equal(await ackOf(ok({ ok: true, duplicate: true, installation: 'inst000000000001' }), 'inst000000000001'), true);
  assert.equal(await ackOf(ok('<html>signed in</html>', 200, 'text/html'), 'inst000000000001'), false, 'a portal page is no acknowledgement');
  assert.equal(await ackOf(ok({ hello: 1 }), 'inst000000000001'), false);
  assert.equal(await ackOf(ok({ ok: true, installation: 'inst000000000002' }), 'inst000000000001'), false, 'another Stet');
  assert.equal(await ackOf(ok({ ok: true, installation: 'inst000000000001' }, 302), 'inst000000000001'), false);
});
