import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkFrom } from '../../src/lib/share.ts';

const q = (o: Record<string, string>) => new URLSearchParams(o);

test('the url parameter, when it is a public web address', () => {
  assert.deepEqual(linkFrom(q({ url: 'https://simonwillison.net/2026/Dec/5/notes/' })).url, 'https://simonwillison.net/2026/Dec/5/notes/');
});

test('Android puts the link in the text, after the title', () => {
  assert.equal(linkFrom(q({ text: 'Read this: https://www.latent.space/p/ainews-dec-5.' })).url, 'https://www.latent.space/p/ainews-dec-5');
  assert.equal(linkFrom(q({ title: 'A post', text: 'https://x.com/karpathy/status/1997731268969304070' })).url, 'https://x.com/karpathy/status/1997731268969304070');
});

test('anything else is refused and only shown, cut short', () => {
  for (const bad of ['javascript:alert(1)', 'http://localhost:5310/api/owner', 'http://192.168.1.1/', 'file:///etc/passwd', 'https://user:pw@example.org/', 'not a link']) {
    assert.equal(linkFrom(q({ url: bad })).url, null, bad);
  }
  assert.equal(linkFrom(q({})).url, null);
  assert.equal(linkFrom(q({ url: '<img src=x onerror=alert(1)>' })).given, '<img src=x onerror=alert(1)>');
});
