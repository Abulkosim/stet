// A saved item is shown whole only if it passes the edition validator.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkedStory, checkedTrim } from '../../src/lib/save/check.ts';
import type { Edition } from '../../../shared/edition.ts';

const fixture: Edition = JSON.parse(readFileSync(new URL('../fixtures/edition.json', import.meta.url), 'utf8'));

// as the page holds it: without reading time and source kinds (see slim in source.server.ts)
const slimmed = (s: Edition['stories'][number]) => {
  const { readMinutes: _r, ...rest } = s;
  const src = ({ kind: _k, ...x }: { kind?: unknown }) => x;
  return { ...rest, primary: src(rest.primary), alsoIn: rest.alsoIn.map(src) };
};

test('a whole saved story passes', () => {
  for (const s of fixture.stories) assert.ok(checkedStory(slimmed(s)), s.id);
});

test('a saved story with a malformed discussion or quote is not shown whole', () => {
  const s = slimmed(fixture.stories.find((x) => x.discussion)!);
  assert.equal(checkedStory({ ...s, discussion: { points: null, comments: 3, url: 'https://x.y/z' } }), null);
  assert.equal(checkedStory({ ...s, quote: 'a string' }), null);
  assert.equal(checkedStory({ ...s, primary: { ...s.primary, published: 'yesterday' } }), null);
  assert.equal(checkedStory(null), null);
});

test('a saved cut item passes only whole', () => {
  const { kind: _k, published: _p, ...t } = fixture.trims[0];
  assert.ok(checkedTrim(t));
  assert.equal(checkedTrim({ ...t, why: 42 }), null);
  assert.equal(checkedTrim('x'), null);
});
