// Every stylesheet the app ships, for the tests that read CSS.
import { readFileSync, readdirSync } from 'node:fs';

/** app.css, the stylesheets under src/lib/styles, and every component's own <style> block. */
export function allCss(): string {
  const root = new URL('../../src/', import.meta.url);
  const out = [readFileSync(new URL('app.css', root), 'utf8')];
  const walk = (dir: URL) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const u = new URL(e.name + (e.isDirectory() ? '/' : ''), dir);
      if (e.isDirectory()) walk(u);
      else if (e.name.endsWith('.css') && !dir.href.endsWith('/src/')) out.push(readFileSync(u, 'utf8'));
      else if (e.name.endsWith('.svelte')) for (const m of readFileSync(u, 'utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) out.push(m[1]);
    }
  };
  walk(root);
  return out.join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
}
