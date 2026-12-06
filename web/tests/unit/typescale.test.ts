// Every font size the stylesheet sets is a step of the type scale in DESIGN.md's
// frontmatter (typography.*.fontSize). A new size needs a named role there first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allCss } from './stylesheets.ts';

const css = allCss();

const design = readFileSync(new URL('../../../DESIGN.md', import.meta.url), 'utf8');

const norm = (s: string) => s.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');

export function scale(md: string): Set<string> {
  const front = md.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
  const typo = front.match(/^typography:\n((?: {2,}.*\n?)*)/m)?.[1] ?? '';
  return new Set([...typo.matchAll(/fontSize:\s*(.+)/g)].map((m) => norm(m[1])));
}

export function sizes(sheet: string): Map<string, number> {
  const out = new Map<string, number>();
  const add = (s: string) => {
    const v = norm(s);
    if (['inherit', 'initial', 'unset'].includes(v)) return;
    out.set(v, (out.get(v) ?? 0) + 1);
  };
  for (const m of sheet.matchAll(/font-size:\s*([^;}]+)/g)) add(m[1]);
  // the shorthand: [style] [weight] size[/line-height] family
  for (const m of sheet.matchAll(/(?<![-\w])font:\s*([^;}]+)/g)) {
    const v = m[1].replace(/\s*\/\s*/g, '/');
    const size = v.match(/(?:^|\s)((?:calc|min|max|clamp)\([^)]*(?:\([^)]*\)[^)]*)*\)|[\d.]+(?:px|rem|em|%))(?=\/|\s)/)?.[1];
    if (size) add(size);
  }
  return out;
}

test('the type scale in DESIGN.md is read', () => {
  assert.ok(scale(design).size >= 8);
  assert.ok(sizes(css).size >= 5);
});

const missing = [...sizes(css)].filter(([s]) => !scale(design).has(s));
test(
  'every font size in the stylesheets (app.css, src/lib/styles, component styles) is a step of the type scale in DESIGN.md',
  () => {
    assert.deepEqual(missing.map(([s, n]) => `${s} (${n}x)`), [], 'sizes missing from DESIGN.md');
  },
);
