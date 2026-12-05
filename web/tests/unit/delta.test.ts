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
  assert.equal(parts[3].label, ' now: ');
  assert.equal(spoken(parts), 'Gemini API was: invalidates the cache now: keeps earlier turns cached.');
});

test('added and removed deltas say so to a screen reader', () => {
  const added = deltaParts({ kind: 'added', segments: [{ t: 'text', s: 'X adds ' }, { t: 'ins', s: '`y`' }] });
  assert.equal(added[1].label, ' new: ');
  assert.deepEqual(added[1].runs, [{ code: true, s: 'y', nb: true }]);
  const removed = deltaParts({ kind: 'removed', segments: [{ t: 'text', s: 'X drops ' }, { t: 'del', s: 'y' }] });
  assert.equal(removed[1].label, 'removed: ');
});

test('words that stand render as plain text, with no mark', () => {
  const parts = deltaParts({ kind: 'stands', segments: [{ t: 'keep', s: 'Nothing changed' }] });
  assert.deepEqual(parts, [{ tag: 'text', label: '', runs: [{ code: false, s: 'Nothing changed' }] }]);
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
