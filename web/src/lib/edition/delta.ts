// The delta sentence as parts to render: plain words, struck words, inserted words,
// and words that stand. Each part keeps exactly the characters the edition gives it.

import type { Delta } from '$shared/edition.ts';
import { inline, type Inline } from './format.ts';

export interface DeltaPart {
  tag: 'text' | 'del' | 'ins' | 'keep';
  /**
   * Spoken before the words, hidden on screen. Only a change that has two states
   * is labelled ("was", "now"); an addition reads as the plain sentence it is.
   */
  label: string;
  runs: Inline[];
  /** del: whitespace follows the struck words, so the loop needs less room of its own */
  spaced?: boolean;
  /** del: a full stop or comma follows: it sits low, under the loop, with no gap before it */
  tight?: boolean;
}

export function deltaParts(delta: Delta): DeltaPart[] {
  const segs = delta.segments;
  return segs.map((g, i) => {
    if (g.t === 'del') {
      const next = segs[i + 1]?.s ?? '';
      const label = delta.kind === 'removed' ? 'removed: ' : 'was: ';
      return { tag: 'del', label, runs: inline(g.s), spaced: /\s$/.test(g.s) || /^\s/.test(next), tight: !/\s$/.test(g.s) && /^[.,]/.test(next) };
    }
    if (g.t === 'ins') return { tag: 'ins', label: delta.kind === 'changed' ? 'now: ' : '', runs: inline(g.s) };
    if (g.t === 'keep') return { tag: 'keep', label: '', runs: inline(g.s) };
    return { tag: 'text', label: '', runs: inline(g.s) };
  });
}

/** What a screen reader hears: the labels and both states, in order. */
export function spoken(parts: DeltaPart[]): string {
  return parts
    .map((p) => (p.label ? ` ${p.label}` : '') + p.runs.map((r) => r.s).join(''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}
