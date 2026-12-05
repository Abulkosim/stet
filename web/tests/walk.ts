// The walk: every state of the app, at 390 and 1280 wide, light and dark, on the built
// server. Takes a named screenshot of each into web/shots/ and fails on console errors,
// horizontal overflow, any layout shift, marks off their words, or small targets.
//
//   pnpm build && pnpm walk            all states
//   pnpm walk --only=today,saved       states whose name starts with these
//
// Uses the Chromium already in ~/.cache/ms-playwright (see browser.ts). One browser,
// one context at a time.

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launch } from './browser.ts';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(web, 'shots');
const PORT = Number(process.env.STET_WALK_PORT ?? 5312);
const BASE = `http://127.0.0.1:${PORT}`;
const only = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean);
const want = (name: string) => !only.length || only.some((o) => name.startsWith(o));

const WIDTHS = [390, 1280] as const;
const SCHEMES = ['light', 'dark'] as const;
type Scheme = (typeof SCHEMES)[number];

const failures: string[] = [];
const fail = (where: string, what: string) => {
  failures.push(`${where}: ${what}`);
  console.log(`  FAIL ${where}: ${what}`);
};
const metrics: Record<string, unknown> = {};

if (!existsSync(join(web, 'build/index.js'))) {
  console.error('No build. Run `pnpm build` first.');
  process.exit(1);
}
mkdirSync(shots, { recursive: true });

// ------------------------------------------------------------------ data folders, one per state

const fixture = JSON.parse(readFileSync(join(web, 'tests/fixtures/edition.json'), 'utf8'));
const tmp = mkdtempSync(join(tmpdir(), 'stet-walk-'));
function dataDir(name: string, files: Record<string, unknown>): string {
  const dir = join(tmp, name);
  mkdirSync(join(dir, 'editions'), { recursive: true });
  for (const [f, v] of Object.entries(files)) writeFileSync(join(dir, 'editions', f), typeof v === 'string' ? v : JSON.stringify(v));
  return dir;
}
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const fresh = { ...fixture, generatedAt: hoursAgo(1) };
const broken = structuredClone(fresh);
broken.stories[0].delta.segments = broken.stories[0].delta.segments.filter((g: { t: string }) => g.t !== 'del');
broken.counts.kept = 7;
const dirs = {
  fresh: dataDir('fresh', { 'latest.json': fresh }),
  stale: dataDir('stale', { 'latest.json': { ...fixture, generatedAt: hoursAgo(50) } }),
  none: dataDir('none', {}),
  invalid: dataDir('invalid', { 'latest.json': broken }),
  fallback: dataDir('fallback', { 'latest.json': broken, '2026-12-04.json': { ...fixture, date: '2026-12-04', generatedAt: hoursAgo(26) } }),
};
const realDir = resolve(web, '../data');
const hasReal = existsSync(join(realDir, 'editions/latest.json'));

// ------------------------------------------------------------------ server

let server: ChildProcess | null = null;
async function serve(dataDirPath: string) {
  await stop();
  server = spawn(process.execPath, ['build'], {
    cwd: web,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ORIGIN: BASE, STET_DATA_DIR: dataDirPath },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/saved`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}
async function stop() {
  if (!server) return;
  const s = server;
  server = null;
  await new Promise<void>((ok) => {
    s.once('exit', () => ok());
    s.kill('SIGTERM');
  });
}

// ------------------------------------------------------------------ page checks

const INIT = () => {
  const w = window as unknown as { __shifts: { value: number; nodes: string[] }[] };
  w.__shifts = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean; sources?: { node?: Node }[] })[]) {
      if (e.hadRecentInput) continue;
      w.__shifts.push({
        value: e.value,
        nodes: (e.sources ?? []).map((s) => (s.node instanceof Element ? `${s.node.tagName.toLowerCase()}.${s.node.className}` : String(s.node?.nodeName))),
      });
    }
  }).observe({ type: 'layout-shift', buffered: true });
};

async function context(browser: Browser, width: number, scheme: Scheme, opts: { js?: boolean; motion?: boolean } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height: width < 700 ? 844 : 900 },
    deviceScaleFactor: width < 700 ? 2 : 1,
    colorScheme: scheme,
    reducedMotion: opts.motion ? 'no-preference' : 'reduce',
    javaScriptEnabled: opts.js ?? true,
    serviceWorkers: 'allow',
  });
  await ctx.addInitScript(INIT);
  return ctx;
}

function watch(page: Page, where: string) {
  page.on('console', (m) => {
    if (m.type() === 'error') fail(where, `console error: ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(where, `page error: ${e.message}`));
}

/** Marks on their words: each struck line has its strike, each insert its caret, nothing extra. */
const MARKS = () => {
  const problems: string[] = [];
  const lines = (el: Element, o: DOMRect) => {
    const rects: DOMRect[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const rg = document.createRange();
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh') || !t.data.trim()) continue;
      const a = t.data.search(/\S/);
      rg.setStart(t, a);
      rg.setEnd(t, t.data.trimEnd().length);
      rects.push(...[...rg.getClientRects()].filter((r) => r.width > 0.5));
    }
    const out: { left: number; right: number; top: number; bottom: number }[] = [];
    const rel = rects.map((r) => ({ left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top }));
    for (const r of rel.sort((a, b) => a.top - b.top)) {
      // same line: centres close (adjacent lines' content boxes can overlap, so overlap is not enough)
      const l = out.find((x) => Math.abs((r.top + r.bottom) / 2 - (x.top + x.bottom) / 2) < (r.bottom - r.top) * 0.4);
      if (l) {
        l.left = Math.min(l.left, r.left);
        l.right = Math.max(l.right, r.right);
        l.top = Math.min(l.top, r.top);
        l.bottom = Math.max(l.bottom, r.bottom);
      } else out.push({ ...r });
    }
    return out;
  };
  let count = 0;
  for (const host of document.querySelectorAll<HTMLElement>('[data-marks]')) {
    const name = host.id || host.className;
    if (!host.hasAttribute('data-drawn')) {
      problems.push(`${name}: marks not drawn`);
      continue;
    }
    const o = host.getBoundingClientRect();
    const svg = host.querySelector<SVGSVGElement>(':scope > svg.marks')!;
    const strikes = [...svg.querySelectorAll<SVGPathElement>('path.strike')].map((p) => p.getBBox());
    const carets = [...svg.querySelectorAll<SVGPathElement>('path.caret')].map((p) => p.getBBox());
    // the margin is the reader's: no pencil mark may run into the save control
    const save = host.closest('article, .saved-item')?.querySelector('.save')?.getBoundingClientRect();
    if (save)
      for (const p of svg.querySelectorAll<SVGPathElement>('path')) {
        const b = p.getBBox();
        const x0 = o.left + b.x;
        const y0 = o.top + b.y;
        if (x0 + b.width > save.left && x0 < save.right && y0 + b.height > save.top && y0 < save.bottom) problems.push(`${name}: a ${p.getAttribute('class')} runs into the save control`);
      }
    let si = 0;
    for (const del of host.querySelectorAll('del[data-mark]')) {
      const fs = parseFloat(getComputedStyle(del).fontSize);
      for (const l of lines(del, o)) {
        const b = strikes[si++];
        count++;
        if (!b) {
          problems.push(`${name}: a struck line has no strike`);
          continue;
        }
        const r = Math.round;
        if (b.x > l.left + 1 || b.x < l.left - fs * 0.25) problems.push(`${name}: strike starts at ${r(b.x)}, words at ${r(l.left)}`);
        if (b.x + b.width < l.right - 1 || b.x + b.width > l.right + fs * 0.7) problems.push(`${name}: strike ends at ${r(b.x + b.width)}, words at ${r(l.right)}`);
        const bottom = b.y + b.height;
        if (bottom < l.top + (l.bottom - l.top) * 0.3 || bottom > l.bottom) problems.push(`${name}: strike at y ${r(bottom)} is off the line ${r(l.top)}-${r(l.bottom)}`);
      }
    }
    if (si !== strikes.length) problems.push(`${name}: ${strikes.length} strikes for ${si} struck lines`);
    const inss = host.querySelectorAll('ins[data-mark]');
    if (inss.length !== carets.length) problems.push(`${name}: ${carets.length} carets for ${inss.length} inserts`);
    inss.forEach((ins, i) => {
      const b = carets[i];
      const first = lines(ins, o)[0];
      if (!b || !first) return;
      count++;
      const fs = parseFloat(getComputedStyle(ins).fontSize);
      const cx = b.x + b.width / 2;
      if (cx < first.left - fs * 0.6 || cx > first.left + fs * 0.1) problems.push(`${name}: caret at x ${Math.round(cx)}, insert starts at ${Math.round(first.left)}`);
      const h = first.bottom - first.top;
      if (b.y < first.top + h * 0.5 || b.y > first.bottom) problems.push(`${name}: caret apex at y ${Math.round(b.y)} is not on the baseline of ${Math.round(first.top)}-${Math.round(first.bottom)}`);
    });
  }
  return { problems, count };
};

async function check(page: Page, where: string, opts: { marks?: boolean } = {}) {
  await page.waitForTimeout(150);
  const r = await page.evaluate(() => {
    const w = window as unknown as { __shifts: { value: number; nodes: string[] }[] };
    const small = [...document.querySelectorAll<HTMLElement>('button, .tabs a, summary, .wordmark')]
      .filter((el) => el.getClientRects().length)
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width < 44 - 0.5 || r.height < 44 - 0.5)
      .map(({ el, r }) => `${el.tagName.toLowerCase()}.${el.className} ${Math.round(r.width)}x${Math.round(r.height)}`);
    return {
      overflow: document.documentElement.scrollWidth - innerWidth,
      shifts: w.__shifts ?? [],
      small,
    };
  });
  if (r.overflow > 0) fail(where, `horizontal overflow of ${r.overflow}px`);
  const cls = r.shifts.reduce((s, e) => s + e.value, 0);
  if (r.shifts.length) fail(where, `layout shift ${cls.toFixed(4)} from ${[...new Set(r.shifts.flatMap((s) => s.nodes))].join(', ')}`);
  if (r.small.length) fail(where, `targets under 44px: ${r.small.join('; ')}`);
  if (opts.marks !== false) {
    const m = await page.evaluate(MARKS);
    for (const p of m.problems) fail(where, p);
    return { cls, marks: m.count };
  }
  return { cls, marks: 0 };
}

async function shot(page: Page, name: string, full = false) {
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: full });
}

async function scrollTo(page: Page, selector: string) {
  await page.locator(selector).first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(100);
}

async function swReady(page: Page) {
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((ok) => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true }));
    return reg.active?.state;
  });
}

async function hasKeptToday(page: Page) {
  return page.evaluate(async () => !!(await (await caches.open('stet-pages-1')).match('/')));
}

// ------------------------------------------------------------------ the walk

const browser = await launch();
const each = async (fn: (w: number, s: Scheme, tag: string) => Promise<void>) => {
  for (const w of WIDTHS) for (const s of SCHEMES) await fn(w, s, `${w}-${s}`);
};
async function visit(w: number, s: Scheme, path: string, where: string, fn: (p: Page, ctx: BrowserContext) => Promise<void>, opts: { js?: boolean; motion?: boolean } = {}) {
  const ctx = await context(browser, w, s, opts);
  try {
    const page = await ctx.newPage();
    watch(page, where);
    await page.goto(BASE + path, { waitUntil: 'networkidle' });
    await fn(page, ctx);
  } finally {
    await ctx.close();
  }
}

try {
  // Today, fresh edition, and everything that hangs off it
  if (want('today') || want('saved') || want('offline') || want('nojs') || want('text') || want('measure')) {
    await serve(dirs.fresh);

    if (want('today'))
      await each(async (w, s, tag) => {
        console.log(`today ${tag}`);
        await visit(w, s, '/', `today ${tag}`, async (p) => {
          const r = await check(p, `today ${tag}`);
          if (r.marks < 8) fail(`today ${tag}`, `only ${r.marks} marks checked`);
          await shot(p, `today-first-${tag}`);
          await scrollTo(p, '.end');
          await p.evaluate(() => scrollBy(0, -160));
          await shot(p, `today-end-${tag}`);
          // expand a story with code in it
          const story = p.locator('#claude-code-2-1-337');
          await story.locator('summary').click();
          await p.waitForTimeout(350);
          if (!(await story.locator('.more').evaluate((d) => (d as HTMLDetailsElement).open))) fail(`today ${tag}`, 'details did not open');
          await scrollTo(p, '#claude-code-2-1-337');
          await check(p, `today expanded ${tag}`);
          await shot(p, `today-expanded-${tag}`);
          // collapse eases out, then closes
          await story.locator('summary').click();
          await p.waitForTimeout(300);
          if (await story.locator('.more').evaluate((d) => (d as HTMLDetailsElement).open)) fail(`today ${tag}`, 'details did not close');
        });
      });

    if (want('today-motion')) {
      // the opener draws once per edition per device, and only then
      await visit(390, 'light', '/', 'opener motion', async (p) => {
        const first = await p.locator('.tally svg.marks path.draw').count();
        await p.reload({ waitUntil: 'networkidle' });
        const second = await p.locator('.tally svg.marks path.draw').count();
        const stories = await p.locator('.stories svg.marks path.draw').count();
        if (first !== 2 || second !== 0 || stories !== 0) fail('opener motion', `first visit ${first} drawn paths, second ${second}, stories ${stories}`);
        console.log(`opener motion: first visit ${first} animated strokes, second ${second}`);
      }, { motion: true });
    }

    if (want('saved'))
      await each(async (w, s, tag) => {
        console.log(`saved ${tag}`);
        // empty
        await visit(w, s, '/saved', `saved-empty ${tag}`, async (p) => {
          await p.locator('.saved-empty').waitFor();
          await check(p, `saved-empty ${tag}`);
          await shot(p, `saved-empty-${tag}`);
        });
        // save a story and a trim on Today, see the marks, reload, then the list
        await visit(w, s, '/', `saved ${tag}`, async (p) => {
          const story = p.locator('#gemini-mid-conversation-instructions .save');
          const trim = p.locator('.trim').nth(4).locator('.save');
          await story.click();
          await p.waitForTimeout(50);
          await trim.click();
          await p.waitForTimeout(400);
          if ((await story.getAttribute('aria-pressed')) !== 'true') fail(`saved ${tag}`, 'story not marked saved');
          if (!(await story.locator('.stet-mark').isVisible())) fail(`saved ${tag}`, 'circled stet not shown');
          await scrollTo(p, '#gemini-mid-conversation-instructions');
          await shot(p, `today-saved-story-${tag}`);
          await p.reload({ waitUntil: 'networkidle' });
          await p.waitForTimeout(200);
          if ((await p.locator('#gemini-mid-conversation-instructions .save').getAttribute('aria-pressed')) !== 'true') fail(`saved ${tag}`, 'save did not survive a reload');
          if ((await p.locator('.tabs .count').textContent()) !== '2') fail(`saved ${tag}`, 'nav count is not 2');
          await check(p, `today after reload ${tag}`);
          await scrollTo(p, '.trim:nth-child(4)');
          await shot(p, `today-saved-trim-${tag}`);
          await p.goto(`${BASE}/saved`, { waitUntil: 'networkidle' });
          await p.locator('.saved-item').first().waitFor();
          const titles = await p.locator('.saved-item').evaluateAll((els) => els.map((e) => e.textContent ?? ''));
          if (titles.length !== 2 || !titles[0].includes('anthropic-sdk-python') || !titles[1].includes('Gemini')) fail(`saved ${tag}`, `list is not newest first: ${titles.map((t) => t.slice(0, 30)).join(' | ')}`);
          await check(p, `saved-list ${tag}`);
          await shot(p, `saved-list-${tag}`);
          // unsave: the item stays until the reader leaves, so a slip can be undone
          await p.locator('.saved-item').first().locator('.save').click();
          await p.waitForTimeout(100);
          if ((await p.locator('.saved-item').count()) !== 2) fail(`saved ${tag}`, 'unsaved item vanished at once');
          await p.reload({ waitUntil: 'networkidle' });
          await p.locator('.saved-item').first().waitFor();
          if ((await p.locator('.saved-item').count()) !== 1) fail(`saved ${tag}`, 'unsaved item still listed after reload');
        });
      });

    if (want('offline'))
      await each(async (w, s, tag) => {
        console.log(`offline ${tag}`);
        // one visit online, then no network: Today still loads, and says so
        await visit(w, s, '/', `offline-cached ${tag}`, async (p, ctx) => {
          await swReady(p);
          for (let i = 0; i < 50 && !(await hasKeptToday(p)); i++) await p.waitForTimeout(100);
          if (!(await hasKeptToday(p))) fail(`offline-cached ${tag}`, 'Today was not kept by the service worker');
          await ctx.setOffline(true);
          await p.reload({ waitUntil: 'load' });
          await p.waitForTimeout(400);
          const state = await p.evaluate(() => ({
            offline: document.documentElement.hasAttribute('data-offline'),
            notice: (document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent != null,
            stories: document.querySelectorAll('.story').length,
            font: document.fonts.check('16px Literata'),
          }));
          if (!state.offline || !state.notice) fail(`offline-cached ${tag}`, `offline notice not shown ${JSON.stringify(state)}`);
          if (state.stories < 1) fail(`offline-cached ${tag}`, 'no stories offline');
          await check(p, `offline-cached ${tag}`);
          await shot(p, `offline-cached-${tag}`);
          // Saved reads offline too
          await p.goto(`${BASE}/saved`, { waitUntil: 'load' });
          await p.locator('.saved-empty, .saved-item').first().waitFor();
        });
        // the service worker is there, but holds no edition
        await visit(w, s, '/saved', `offline-empty ${tag}`, async (p, ctx) => {
          await swReady(p);
          await p.evaluate(async () => (await caches.open('stet-pages-1')).delete('/'));
          await ctx.setOffline(true);
          await p.goto(`${BASE}/`, { waitUntil: 'load' });
          await p.waitForTimeout(300);
          const h1 = await p.locator('h1').textContent();
          if (!h1?.startsWith('No connection')) fail(`offline-empty ${tag}`, `got "${h1}"`);
          await check(p, `offline-empty ${tag}`);
          await shot(p, `offline-empty-${tag}`);
        });
      });

    if (want('nojs'))
      for (const w of WIDTHS) {
        console.log(`nojs ${w}`);
        await visit(w, 'light', '/', `nojs ${w}`, async (p) => {
          const r = await p.evaluate(() => ({
            del: getComputedStyle(document.querySelector('.story del')!).textDecorationLine,
            caret: getComputedStyle(document.querySelector('.story ins')!, '::before').content,
            stories: document.querySelectorAll('.story').length,
          }));
          if (r.del !== 'line-through' || r.caret === 'none' || r.stories !== fixture.stories.length) fail(`nojs ${w}`, JSON.stringify(r));
          await check(p, `nojs ${w}`, { marks: false });
          await shot(p, `nojs-first-${w}-light`);
        }, { js: false });
      }

    if (want('text')) {
      console.log('text 200%');
      // the system text size at 200%: everything is set in rem, so this is the root size
      await visit(390, 'light', '/', 'text-200', async (p) => {
        await p.addStyleTag({ content: 'html { font-size: 200% !important; }' });
        await p.waitForTimeout(300);
        const r = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (r > 0) fail('text-200', `horizontal overflow of ${r}px`);
        const m = await p.evaluate(MARKS);
        for (const x of m.problems) fail('text-200', x);
        await shot(p, 'text-200-first-390-light');
        await scrollTo(p, '#ai-sdk-7-1');
        await shot(p, 'text-200-story-390-light');
        // marks follow wrapping as the width changes
        for (const width of [320, 600, 1280, 390]) {
          await p.setViewportSize({ width, height: 844 });
          await p.waitForTimeout(150);
          const mm = await p.evaluate(MARKS);
          for (const x of mm.problems) fail(`text-200 at ${width}`, x);
        }
      });
      await visit(390, 'light', '/', 'resize', async (p) => {
        for (const width of [320, 360, 414, 768, 1024, 1440]) {
          await p.setViewportSize({ width, height: 844 });
          await p.waitForTimeout(120);
          const mm = await p.evaluate(MARKS);
          for (const x of mm.problems) fail(`resize ${width}`, x);
          const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (o > 0) fail(`resize ${width}`, `horizontal overflow of ${o}px`);
        }
      });
    }

    if (want('measure')) {
      console.log('measure');
      // cold load: no service worker, no cache
      const scripts = new Set<string>();
      const paints: Record<string, number>[] = [];
      for (let i = 0; i < 5; i++) {
        const ctx = await context(browser, 390, 'light');
        const p = await ctx.newPage();
        p.on('request', (r) => r.resourceType() === 'script' && scripts.add(new URL(r.url()).pathname));
        await p.goto(BASE + '/', { waitUntil: 'networkidle' });
        await p.waitForTimeout(300);
        paints.push(
          await p.evaluate(() => {
            const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
            const out: Record<string, number> = { ttfb: nav.responseStart, domContentLoaded: nav.domContentLoadedEventEnd };
            for (const e of performance.getEntriesByType('paint')) out[e.name] = e.startTime;
            const w = window as unknown as { __shifts: { value: number }[] };
            out.cls = w.__shifts.reduce((s, e) => s + e.value, 0);
            return out;
          }),
        );
        await ctx.close();
      }
      const median = (k: string) => paints.map((x) => x[k]).sort((a, b) => a - b)[Math.floor(paints.length / 2)];
      let raw = 0;
      let gz = 0;
      let br = 0;
      for (const s of scripts) {
        const f = join(web, 'build/client', s);
        const b = readFileSync(f);
        raw += b.length;
        gz += gzipSync(b, { level: 9 }).length;
        br += brotliCompressSync(b).length;
      }
      metrics.js = { files: scripts.size, raw, gzip: gz, brotli: br };
      metrics.coldLoad390 = { runs: paints.length, ttfb: median('ttfb'), firstPaint: median('first-paint'), firstContentfulPaint: median('first-contentful-paint'), domContentLoaded: median('domContentLoaded'), cls: Math.max(...paints.map((x) => x.cls)) };
      const html = await (await fetch(BASE + '/')).arrayBuffer();
      metrics.html = { raw: html.byteLength, gzip: gzipSync(Buffer.from(html)).length };
      console.log(JSON.stringify(metrics, null, 2));
    }
  }

  // the other server states
  const states: [string, string, string][] = [
    ['stale', dirs.stale, 'This is the edition of'],
    ['none', dirs.none, 'No edition yet'],
    ['invalid', dirs.invalid, 'did not pass its checks'],
    ['fallback', dirs.fallback, 'failed its checks'],
  ];
  for (const [name, dir, text] of states) {
    if (!want(name)) continue;
    await serve(dir);
    await each(async (w, s, tag) => {
      console.log(`${name} ${tag}`);
      await visit(w, s, '/', `${name} ${tag}`, async (p) => {
        const body = (await p.locator('main').textContent()) ?? '';
        if (!body.includes(text)) fail(`${name} ${tag}`, `missing "${text}"`);
        if (name === 'invalid' || name === 'fallback') {
          await p.locator('.problems summary').click();
          await p.waitForTimeout(100);
        }
        await check(p, `${name} ${tag}`);
        await shot(p, `${name}-${tag}`, name === 'none' || name === 'invalid');
      });
    });
  }

  if (want('real') && hasReal) {
    await serve(realDir);
    await each(async (w, s, tag) => {
      console.log(`real ${tag}`);
      await visit(w, s, '/', `real ${tag}`, async (p) => {
        await check(p, `real ${tag}`);
        await shot(p, `real-first-${tag}`);
        if (w === 390) {
          const h = await p.evaluate(() => document.documentElement.scrollHeight);
          for (let y = 0, i = 1; y < h; y += 1600, i++) {
            await p.screenshot({ path: join(shots, `real-page-${tag}-${i}.png`), fullPage: true, clip: { x: 0, y, width: w, height: Math.min(1600, h - y) } });
          }
        }
      });
    });
  } else if (want('real')) console.log('real: no data/editions/latest.json yet, skipped');
} finally {
  await browser.close();
  await stop();
  rmSync(tmp, { recursive: true, force: true });
}

writeFileSync(join(shots, 'walk.json'), JSON.stringify({ at: new Date().toISOString(), failures, metrics }, null, 2));
console.log(failures.length ? `\n${failures.length} failures` : '\nwalk passed');
process.exit(failures.length ? 1 : 0);

