import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkFrom } from '../../src/lib/share.ts';

const q = (o: Record<string, string>) => new URLSearchParams(o);

test('the url parameter, when it is a public web address', () => {
  assert.deepEqual(linkFrom(q({ url: 'https://simonwillison.net/2026/Dec/5/notes/' })).url, 'https://simonwillison.net/2026/Dec/5/notes/');
});

test('Android puts the link in the text, with the title apart', () => {
  assert.equal(linkFrom(q({ title: 'A post', text: 'https://x.com/karpathy/status/1997731268969304070' })).url, 'https://x.com/karpathy/status/1997731268969304070');
  assert.equal(linkFrom(q({ title: 'A post', text: ' https://x.com/karpathy/status/1997731268969304070 ' })).url, 'https://x.com/karpathy/status/1997731268969304070');
});

test('review 4, F2: the parameter is one address or nothing; no link is mined out of junk', () => {
  assert.equal(linkFrom(q({ url: 'javascript:alert(1)//https://a.org' })).url, null);
  assert.equal(linkFrom(q({ url: 'javascript:alert(1)//https://a.org', text: 'https://b.org/' })).url, null, 'a url that is given and bad is not passed over for the text');
  assert.equal(linkFrom(q({ text: 'Read this: https://www.latent.space/p/ainews-dec-5.' })).url, null);
  assert.equal(linkFrom(q({ title: 'https://a.org/' })).url, null, 'the title is never the link');
  assert.equal(linkFrom(q({ text: 'https://a.org/ https://b.org/' })).url, null);
});

test('anything else is refused and only shown, cut short', () => {
  for (const bad of ['javascript:alert(1)', 'http://localhost:5310/api/owner', 'http://192.168.1.1/', 'file:///etc/passwd', 'https://user:pw@example.org/', 'not a link']) {
    assert.equal(linkFrom(q({ url: bad })).url, null, bad);
  }
  assert.equal(linkFrom(q({})).url, null);
  assert.equal(linkFrom(q({ url: '<img src=x onerror=alert(1)>' })).given, '<img src=x onerror=alert(1)>');
});

test('review 4, finding 7: opening /share on a keyed device, from the address bar, writes nothing', async () => {
  const { mkdtempSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const data = mkdtempSync(join(tmpdir(), 'stet-share-'));
  const KEY = 'share-test-key-not-a-secret-5521';
  Object.assign(process.env, { STET_DATA_DIR: data, STET_OWNER_KEY: KEY });
  const { newSession } = await import('../../src/lib/server/sessions.ts');
  const { shareLoad } = await import('../../src/lib/server/handlers/share.ts');
  const id = await newSession({ data }, KEY);
  const headers: Record<string, string> = {};
  const r = shareLoad({
    url: new URL('http://127.0.0.1:5311/share?url=https%3A%2F%2Fexample.org%2Farticle&title=%3Cb%3EAn%20article%3C%2Fb%3E'),
    cookies: { get: (n: string) => (n === 'stet_owner' ? id : undefined) } as never,
    setHeaders: (h: Record<string, string>) => void Object.assign(headers, h),
  });
  assert.equal(r.owner, 'ok');
  assert.equal(r.sent, null);
  assert.equal(r.link, 'https://example.org/article');
  assert.equal(r.title, '<b>An article</b>', 'the title as text, to be shown as text');
  assert.equal(existsSync(join(data, 'reader/links.jsonl')), false, 'nothing appended');
  assert.equal(headers['cache-control'], 'private, no-store');
  rmSync(data, { recursive: true });
});
