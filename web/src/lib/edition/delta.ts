// The delta sentence as parts to render: plain words, struck words, inserted words.
// Each marked part carries the label a screen reader hears before it.

import type { Delta } from '$shared/edition.ts';
import { inline, type Inline } from './format.ts';

export interface DeltaPart {
  tag: 'text' | 'del' | 'ins';
  /** spoken before the words, hidden on screen */
  label: string;
  runs: Inline[];
}

export function deltaParts(delta: Delta): DeltaPart[] {
  // leading space: the edition may put no space between the struck and inserted words
  const insLabel = delta.kind === 'added' ? ' new: ' : ' now: ';
  const delLabel = delta.kind === 'removed' ? 'removed: ' : 'was: ';
  return delta.segments.map((g) => {
    if (g.t === 'del') return { tag: 'del', label: delLabel, runs: inline(g.s) };
    if (g.t === 'ins') return { tag: 'ins', label: insLabel, runs: inline(g.s) };
    // "keep" (a delta of kind "stands") reads as plain words: the review moved the stet
    // dots off headlines, so words that stand carry no mark of their own.
    return { tag: 'text', label: '', runs: inline(g.s) };
  });
}

/** What a screen reader hears: the labels and both states, in order. */
export function spoken(parts: DeltaPart[]): string {
  return parts.map((p) => p.label + p.runs.map((r) => r.s).join('')).join('').replace(/\s+/g, ' ').trim();
}
