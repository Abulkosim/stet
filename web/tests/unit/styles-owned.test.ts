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

test('G: the app has one button: every <button> is the ui Button, which loads no Tailwind', () => {
  const root = fileURLToPath(new URL('../../src', import.meta.url));
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.name.endsWith('.svelte')) files.push(join(d, e.name));
    }
  };
  walk(root);
  const native = files.filter((f) => !f.includes(join('ui', 'button')) && /<button[\s>]/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(native.map((f) => f.slice(root.length + 1)), []);
  const button = readFileSync(join(root, 'lib/components/ui/button/button.svelte'), 'utf8');
  assert.doesNotMatch(button, /tailwind|\btw:|import \{[^}]*\bcn\b/, 'Today and Saved use it: it must not bring Tailwind');
  for (const f of ['lib/components/SaveControl.svelte', 'lib/components/Cut.svelte', 'lib/components/Story.svelte'])
    assert.match(readFileSync(join(root, f), 'utf8'), /<Button\s+variant="bare"/, f);
});

test('N8: a stylesheet another page loads defines no bare class Today or Saved also uses', () => {
  // the files Today and Saved are made of: their pages, the layout, and what those import, all the way down
  const seen = new Set<string>();
  const visit = (f: string) => {
    if (seen.has(f)) return;
    seen.add(f);
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/from\s+'((?:\$lib|\.{1,2})\/[^']+\.svelte)'/g)) {
      const p = m[1].startsWith('$lib') ? join(src, 'lib', m[1].slice(5)) : join(dirname(f), m[1]);
      visit(p);
    }
  };
  for (const page of ['routes/+layout.svelte', 'routes/+page.svelte', 'routes/saved/+page.svelte']) visit(join(src, page));
  const reading = new Set<string>();
  for (const f of seen) {
    const markup = readFileSync(f, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
    for (const m of markup.matchAll(/\bclass="([^"]*)"/g)) for (const c of m[1].replace(/\{[^}]*\}/g, ' ').split(/\s+/).filter(Boolean)) reading.add(c);
    for (const m of markup.matchAll(/\bclass:([\w-]+)/g)) reading.add(m[1]);
    for (const m of markup.matchAll(/'([a-z][\w-]*)'/g)) reading.add(m[1]);
  }
  // the stylesheets only other pages load, and what the reading pages import themselves
  const theirs = new Set<string>();
  for (const f of seen) for (const m of readFileSync(f, 'utf8').matchAll(/import\s+'\$lib\/styles\/([\w.-]+\.css)'/g)) theirs.add(m[1]);
  const leaks: string[] = [];
  for (const [sheet] of sheets) {
    if (theirs.has(sheet)) continue;
    // a selector whose first compound is a bare class (not scoped under the page that loads the sheet)
    for (const rule of strip(readFileSync(join(src, 'lib/styles', sheet), 'utf8')).matchAll(/([^{}@]+)\{/g)) {
      for (const sel of rule[1].split(',').map((x) => x.trim()).filter(Boolean)) {
        // the selector's first class decides where it can match
        const first = /\.(-?[_a-zA-Z][\w-]*)/.exec(sel.replace(/^:root[^ ]*\s+/, ''));
        if (first && reading.has(first[1]) && !['settings', 'rest', 'share'].includes(first[1])) leaks.push(`${sheet}: ${sel}`);
      }
    }
  }
  assert.deepEqual([...new Set(leaks)], []);
});
