// app-7 6: what the pages say, checked in their source while the build is held for review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const settings = readFileSync(new URL('../../src/routes/settings/+page.svelte', import.meta.url), 'utf8');

test('app-7 6: the unreadable-settings notice says only what the app knows, with the path, and nothing of what the next edition uses', () => {
  const notice = settings.slice(settings.indexOf('class="notice set-unreadable"'), settings.indexOf('</div>', settings.indexOf('class="notice set-unreadable"')));
  assert.match(notice, /Stet's app could not read this file/);
  assert.match(notice, /view\.settingsFile/);
  assert.doesNotMatch(notice, /next edition/);
});

const src = (f: string) => readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8');

test('app-7 11: Escape on a select\'s stand-in cancels an open still on its way', () => {
  const light = src('lib/components/ui/select/select-trigger-light.svelte');
  assert.match(light, /e\.key === 'Escape'[\s\S]{0,200}oncancel/, 'the stand-in says Escape');
  const page = src('routes/settings/+page.svelte');
  for (const k of ['depth', 'kind']) assert.match(page, new RegExp(`oncancel=\\{\\(\\) => \\(want\\.${k} = false\\)\\}`), `the page forgets the press on ${k}`);
});

test('app-7 11: the offline hint is set on a confirmed sign-in from any page, and cleared on a confirmed sign-out here', () => {
  const key = src('lib/components/OwnerKey.svelte');
  assert.match(key, /body\?\.ok === true[\s\S]{0,120}noteOwner\('ok'\)/, 'the key form notes a confirmed sign-in, on Settings and on /share alike');
  const share = src('routes/share/+page.svelte');
  assert.match(share, /keyCame === 'ok'[\s\S]{0,80}noteOwner\('ok'\)/, 'a sign-in made without JavaScript, back on /share');
  const page = src('routes/settings/+page.svelte');
  assert.match(page, /ok && \(which === 'this' \|\| which === 'all'\)[\s\S]{0,40}noteOwner\('none'\)/, 'a confirmed sign-out of this device clears it');
});
