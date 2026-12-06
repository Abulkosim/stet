import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deltaParts, spoken } from '../../src/lib/edition/delta.ts';
import { deltaText, validateEdition, type Edition } from '../../../shared/edition.ts';

const fixture: Edition = JSON.parse(readFileSync(new URL('../fixtures/edition.json', import.meta.url), 'utf8'));

test('a changed delta renders text, a labelled strike and a labelled insert', () => {
  const parts = deltaParts({
    kind: 'changed',
    segments: [
      { t: 'text', s: 'Gemini API ' },
      { t: 'del', s: 'invalidates the cache' },
      { t: 'text', s: ' ' },
      { t: 'ins', s: 'keeps earlier turns cached' },
      { t: 'text', s: '.' },
    ],
  });
  assert.deepEqual(parts.map((p) => p.tag), ['text', 'del', 'text', 'ins', 'text']);
  assert.equal(parts[1].label, 'was: ');
  assert.equal(parts[1].spaced, true);
  assert.equal(parts[3].label, 'now: ');
  assert.equal(spoken(parts), 'Gemini API was: invalidates the cache now: keeps earlier turns cached.');
});

test('struck words with no space after them are marked, so the loop gets its own room', () => {
  const parts = deltaParts({ kind: 'changed', segments: [{ t: 'text', s: 'moved to ' }, { t: 'del', s: 'several years out' }, { t: 'ins', s: 'the first half of 2027' }] });
  assert.equal(parts[1].spaced, false);
  // and a screen reader still hears two words, not "outnow"
  assert.equal(spoken(parts), 'moved to was: several years out now: the first half of 2027');
});

test('an addition reads as its plain sentence; a removal says so', () => {
  const added = deltaParts({ kind: 'added', segments: [{ t: 'text', s: 'X ' }, { t: 'ins', s: 'now supports `y`' }, { t: 'text', s: '.' }] });
  assert.equal(added[1].label, '');
  assert.equal(spoken(added), 'X now supports y.');
  assert.deepEqual(added[1].runs, [{ code: false, s: 'now supports ' }, { code: true, s: 'y', nb: true }]);
  const removed = deltaParts({ kind: 'removed', segments: [{ t: 'text', s: 'X drops ' }, { t: 'del', s: 'y' }] });
  assert.equal(removed[1].label, 'removed: ');
});

test('words that stand are their own part, for the stet dots', () => {
  const parts = deltaParts({ kind: 'stands', segments: [{ t: 'text', s: 'The limit ' }, { t: 'keep', s: 'stays at 200k tokens' }] });
  assert.deepEqual(parts.map((p) => p.tag), ['text', 'keep']);
  assert.equal(spoken(parts), 'The limit stays at 200k tokens');
});

test('no insertion in the fixture sits mid-phrase: each starts at a word boundary (amendment 8)', () => {
  for (const s of fixture.stories) {
    const i = s.delta.segments.findIndex((g) => g.t === 'ins');
    if (i < 0) continue;
    const before = s.delta.segments[i - 1]?.s ?? '';
    assert.match(before, /\s$/, `${s.id}: the insert follows a space`);
  }
});

test('rendering keeps every character of the edition, spaces included', () => {
  for (const s of fixture.stories) {
    const rendered = deltaParts(s.delta).map((p) => p.runs.map((r) => (r.code ? '`' + r.s + '`' : r.s)).join('')).join('');
    assert.equal(rendered, s.delta.segments.map((g) => g.s).join(''), s.id);
  }
});

test('the fixture is valid and every delta names its subject first (amendment 1)', () => {
  assert.deepEqual(validateEdition(fixture), []);
  const subjects: Record<string, string> = {
    'openai-anthropic-cryptography': 'OpenAI and Anthropic',
    'claude-code-2-1-337': 'Claude Code',
    'gemini-mid-conversation-instructions': 'Gemini API',
    'codex-cli-0-174-0': 'Codex CLI',
    'qwen4-35b-a3b': 'Alibaba',
    'ai-sdk-7-1': 'AI SDK',
  };
  for (const s of fixture.stories) {
    const first = s.delta.segments.findIndex((g) => g.t === 'del' || g.t === 'ins');
    const before = s.delta.segments.slice(0, first).map((g) => g.s).join('');
    assert.ok(before.includes(subjects[s.id]), `${s.id}: "${before}"`);
    // read without the struck words, the sentence still ends as a sentence
    assert.match(deltaText(s.delta), /\.$/, s.id);
  }
});

test('a full stop or comma right after a struck phrase is set tight under its loop', () => {
  const p = deltaParts({ kind: 'removed', segments: [{ t: 'text', s: 'Codex drops ' }, { t: 'del', s: 'the old prompt' }, { t: 'text', s: '.' }] });
  assert.equal(p[1].tight, true);
  const q = deltaParts({ kind: 'removed', segments: [{ t: 'text', s: 'Codex drops ' }, { t: 'del', s: 'the old prompt' }, { t: 'text', s: ' for good.' }] });
  assert.equal(q[1].tight, false);
});
