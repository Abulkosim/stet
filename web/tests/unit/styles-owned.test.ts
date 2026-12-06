// Review 4, F9: the owner-key form on /share was drawn by settings.css, which /share does
// not load, so it fell to the body's type. A page or component may use a class only when
// its rule is in app.css (every page), in a stylesheet the file itself imports, or in its
// own <style>; a class with no rule anywhere is a hook and is fine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const src = fileURLToPath(new URL('../../src/', import.meta.url));
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const defined = (css: string) => new Set([...strip(css).matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]));
const app = defined(readFileSync(join(src, 'app.css'), 'utf8'));

const sheets = new Map<string, Set<string>>();
for (const f of readdirSync(join(src, 'lib/styles'))) if (f.endsWith('.css')) sheets.set(f, defined(readFileSync(join(src, 'lib/styles', f), 'utf8')));
const anywhere = new Set([...sheets.values()].flatMap((s) => [...s]));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'ui' ? [] : files(join(dir, e.name))) : e.name.endsWith('.svelte') ? [join(dir, e.name)] : []));
}

test('no page or component leans on a stylesheet it does not load', () => {
  const wrong: string[] = [];
  for (const f of files(src)) {
    const text = readFileSync(f, 'utf8');
    const own = new Set<string>();
    for (const m of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) for (const c of defined(m[1])) own.add(c);
    for (const m of text.matchAll(/import\s+'\$lib\/styles\/([\w.-]+\.css)'/g)) for (const c of sheets.get(m[1]) ?? []) own.add(c);
    const markup = text.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
    for (const m of markup.matchAll(/\bclass="([^"]*)"/g)) {
      const fixed = m[1].replace(/\{[^}]*\}/g, ' ');
      for (const c of fixed.split(/\s+/).filter(Boolean)) {
        if (c.startsWith('tw:') || app.has(c) || own.has(c)) continue;
        if (anywhere.has(c)) wrong.push(`${f.slice(src.length)}: .${c}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});
