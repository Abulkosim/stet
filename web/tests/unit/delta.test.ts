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
  // the space before the insert is its room (review N9)
  assert.deepEqual(parts.map((p) => p.tag), ['text', 'del', 'room', 'ins', 'text']);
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
  assert.deepEqual(added.map((p) => p.tag), ['text', 'room', 'ins', 'text']);
  assert.equal(added[2].label, '');
  assert.equal(spoken(added), 'X now supports y.');
  assert.deepEqual(added[2].runs, [{ code: false, s: 'now supports ' }, { code: true, s: 'y', nb: true }]);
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

// ------------------------------------------------------------------ a struck phrase is always gone

import { fragmentProblems } from '../fragment.ts';

const kinds: { stories: Record<string, Edition['stories'][number]['delta']> } = JSON.parse(readFileSync(new URL('../fixtures/kinds.json', import.meta.url), 'utf8'));

test('every delta in the fixtures reads whole with its struck words gone: a full sentence, not a fragment', () => {
  const all = [...fixture.stories.map((s) => [s.id, s.delta] as const), ...Object.entries(kinds.stories)];
  assert.ok(Object.values(kinds.stories).some((d) => d.kind === 'removed'), 'the kinds fixture has a removal');
  assert.ok(Object.values(kinds.stories).some((d) => d.kind === 'stands'), 'the kinds fixture has words that stand');
  for (const [id, d] of all) {
    assert.deepEqual(fragmentProblems(d), [], id);
    assert.match(deltaText(d), /\.$/, id);
  }
});

test('the fragment check catches what the review found', () => {
  // "Codex CLI 0.174.0 drops ." once the old cloud prompt is struck
  assert.ok(fragmentProblems({ kind: 'removed', segments: [{ t: 'text', s: 'Codex CLI 0.174.0 drops ' }, { t: 'del', s: 'the old cloud prompt' }, { t: 'text', s: '.' }] }).length > 0);
  assert.ok(fragmentProblems({ kind: 'removed', segments: [{ t: 'text', s: 'Codex CLI 0.174.0 moves to ' }, { t: 'del', s: 'the old flow' }] }).length > 0);
  assert.deepEqual(fragmentProblems({ kind: 'removed', segments: [{ t: 'text', s: 'Codex CLI 0.174.0 applies your approval settings to `codex exec`' }, { t: 'del', s: ', except in new chats' }, { t: 'text', s: '.' }] }), []);
});

test('an insert right after a struck phrase gets its room from the space between them, not a margin (review 3, R5)', () => {
  const parts = deltaParts({
    kind: 'changed',
    segments: [
      { t: 'text', s: "Anthropic and OpenAI's systems migration " },
      { t: 'del', s: 'is several years out ' },
      { t: 'ins', s: 'moves to the first half of 2027' },
      { t: 'text', s: '.' },
    ],
  } as never);
  assert.deepEqual(parts.map((p) => p.tag), ['text', 'del', 'room', 'ins', 'text']);
  assert.equal(parts[1].runs.map((r) => r.s).join(''), 'is several years out');
  assert.equal(parts[1].spaced, true);
  // every character is still there, in order
  assert.equal(parts.map((p) => p.runs.map((r) => r.s).join('')).join(''), "Anthropic and OpenAI's systems migration is several years out moves to the first half of 2027.");
});
