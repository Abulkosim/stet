// A struck phrase is always gone (shared/edition.ts): read without its `del` segment,
// every delta must be a whole sentence. This finds the ways it is not: no full stop at
// the end, a space left before punctuation, or a word left waiting for what was struck
// ("drops ." or "to the ."). Used by the unit tests on the fixtures and by the walk on
// the pipeline's edition.

import { deltaText, type Delta } from '../../shared/edition.ts';

// words that cannot end a clause: articles, prepositions, conjunctions, auxiliaries,
// possessives, and the verbs a delta line uses that need an object
const DANGLING = new Set(
  (
    'a an the to of for from with without by in on at into onto over under about than as and or but nor ' +
    'is are was were be been being has have had can could will would should may might must does do did ' +
    'its their your our his her my this these those that which who whose ' +
    'drops adds removes makes keeps supports gets sets uses lets moves replaces requires allows starts opens ' +
    'ships brings takes gives turns now no not only also'
  ).split(' '),
);

/** What is wrong with the sentence a reader is left with once the struck words are gone; empty when it is whole. */
export function fragmentProblems(d: Delta): string[] {
  const out: string[] = [];
  const text = deltaText(d);
  if (!/[.!?]$/.test(text)) out.push(`does not end in a full stop: "${text}"`);
  if (/\s[.,;:!?]/.test(text)) out.push(`a space is left before punctuation: "${text}"`);
  if (text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length < 4) out.push(`too short to be a sentence: "${text}"`);
  d.segments.forEach((g, i) => {
    if (g.t !== 'del') return;
    const before = d.segments.slice(0, i).filter((x) => x.t !== 'del').map((x) => x.s).join('');
    const after = d.segments.slice(i + 1).filter((x) => x.t !== 'del').map((x) => x.s).join('');
    // the struck words left a gap the sentence goes on over: the word before must close
    // its clause when what follows is punctuation or the end
    if (/^\s*([.,;:!?]|$)/.test(after)) {
      const last = /([\p{L}\p{N}'’`-]+)\W*$/u.exec(before)?.[1]?.toLowerCase().replace(/`/g, '') ?? '';
      if (DANGLING.has(last)) out.push(`"${last}" is left waiting for the struck words: "${text}"`);
    }
    if (/\S$/.test(before) && /^\S/.test(after) && !/^[.,;:!?)]/.test(after)) out.push(`two words run together where the strike was: "${text}"`);
  });
  return out;
}
