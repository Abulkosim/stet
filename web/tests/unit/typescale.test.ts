// Every font size the stylesheet sets is a step of the type scale in DESIGN.md's
// frontmatter (typography.*.fontSize). A new size needs a named role there first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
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

// The controls' library (src/lib/components/ui) sets sizes through Tailwind: the theme in
// src/lib/styles/ui.css names each one, and a class may use only those names.
test('the controls\' Tailwind theme has only steps of the type scale, and the controls use only its names', () => {
  const ui = readFileSync(new URL('../../src/lib/styles/ui.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const steps = new Map([...ui.matchAll(/--text-([a-z-]+):\s*([^;]+);/g)].filter((m) => !m[1].endsWith('-line-height')).map((m) => [m[1], norm(m[2])]));
  assert.ok(steps.size >= 4);
  assert.deepEqual([...steps].filter(([, v]) => !scale(design).has(v)), [], 'theme sizes missing from DESIGN.md');
  const used: string[] = [];
  const walk = (dir: URL) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const u = new URL(e.name + (e.isDirectory() ? '/' : ''), dir);
      if (e.isDirectory()) walk(u);
      else for (const m of readFileSync(u, 'utf8').matchAll(/tw:(?:[a-z-]+:)*text-([\w[\].()/-]+)/g)) used.push(m[1]);
    }
  };
  walk(new URL('../../src/lib/components/ui/', import.meta.url));
  const colours = new Set(['ground', 'ink', 'ink-2', 'ink-3', 'rule', 'pencil', 'left', 'right', 'center', 'current']);
  const bad = used.filter((u) => !steps.has(u) && !colours.has(u.replace(/\/\d+$/, '')));
  assert.deepEqual([...new Set(bad)], [], 'sizes in the controls that are not named steps');
  // and Tailwind's default palette and sizes are not loaded
  assert.doesNotMatch(ui, /@import\s+["']tailwindcss["']|tailwindcss\/theme\.css|tailwindcss\/preflight/);
});
