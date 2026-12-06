// The stylesheet's selectors that reach into running text. A descendant selector that
// ends on a bare `span`, `a` or `p` also matches every such element nested deeper, the
// way `.sources span` once matched the name inside each source link and set it on top
// of itself (review N1). Each one is listed here with the reason it cannot match more
// than it means to; anything new must use a child combinator or a class, or be added
// here with its reason.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../src/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const ALLOWED: Record<string, string> = {
  '.tabs a': 'the navigation holds its two links and nothing else',
  '.sources a': 'every link in the list of sources is a source link',
  '.more-body p': 'every paragraph of an opened story, the quotation included, is running text',
  '.more-body blockquote p': 'the quotation is one paragraph',
  '.trim-head a': 'the title line of a cut item holds its one link',
};

/** Every selector in the file, with @-rules and keyframe steps left out. */
function selectors(): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{/g)) {
    const head = m[1].trim();
    if (!head || head.startsWith('@') || /^(from|to|\d+%)(\s*,\s*(from|to|\d+%))*$/.test(head)) continue;
    let depth = 0;
    let cur = '';
    for (const c of head) {
      if (c === '(') depth++;
      if (c === ')') depth--;
      if (c === ',' && depth === 0) {
        out.push(cur.trim());
        cur = '';
      } else cur += c;
    }
    out.push(cur.trim());
  }
  return out.map((s) => s.replace(/\s+/g, ' '));
}

/** The selector without pseudo-classes and attribute tests, for matching the allowed list. */
const bare = (s: string) => s.replace(/::?[\w-]+(\([^)]*\))?/g, '').replace(/\[[^\]]*\]/g, '').trim();

test('no descendant selector ends on a bare span, a or p unless it is known to be safe', () => {
  const found = new Set<string>();
  for (const sel of selectors()) {
    // the last compound and the combinator before it
    const m = /(^|[\s>+~])\s*((?:span|a|p)(?![\w-])(?:\[[^\]]*\]|::?[\w-]+(?:\([^)]*\))?)*)$/.exec(sel);
    if (!m) continue;
    const before = sel.slice(0, m.index + m[1].length);
    if (!before.trim()) continue; // the element alone
    if (/[>+~]\s*$/.test(before)) continue; // a child or a sibling: as narrow as it says
    found.add(bare(sel));
  }
  const unknown = [...found].filter((s) => !(s in ALLOWED));
  assert.deepEqual(unknown, [], `descendant selectors that may match more than they mean: ${unknown.join(', ')}`);
});
