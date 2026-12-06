import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkFrom, titleFrom } from '../../src/lib/share.ts';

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

test('D: a whole http(s) address, starting with its scheme, and the page gets the parsed href', () => {
  assert.equal(linkFrom(q({ url: 'https:example.org/read' })).url, null, 'not a whole address: on an https page it would be a path on Stet');
  assert.equal(linkFrom(q({ url: 'https:/example.org/read' })).url, null);
  assert.equal(linkFrom(q({ url: 'HTTPS://Example.ORG/a' })).url, 'https://example.org/a', 'the parsed href');
  assert.equal(linkFrom(q({ url: 'https://example.org' })).url, 'https://example.org/');
  assert.equal(linkFrom(q({ text: 'http:example.org' })).url, null);
});

test('D: an empty url parameter is nothing; it never falls through to the text', () => {
  assert.equal(linkFrom(q({ url: '', text: 'https://b.org/' })).url, null);
  assert.equal(linkFrom(q({ url: '   ', text: 'https://b.org/' })).url, null);
  assert.equal(linkFrom(new URLSearchParams('text=https%3A%2F%2Fb.org%2F')).url, 'https://b.org/', 'no url at all: the text');
});

test('D: a shared title is plain text with any tags taken out; an empty one is no title', () => {
  assert.equal(titleFrom(q({ title: '<b>The state of open models</b>' })), 'The state of open models');
  assert.equal(titleFrom(q({ title: 'Less <than> more & <i>so</i>' })), 'Less more & so');
  assert.equal(titleFrom(q({ title: 'A < B and C > D' })), 'A < B and C > D', 'a lone bracket is text, not a tag');
  assert.equal(titleFrom(q({ title: '<script>alert(1)</script>' })), 'alert(1)');
  assert.equal(titleFrom(q({ title: '  <br>  ' })), null);
  assert.equal(titleFrom(q({})), null);
  assert.equal(titleFrom(q({ title: 'x'.repeat(400) }))!.length, 300);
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
  // signed in two hours ago: e7acb82 would have noted the use, writing on a GET
  const id = await newSession({ data }, KEY, new Date(Date.now() - 2 * 3_600_000));
  const sessionsBefore = (await import('node:fs')).readFileSync(join(data, 'reader/sessions.json'), 'utf8');
  const headers: Record<string, string> = {};
  const r = shareLoad({
    url: new URL('http://127.0.0.1:5311/share?url=https%3A%2F%2Fexample.org%2Farticle&title=%3Cb%3EAn%20article%3C%2Fb%3E'),
    cookies: { get: (n: string) => (n === 'stet_owner' ? id : undefined) } as never,
    setHeaders: (h: Record<string, string>) => void Object.assign(headers, h),
  });
  assert.equal(r.owner, 'ok');
  assert.equal(r.sent, null);
  assert.equal(r.link, 'https://example.org/article');
  assert.equal(r.title, 'An article', 'the title as plain text, its tags taken out');
  const { readdirSync, readFileSync } = await import('node:fs');
  assert.equal(existsSync(join(data, 'reader/links.jsonl')), false, 'nothing appended');
  assert.deepEqual(readdirSync(join(data, 'reader')), ['sessions.json'], 'and nothing else made (Codex app-5 on finding 7)');
  assert.equal(readFileSync(join(data, 'reader/sessions.json'), 'utf8'), sessionsBefore, 'the session was checked, not written');
  assert.equal(headers['cache-control'], 'private, no-store');
  rmSync(data, { recursive: true });
});

test('N16: the bookmarklet and Shortcut address are made from the origin the server matched, never location.origin', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../src/routes/settings/+page.svelte', import.meta.url), 'utf8');
  assert.match(src, /const origin = \$derived\(view\.origin\)/);
  assert.doesNotMatch(src, /origin = location\.origin/);
});

test('D P3 11: an address is checked in the form it is sent in, against the inbox\'s own limit, before Send is offered', async () => {
  const { linkFrom } = await import('../../src/lib/share.ts');
  const { linkProblem } = await import('../../src/lib/settings/model.ts');
  const long = `https://example.org/${'語'.repeat(300)}`;
  assert.ok(long.length < 2000 && new URL(long).href.length > 2000);
  const r = linkFrom(new URLSearchParams({ url: long }));
  assert.equal(r.url, null, 'not offered: the inbox would refuse its href');
  assert.match(linkProblem(long) ?? '', /longer than 2,000/);
});

test('app-7 8: the native form leaves the optional title out when, encoded, it would pass the limit', async () => {
  const { formFields, NATIVE_FORM_LIMIT } = await import('../../src/lib/share.ts');
  const url = `https://example.org/${'a'.repeat(1480)}`;
  const long = '語'.repeat(300);
  const f = formFields(url, long, 'inst-1');
  assert.equal(f.title, undefined, 'the title is left out');
  assert.equal(f.url, url);
  assert.ok(new URLSearchParams(f as Record<string, string>).toString().length <= NATIVE_FORM_LIMIT);
  assert.equal(formFields(url, 'A short title', 'inst-1').title, 'A short title', 'a title that fits is kept');
});

test('app-7 8: a refusal that comes back with no link still says why', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../../src/routes/share/+page.svelte', import.meta.url), 'utf8');
  const empty = src.slice(src.indexOf('{#if !link}'), src.indexOf('{:else}\n\t\t<div class="share-page">'));
  assert.match(empty, /came0/, 'the empty page reads what came back');
});
