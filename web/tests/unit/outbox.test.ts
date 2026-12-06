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
  box.bind('https://a.org/elsewhere', 'inst000000000002', 'inst000000000001');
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

test('D P2 5: the outbox is keyed by installation and address: the same address kept for two Stets is two entries', () => {
  const box = new Outbox(store());
  assert.equal(box.keep('https://a.org/x', 'inst000000000001'), 'kept');
  assert.equal(box.keep('https://a.org/x', 'inst000000000002'), 'kept');
  assert.deepEqual(box.list().map((k) => [k.url, k.installation]), [['https://a.org/x', 'inst000000000001'], ['https://a.org/x', 'inst000000000002']]);
  assert.equal(box.drop('https://a.org/x', 'inst000000000001'), true);
  assert.deepEqual(box.list().map((k) => k.installation), ['inst000000000002'], 'the other Stet\'s entry stays');
});

test('D P2 6: drop and bind say whether storage changed; a flush says what happened to each entry', async () => {
  const s = store();
  const box = new Outbox(s);
  box.keep('https://a.org/1', 'inst000000000001');
  box.keep('https://a.org/2', null);
  assert.equal(box.drop('https://a.org/none', 'inst000000000001'), false, 'nothing there: nothing changed');
  assert.equal(box.bind('https://a.org/2', null, 'inst000000000001'), true);
  assert.equal(box.bind('https://a.org/2', null, 'inst000000000001'), false, 'already bound');
  // storage that stops taking writes: the link stays, and nothing says it went
  const stuck = new Outbox({ getItem: s.getItem, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => { throw new Error('denied'); } });
  assert.equal(stuck.drop('https://a.org/1', 'inst000000000001'), false);
  const r = await stuck.flush('inst000000000001', async () => ({ status: 'sent' }));
  assert.deepEqual(r.done.map((d) => [d.url, d.outcome, d.removed]), [['https://a.org/1', 'sent', false], ['https://a.org/2', 'sent', false]]);
  const ok = await box.flush('inst000000000001', async (k) => (k.url.endsWith('1') ? { status: 'sent' } : { status: 'refused', why: 'Not sent.' }));
  assert.deepEqual(ok.done.map((d) => [d.url, d.outcome, d.removed]), [['https://a.org/1', 'sent', true], ['https://a.org/2', 'refused', true]]);
});

test('D P2 6: replay drops a link only on Stet\'s own JSON refusal of that address', async () => {
  const { triedOf } = await import('../../src/lib/send.ts');
  const res = (body: unknown, status: number, type = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
  assert.equal((await triedOf(res('<html>Bad gateway</html>', 400, 'text/html'), 'inst000000000001')).status, 'later', 'a tunnel\'s 400 page');
  assert.equal((await triedOf(res({ error: 'nope' }, 400), 'inst000000000001')).status, 'later', 'not an address error');
  assert.equal((await triedOf(res({ error: 'not-parseable', message: 'x' }, 400), 'inst000000000001')).status, 'later');
  assert.equal((await triedOf(res({ error: 'too-long', field: 'url', message: 'That link is longer…' }, 400), 'inst000000000001')).status, 'refused');
  assert.equal((await triedOf(res({ error: 'private-address', field: 'url', message: 'x' }, 400), 'inst000000000001')).status, 'refused');
  assert.equal((await triedOf(res({ ok: true, installation: 'inst000000000001' }, 200), 'inst000000000001')).status, 'sent');
  assert.equal((await triedOf(res({ error: 'other-installation', installation: 'inst000000000002' }, 409), 'inst000000000001')).status, 'later');
});

function browser(answers: (url: string, init: RequestInit | undefined) => Response) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const ls = store();
  Object.assign(globalThis, {
    localStorage: ls,
    fetch: async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
      return answers(url, init);
    },
    location: { origin: 'http://127.0.0.1:5311' },
  });
  Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
  return { calls, ls };
}
const J = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

test('D P2 5: a foreground send carries the page\'s installation, and another Stet\'s acknowledgement is no acknowledgement', async () => {
  const { sendLink } = await import('../../src/lib/send.ts');
  const b = browser(() => J({ error: 'other-installation', installation: 'inst000000000002', message: 'x' }, 409));
  const r = await sendLink('https://a.org/fg', 'inst000000000001');
  assert.deepEqual(b.calls[0].body, { url: 'https://a.org/fg', installation: 'inst000000000001' });
  assert.equal(r.kind, 'refused');
  assert.match(r.said, /another Stet/);
  const c = browser(() => J({ ok: true, duplicate: false, installation: 'inst000000000002' }));
  assert.equal((await sendLink('https://a.org/fg', 'inst000000000001')).kind, 'refused', 'answered by another Stet');
  void c;
});

test('D P2 5: a stale page asks which Stet answers before sending a queued address; another one gets nothing', async () => {
  const { flushOutbox, outbox } = await import('../../src/lib/send.ts');
  const b = browser((url, init) => (init?.method === 'POST' ? J({ ok: true, installation: 'inst000000000002' }) : J({ installation: 'inst000000000002' })));
  outbox()!.keep('https://a.org/secret?q=1', 'inst000000000001');
  const r = await flushOutbox('inst000000000001');
  assert.equal(r?.stale, true);
  assert.equal(b.calls.filter((c) => c.method === 'POST').length, 0, 'the address never left the device');
  assert.equal(outbox()!.list().length, 1);
  // the same Stet: sent, with its installation
  const c = browser((url, init) => (init?.method === 'POST' ? J({ ok: true, installation: 'inst000000000001' }) : J({ installation: 'inst000000000001' })));
  outbox()!.keep('https://a.org/x', 'inst000000000001');
  const s = await flushOutbox('inst000000000001');
  assert.equal(s?.sent, 1);
  assert.deepEqual(c.calls.find((x) => x.method === 'POST')?.body, { url: 'https://a.org/x', installation: 'inst000000000001' });
});

test('app-7 7: /share speaks for the link it shows: A sent and B kept is not "B is sent"', async () => {
  const { ownResult } = await import('../../src/lib/send.ts');
  const r = { sent: 1, refused: [], ask: 1, done: [{ url: 'https://a.example.org/1', installation: 'i1', outcome: 'sent' as const, removed: true }] };
  assert.equal(ownResult(r, 'https://b.example.org/2', 'i1'), null, 'B has no result of its own: it is still waiting');
  assert.equal(ownResult(r, 'https://a.example.org/1', 'i1'), 'sent');
  assert.equal(ownResult(r, 'https://a.example.org/1', 'i2'), null, 'the same address for another Stet is another entry');
  const refused = { ...r, sent: 0, done: [{ url: 'https://b.example.org/2', installation: 'i1', outcome: 'refused' as const, removed: true, why: 'Not sent: not a public address.' }] };
  assert.deepEqual(ownResult(refused, 'https://b.example.org/2', 'i1'), { refused: 'Not sent: not a public address.' });
  // a sent entry storage would not let go of is not said to be sent
  assert.equal(ownResult({ ...r, done: [{ ...r.done[0], removed: false }] }, 'https://a.example.org/1', 'i1'), null);
  assert.equal(ownResult(null, 'https://a.example.org/1', 'i1'), null);
});
