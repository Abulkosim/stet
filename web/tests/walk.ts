// The walk: every state of the app, at 390, 1280 and 1600 wide, light and dark, on the
// built server (server.js). Takes a named screenshot of each into web/shots/ and fails
// on console errors, horizontal overflow, any layout shift, marks off their words or
// touching each other, small targets, and every claim the review fixes make (see the
// `claim` calls: each is one assertion, listed in shots/walk.json).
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
import http from 'node:http';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launch } from './browser.ts';
import { validateEdition, deltaText } from '../../shared/edition.ts';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(web, 'shots');
const PORT = Number(process.env.STET_WALK_PORT ?? 5312);
const BASE = `http://127.0.0.1:${PORT}`;
const only = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean);
const want = (name: string) => !only.length || only.some((o) => name.startsWith(o));

const WIDTHS = [390, 1280, 1600] as const;
const SCHEMES = ['light', 'dark'] as const;
type Scheme = (typeof SCHEMES)[number];

const failures: string[] = [];
const claims: Record<string, { pass: number; fail: number }> = {};
const fail = (where: string, what: string) => {
  failures.push(`${where}: ${what}`);
  console.log(`  FAIL ${where}: ${what}`);
};
/** One named assertion. The tally of each claim goes into shots/walk.json. */
function claim(name: string, ok: boolean, where: string, detail = '') {
  const c = (claims[name] ??= { pass: 0, fail: 0 });
  if (ok) c.pass++;
  else {
    c.fail++;
    fail(where, `${name}${detail ? `: ${detail}` : ''}`);
  }
}
const metrics: Record<string, unknown> = {};

if (!existsSync(join(web, 'build/handler.js'))) {
  console.error('No build. Run `pnpm build` first.');
  process.exit(1);
}
mkdirSync(shots, { recursive: true });

// ------------------------------------------------------------------ data folders, one per state

type Ed = ReturnType<typeof JSON.parse>;
const fixture: Ed = JSON.parse(readFileSync(join(web, 'tests/fixtures/edition.json'), 'utf8'));
const tmp = mkdtempSync(join(tmpdir(), 'stet-walk-'));
function dataDir(name: string, files: Record<string, unknown>): string {
  const dir = join(tmp, name);
  mkdirSync(join(dir, 'editions'), { recursive: true });
  for (const [f, v] of Object.entries(files)) {
    const { __broken, ...body } = v as Ed;
    // every edition the walk serves is valid, except the one that is broken on purpose
    const problems = validateEdition(body);
    if (problems.length && !__broken) throw new Error(`walk data ${name}/${f} is not valid: ${problems.join('; ')}`);
    writeFileSync(join(dir, 'editions', f), JSON.stringify(body));
  }
  return dir;
}
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
// The fresh edition is set in the owner's zone, so every time on screen must read in it.
const ZONE = 'Asia/Tashkent';
const ZONE_NAME = 'GMT+5';
const fresh = { ...fixture, timezone: ZONE, date: '2026-12-06', generatedAt: hoursAgo(1) };
const broken = structuredClone(fresh);
broken.stories[0].delta.segments = broken.stories[0].delta.segments.filter((g: { t: string }) => g.t !== 'del');
broken.counts.kept = 7;
broken.__broken = true;
// every kind of delta, with stet dots and a lone strike
const kinds = structuredClone(fresh);
kinds.stories[3].delta = { kind: 'removed', segments: [{ t: 'text', s: 'Codex CLI 0.174.0 drops ' }, { t: 'del', s: 'the old cloud prompt' }, { t: 'text', s: '.' }] };
kinds.stories[4].delta = { kind: 'stands', segments: [{ t: 'text', s: "Alibaba's Qwen4-35B-A3B " }, { t: 'keep', s: 'stays under Apache 2.0' }, { t: 'text', s: ', like the Qwen models before it.' }] };
// the next day's edition: a different number, without the stories saved the day before
const next = structuredClone(fresh);
next.number = 2;
next.date = '2026-12-07';
next.stories = next.stories.slice(3);
next.counts.kept = 3;
const dirs = {
  fresh: dataDir('fresh', { 'latest.json': fresh }),
  next: dataDir('next', { 'latest.json': next }),
  kinds: dataDir('kinds', { 'latest.json': kinds }),
  stale: dataDir('stale', { 'latest.json': { ...fresh, generatedAt: hoursAgo(50) } }),
  none: dataDir('none', {}),
  invalid: dataDir('invalid', { 'latest.json': broken }),
  fallback: dataDir('fallback', { 'latest.json': broken, '2026-12-05.json': { ...fresh, date: '2026-12-05', generatedAt: hoursAgo(26) } }),
};
const realDir = resolve(web, '../data');
const realFile = join(realDir, 'editions/latest.json');

// ------------------------------------------------------------------ server

let server: ChildProcess | null = null;
async function serve(dataDirPath: string) {
  await stop();
  server = spawn(process.execPath, ['server.js'], {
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

// ------------------------------------------------------------------ in-page probes

const INIT = () => {
  const w = window as unknown as { __shifts: { value: number; nodes: string[] }[]; __firstFrame: unknown };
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
  // The first frame: rAF callbacks run just before a frame is painted, so this is what
  // the reader sees first. Every mark must be final, or (the opener's draw-on) empty.
  requestAnimationFrame(() => {
    const hosts = [...document.querySelectorAll<HTMLElement>('[data-marks]')];
    w.__firstFrame = {
      hosts: hosts.length,
      drawn: hosts.filter((h) => h.hasAttribute('data-drawn') && (h.querySelector('svg.marks')?.children.length ?? 0) > 0).length,
      animated: hosts.filter((h) => h.querySelector('svg.marks path.draw')).map((h) => h.dataset.marks),
      cssStrikes: [...document.querySelectorAll('del[data-mark]')].filter((d) => getComputedStyle(d).textDecorationLine.includes('line-through')).length,
    };
  });
};

async function context(browser: Browser, width: number, scheme: Scheme, opts: { js?: boolean; motion?: boolean; init?: () => void } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height: width < 700 ? 844 : 900 },
    deviceScaleFactor: width < 700 ? 2 : 1,
    colorScheme: scheme,
    reducedMotion: opts.motion ? 'no-preference' : 'reduce',
    javaScriptEnabled: opts.js ?? true,
    serviceWorkers: 'allow',
  });
  await ctx.addInitScript(INIT);
  if (opts.init) await ctx.addInitScript(opts.init);
  return ctx;
}

function watch(page: Page, where: string) {
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|net::ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(m.text())) fail(where, `console error: ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(where, `page error: ${e.message}`));
}

/**
 * Marks on their words, and the correction boundary clear: each struck line has its
 * strike, each struck phrase one loop, each insert one caret, each standing line its
 * dots; and between the last struck letter, the loop, the caret and the first inserted
 * letter there is a clear gap, on one line and across a break.
 */
const MARKS = () => {
  const problems: string[] = [];
  const r = Math.round;
  type Box = { left: number; right: number; top: number; bottom: number };
  const lines = (el: Element, o: DOMRect) => {
    const rects: DOMRect[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const rg = document.createRange();
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh') || !t.data.trim()) continue;
      const a = t.data.search(/\S/);
      rg.setStart(t, a);
      rg.setEnd(t, t.data.trimEnd().length);
      rects.push(...[...rg.getClientRects()].filter((x) => x.width > 0.5));
    }
    const out: Box[] = [];
    const rel = rects.map((x) => ({ left: x.left - o.left, right: x.right - o.left, top: x.top - o.top, bottom: x.bottom - o.top }));
    for (const x of rel.sort((a, b) => a.top - b.top)) {
      const l = out.find((y) => Math.abs((x.top + x.bottom) / 2 - (y.top + y.bottom) / 2) < (x.bottom - x.top) * 0.4);
      if (l) {
        l.left = Math.min(l.left, x.left);
        l.right = Math.max(l.right, x.right);
        l.top = Math.min(l.top, x.top);
        l.bottom = Math.max(l.bottom, x.bottom);
      } else out.push({ ...x });
    }
    return out;
  };
  /** Every visible letter of the block, in order, with its box and the marked phrase it is in. */
  const glyphs = (host: Element, o: DOMRect) => {
    const out: (Box & { mark: Element | null })[] = [];
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    const rg = document.createRange();
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh')) continue;
      const mark = t.parentElement?.closest('[data-mark]') ?? null;
      for (let i = 0; i < t.data.length; i++) {
        if (/\s/.test(t.data[i])) continue;
        rg.setStart(t, i);
        rg.setEnd(t, i + 1);
        const b = rg.getBoundingClientRect();
        if (b.width < 0.5) continue;
        out.push({ left: b.left - o.left, right: b.right - o.left, top: b.top - o.top, bottom: b.bottom - o.top, mark });
      }
    }
    return out;
  };
  // same line: centres close (adjacent lines' glyph boxes can overlap, so overlap is not enough)
  const sameLine = (a: Box, b: Box) => Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < Math.max(a.bottom - a.top, b.bottom - b.top) * 0.4;
  let count = 0;
  let gaps = 0;
  let minGap = Infinity;
  for (const host of document.querySelectorAll<HTMLElement>('[data-marks]')) {
    const name = host.id || host.className;
    if (!host.hasAttribute('data-drawn')) {
      problems.push(`${name}: marks not drawn`);
      continue;
    }
    const o = host.getBoundingClientRect();
    const svg = host.querySelector<SVGSVGElement>(':scope > svg.marks')!;
    const box = (p: SVGPathElement) => {
      const b = p.getBBox();
      const w = parseFloat(p.getAttribute('stroke-width') ?? '1') / 2;
      return { left: b.x - w, right: b.x + b.width + w, top: b.y - w, bottom: b.y + b.height + w, raw: b };
    };
    const strikes = [...svg.querySelectorAll<SVGPathElement>('path.strike')].map(box);
    const loops = [...svg.querySelectorAll<SVGPathElement>('path.loop')].map(box);
    const carets = [...svg.querySelectorAll<SVGPathElement>('path.caret')].map(box);
    const dots = [...svg.querySelectorAll<SVGPathElement>('path.dots')].map(box);
    // the margin is the reader's: no pencil mark may run into the save control
    const save = host.closest('article, .saved-item')?.querySelector('.save')?.getBoundingClientRect();
    if (save)
      for (const p of svg.querySelectorAll<SVGPathElement>('path')) {
        const b = p.getBBox();
        const x0 = o.left + b.x;
        const y0 = o.top + b.y;
        if (x0 + b.width > save.left && x0 < save.right && y0 + b.height > save.top && y0 < save.bottom) problems.push(`${name}: a ${p.getAttribute('class')} runs into the save control`);
      }
    const g = glyphs(host, o);
    let si = 0;
    const dels = [...host.querySelectorAll('del[data-mark]')];
    if (loops.length !== dels.length) problems.push(`${name}: ${loops.length} loops for ${dels.length} struck phrases`);
    dels.forEach((del, di) => {
      const fs = parseFloat(getComputedStyle(del).fontSize);
      for (const l of lines(del, o)) {
        const b = strikes[si++]?.raw;
        count++;
        if (!b) {
          problems.push(`${name}: a struck line has no strike`);
          continue;
        }
        if (b.x > l.left + 1 || b.x < l.left - fs * 0.25) problems.push(`${name}: strike starts at ${r(b.x)}, words at ${r(l.left)}`);
        if (b.x + b.width < l.right - 1 || b.x + b.width > l.right + fs * 0.7) problems.push(`${name}: strike ends at ${r(b.x + b.width)}, words at ${r(l.right)}`);
        const bottom = b.y + b.height;
        if (bottom < l.top + (l.bottom - l.top) * 0.3 || bottom > l.bottom) problems.push(`${name}: strike at y ${r(bottom)} is off the line ${r(l.top)}-${r(l.bottom)}`);
      }
      // the loop is clear of whatever letter comes next on its line
      const loop = loops[di];
      const lastI = g.map((x) => x.mark).lastIndexOf(del);
      const after = g[lastI + 1];
      const gap = Math.max(1.5, fs * 0.06);
      if (loop && after && sameLine(after, loop) && after.mark !== del) {
        const d = after.left - loop.right;
        gaps++;
        minGap = Math.min(minGap, d / fs);
        if (d < gap) problems.push(`${name}: the loop is ${d.toFixed(1)}px from the next letter (needs ${gap.toFixed(1)})`);
      }
    });
    if (si !== strikes.length) problems.push(`${name}: ${strikes.length} strikes for ${si} struck lines`);
    const inss = [...host.querySelectorAll('ins[data-mark]')];
    if (inss.length !== carets.length) problems.push(`${name}: ${carets.length} carets for ${inss.length} inserts`);
    inss.forEach((ins, i) => {
      const c = carets[i];
      const first = lines(ins, o)[0];
      if (!c || !first) return;
      count++;
      const fs = parseFloat(getComputedStyle(ins).fontSize);
      const cx = (c.left + c.right) / 2;
      if (cx < first.left - fs * 0.6 || cx > first.left + fs * 0.1) problems.push(`${name}: caret at x ${r(cx)}, insert starts at ${r(first.left)}`);
      const h = first.bottom - first.top;
      if (c.raw.y < first.top + h * 0.5 || c.raw.y > first.bottom) problems.push(`${name}: caret apex at y ${r(c.raw.y)} is not on the baseline of ${r(first.top)}-${r(first.bottom)}`);
      const gap = Math.max(1.5, fs * 0.06);
      // caret clear of the first inserted letter
      const fi = g.findIndex((x) => x.mark === ins);
      const firstGlyph = g[fi];
      if (firstGlyph) {
        const d = firstGlyph.left - c.right;
        gaps++;
        minGap = Math.min(minGap, d / fs);
        if (d < gap) problems.push(`${name}: the caret is ${d.toFixed(1)}px from the first inserted letter`);
      }
      // the letter before the insert, struck or not, is clear of the caret
      const prev = g[fi - 1];
      if (prev && firstGlyph && sameLine(prev, firstGlyph)) {
        const d = c.left - prev.right;
        gaps++;
        minGap = Math.min(minGap, d / fs);
        if (d < gap) problems.push(`${name}: the caret is ${d.toFixed(1)}px from the letter before it`);
        // and the loop of a struck phrase just before is clear of the caret
        const di = prev.mark?.tagName === 'DEL' ? dels.indexOf(prev.mark) : -1;
        const loop = loops[di];
        if (loop && sameLine(loop, c)) {
          const dl = c.left - loop.right;
          gaps++;
          minGap = Math.min(minGap, dl / fs);
          if (dl < gap) problems.push(`${name}: the loop and the caret are ${dl.toFixed(1)}px apart`);
        }
      }
      // amendment 10: inserted words one weight heavier than the sentence
      const w = (el: Element) => parseInt(getComputedStyle(el).fontWeight, 10);
      if (w(ins) <= w(host)) problems.push(`${name}: inserted words are not heavier than the sentence`);
    });
    let ki = 0;
    for (const keep of host.querySelectorAll('[data-mark="stet"]')) {
      const fs = parseFloat(getComputedStyle(keep).fontSize);
      for (const l of lines(keep, o)) {
        const d = dots[ki++];
        count++;
        if (!d) {
          problems.push(`${name}: a standing line has no stet dots`);
          continue;
        }
        if (d.left < l.left - fs * 0.3 || d.right > l.right + fs * 0.3) problems.push(`${name}: stet dots ${r(d.left)}-${r(d.right)} are not under ${r(l.left)}-${r(l.right)}`);
        if (d.top < l.bottom - fs * 0.6 || d.top > l.bottom + fs * 0.4) problems.push(`${name}: stet dots at y ${r(d.top)} are not under the line ending ${r(l.bottom)}`);
      }
    }
    if (ki !== dots.length) problems.push(`${name}: ${dots.length} rows of dots for ${ki} standing lines`);
  }
  return { problems, count, gaps, minGap };
};

/** No word is wider than the column it sits in, so none is ever broken mid-word without a hyphen. */
const WORDS = () => {
  const out: string[] = [];
  const blocks = document.querySelectorAll<HTMLElement>('.delta, .why, .why-rest, .more-body p, .more-body li, .trim-title, .trim-why, .tally, .notes, .runhead-date, .saved-head, .state p, .state h1, .end-line, .cut-intro');
  const rg = document.createRange();
  for (const b of blocks) {
    if (!b.getClientRects().length) continue;
    const cs = getComputedStyle(b);
    const width = b.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const visibleTo = b.getBoundingClientRect().bottom; // a clamped title hides its later lines
    const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh')) continue;
      // a word may break at a space or after a hyphen; nowhere else
      for (const m of t.data.matchAll(/[^\s-]+-?/g)) {
        rg.setStart(t, m.index!);
        rg.setEnd(t, m.index! + m[0].length);
        // (a clamped block can report the same fragment twice: count each once)
        const seen = new Set<string>();
        const rects = [...rg.getClientRects()].filter((x) => {
          const k = `${Math.round(x.left)},${Math.round(x.top)}`;
          if (x.width <= 0.5 || seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        if (rects.every((x) => x.top >= visibleTo - 1)) continue;
        const w = rects.reduce((s, x) => s + x.width, 0);
        if (w > width + 1) out.push(`"${m[0]}" is ${Math.round(w)}px in a ${Math.round(width)}px column (${b.className})`);
      }
    }
  }
  return out;
};

const contrast = (fg: string, bg: string) => {
  const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  const lum = (c: number[]) => {
    const [r, g, b] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(rgb(fg)), lum(rgb(bg))].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};

async function check(page: Page, where: string, opts: { marks?: boolean } = {}) {
  await page.waitForTimeout(150);
  const r = await page.evaluate(() => {
    const w = window as unknown as { __shifts: { value: number; nodes: string[] }[] };
    const small = [...document.querySelectorAll<HTMLElement>('button, .tabs a, summary, .wordmark, a.primary, .sources a')]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width < 44 - 0.5 || r.height < 44 - 0.5)
      .map(({ el, r }) => `${el.tagName.toLowerCase()}.${el.className} ${Math.round(r.width)}x${Math.round(r.height)}`);
    return { overflow: document.documentElement.scrollWidth - innerWidth, shifts: w.__shifts ?? [], small };
  });
  claim('no horizontal overflow', r.overflow <= 0, where, `${r.overflow}px`);
  const cls = r.shifts.reduce((s, e) => s + e.value, 0);
  claim('no layout shift', !r.shifts.length, where, `${cls.toFixed(4)} from ${[...new Set(r.shifts.flatMap((s) => s.nodes))].join(', ')}`);
  claim('targets at least 44px', !r.small.length, where, r.small.join('; '));
  if (opts.marks !== false) {
    const m = await page.evaluate(MARKS);
    claim('marks on their words, loop and caret clear', !m.problems.length, where, m.problems.join(' | '));
    return { cls, marks: m.count, gaps: m.gaps, minGap: m.minGap };
  }
  return { cls, marks: 0, gaps: 0, minGap: Infinity };
}

async function shot(page: Page, name: string, full = false) {
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: full });
}

async function scrollTo(page: Page, selector: string, offset = 0) {
  await page.locator(selector).first().evaluate((el, off) => {
    el.scrollIntoView({ block: 'start' });
    scrollBy(0, off);
  }, offset);
  await page.waitForTimeout(120);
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

const visibleBottom = (page: Page) =>
  page.evaluate(() => {
    const nav = document.querySelector('.tabs');
    return nav && getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : innerHeight;
  });

/** Bytes of a page as the server sends it to a browser that takes brotli. */
function wireBytes(path: string): Promise<{ bytes: number; encoding: string }> {
  return new Promise((ok, no) => {
    http
      .get(BASE + path, { headers: { 'accept-encoding': 'br, gzip' } }, (res) => {
        let n = 0;
        res.on('data', (c: Buffer) => (n += c.length));
        res.on('end', () => ok({ bytes: n, encoding: String(res.headers['content-encoding'] ?? 'none') }));
      })
      .on('error', no);
  });
}

// ------------------------------------------------------------------ the walk

const browser = await launch();
const each = async (fn: (w: number, s: Scheme, tag: string) => Promise<void>, widths: readonly number[] = WIDTHS) => {
  for (const w of widths) for (const s of SCHEMES) await fn(w, s, `${w}-${s}`);
};
async function visit(w: number, s: Scheme, path: string, where: string, fn: (p: Page, ctx: BrowserContext) => Promise<void>, opts: { js?: boolean; motion?: boolean; init?: () => void } = {}) {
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

const LEAD = '#openai-anthropic-cryptography';
const CODE_STORY = '#claude-code-2-1-337';
const GEMINI = '#gemini-mid-conversation-instructions';

/** Opens a story's details and checks that the control stayed put and the body shows. */
async function expand(p: Page, sel: string, where: string, tag: string, low: boolean) {
  const story = p.locator(sel);
  const summary = story.locator('.more > summary');
  if (low) {
    // the control sits at the bottom of what the reader sees
    const vb = await visibleBottom(p);
    await summary.evaluate((el, vb) => {
      const r = el.getBoundingClientRect();
      scrollBy(0, r.bottom - (vb - 4));
    }, vb);
  } else await scrollTo(p, sel, -40);
  await p.waitForTimeout(100);
  const before = await summary.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const above = [...el.closest('article')!.children].filter((c) => !c.matches('details')).map((c) => Math.round(c.getBoundingClientRect().height));
    return { top: r.top, doc: r.top + scrollY, above };
  });
  await summary.click();
  await p.waitForTimeout(low ? 700 : 400);
  const after = await summary.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const above = [...el.closest('article')!.children].filter((c) => !c.matches('details')).map((c) => Math.round(c.getBoundingClientRect().height));
    const body = el.parentElement!.querySelector('.more-body')!;
    const first = body.firstElementChild as HTMLElement;
    return { top: r.top, bottom: r.bottom, doc: r.top + scrollY, above, bodyTop: body.getBoundingClientRect().top, first: first.className || first.tagName, firstText: first.textContent?.slice(0, 40) };
  });
  const vb = await visibleBottom(p);
  claim('expand: nothing above the control changes', JSON.stringify(before.above) === JSON.stringify(after.above), where, `${before.above} -> ${after.above}`);
  claim('expand: the control keeps its place in the page', Math.abs(after.doc - before.doc) <= 1, where, `${before.doc} -> ${after.doc}`);
  if (!low) claim('expand: the control does not move on screen', Math.abs(after.top - before.top) <= 1, where, `${before.top} -> ${after.top}`);
  claim('expand: the control stays on screen', after.top >= 0 && after.bottom <= vb, where, `${after.top}-${after.bottom} of ${vb}`);
  claim('expand: the opened body starts in view, above the navigation', after.bodyTop + 60 <= vb, where, `body at ${Math.round(after.bodyTop)}, visible to ${Math.round(vb)}`);
  claim('expand: the body starts with the first new fact', after.first === 'why-rest' || after.firstText === 'What changed', where, `${after.first}: ${after.firstText}`);
  return { summary, story, tag };
}

try {
  if (['today', 'focus', 'saved', 'migrate', 'offline', 'nojs', 'text', 'measure', 'nav', 'fail'].some(want)) {
    await serve(dirs.fresh);

    if (want('today'))
      await each(async (w, s, tag) => {
        console.log(`today ${tag}`);
        await visit(w, s, '/', `today ${tag}`, async (p) => {
          const where = `today ${tag}`;
          const r = await check(p, where);
          claim('marks checked', r.marks >= 9, where, `${r.marks}`);
          claim('correction gaps measured', r.gaps >= 8, where, `${r.gaps}`);
          (metrics.minMarkGapEm ??= {} as Record<string, number>) as Record<string, number>;
          (metrics.minMarkGapEm as Record<string, number>)[tag] = Math.round(r.minGap * 1000) / 1000;

          // first paint: marks final (or the opener empty for its one draw-on), no CSS strike to swap
          const ff = await p.evaluate(() => (window as unknown as { __firstFrame: { hosts: number; drawn: number; animated: string[]; cssStrikes: number } }).__firstFrame);
          claim('first frame: every mark already drawn', ff && ff.hosts > 0 && ff.drawn === ff.hosts, where, JSON.stringify(ff));
          claim('first frame: no printed strike to swap', ff && ff.cssStrikes === 0, where, JSON.stringify(ff));
          claim('first frame: nothing animates with reduced motion', ff && ff.animated.length === 0, where, JSON.stringify(ff));

          const facts = await p.evaluate(() => {
            const lead = document.querySelector('.story--lead .delta')!.getBoundingClientRect();
            const stories = [...document.querySelectorAll('.story')];
            const bg = getComputedStyle(document.body).backgroundColor;
            const del = document.querySelector('.story del')!;
            const firstSave = document.querySelector('.story .save')!.getBoundingClientRect();
            return {
              leadTop: lead.top,
              bg,
              struck: getComputedStyle(del).color,
              evidence: stories.map((s) => s.querySelector('.evidence')?.textContent),
              primary: stories.map((s) => {
                const a = s.querySelector<HTMLElement>('.notes a.primary')!;
                const r = a.getBoundingClientRect();
                const u = getComputedStyle(a.firstElementChild!).textDecorationLine;
                return { h: r.height, ext: !!a.querySelector('svg.ext'), underline: u.includes('underline') };
              }),
              merged: stories.map((s) => s.querySelector('.notes')!.textContent ?? ''),
              names: [...document.querySelectorAll('.story .save')].map((b) => b.getAttribute('aria-label')),
              words: [...document.querySelectorAll('.save .save-word')].map((x) => x.textContent),
              h2: stories.map((s) => s.querySelector('h2')!.textContent ?? ''),
              times: [...document.querySelectorAll('.edition-line, .notice')].map((x) => (x as HTMLElement).innerText),
              body: document.body.innerText,
              saveRight: innerWidth - firstSave.right,
              nav: (() => {
                const cur = document.querySelector('.tabs a[aria-current] .tab');
                if (!cur) return null;
                const lab = cur.getBoundingClientRect();
                const bar = getComputedStyle(cur, '::after');
                const navTop = document.querySelector('.tabs')!.getBoundingClientRect().top;
                return { labelTop: lab.top, labelBottom: lab.bottom, barBottom: parseFloat(bar.bottom), navTop, content: bar.content };
              })(),
              cutOpen: (document.querySelector('details.cut') as HTMLDetailsElement | null)?.open,
              cutLine: document.querySelector('details.cut > summary')?.textContent,
              endAfterStories: document.querySelector('.end')!.getBoundingClientRect().top >= document.querySelector('.stories')!.getBoundingClientRect().bottom,
              wordmark: (() => {
                const a = document.querySelector('.wordmark')!;
                const span = a.querySelector('span')!;
                const probe = document.createElement('i');
                probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
                span.append(probe);
                const base = probe.getBoundingClientRect().top;
                probe.remove();
                return { gap: a.querySelector('svg')!.getBoundingClientRect().top - base };
              })(),
            };
          });
          if (w === 390) {
            claim('the lead lands high: its headline starts in the top third', facts.leadTop < 290, where, `${Math.round(facts.leadTop)}`);
            metrics[`leadTop${w}`] = Math.round(facts.leadTop);
            claim('the circled stet stays 12px or more from the screen edge', facts.saveRight >= 12, where, `${facts.saveRight}`);
            claim('the current tab is marked under its label, not on the nav edge', !!facts.nav && facts.nav.barBottom === 0 && facts.nav.labelTop > facts.nav.navTop + 4, where, JSON.stringify(facts.nav));
          }
          claim('evidence in plain words', facts.evidence.every((e) => ['Full text read', 'Part of the text read', 'From the listing only'].includes(e ?? '')), where, facts.evidence.join(', '));
          claim('primary source: a link 44px tall with an outbound mark', facts.primary.every((x) => x.h >= 44 && x.ext && x.underline), where, JSON.stringify(facts.primary));
          claim('other sources counted apart from the link', facts.merged.filter((m) => /Merged with \d+ other sources?/.test(m)).length === fresh.stories.filter((x: Ed) => x.alsoIn.length).length, where);
          const expect = fresh.stories.map((x: Ed) => `Save: ${deltaText(x.delta).replace(/`/g, '')}`);
          claim('save buttons named from the visible sentence', JSON.stringify(facts.names) === JSON.stringify(expect), where, `${facts.names[0]} vs ${expect[0]}`);
          claim('save reads "Save" on stories and cut items', facts.words.length === fresh.stories.length + fresh.trims.length && facts.words.every((x) => x === 'Save'), where, `${facts.words.length}`);
          claim('no "new:" spliced into a headline', facts.h2.every((h) => !/new:/.test(h)), where);
          claim('one time zone: times carry the edition zone once', facts.times.filter((t) => /\d\d:\d\d/.test(t)).every((t) => t.split(ZONE_NAME).length === 2) && !/\bUTC\b/.test(facts.body), where, facts.times.join(' | '));
          claim('struck words readable (4.5:1)', contrast(facts.struck, facts.bg) >= 4.5, where, contrast(facts.struck, facts.bg).toFixed(2));
          claim('the edition ends at the end sign; what was cut is closed', facts.endAfterStories && facts.cutOpen === false && facts.cutLine === `${fresh.counts.cut} items were cut to make it`, where, `${facts.cutOpen} ${facts.cutLine}`);
          claim('wordmark dots sit just under the letters', facts.wordmark.gap >= 2 && facts.wordmark.gap <= 8, where, `${facts.wordmark.gap}`);
          metrics.wordmarkDotGap = facts.wordmark.gap;
          await shot(p, `today-first-${tag}`);

          // the end, centred: on the screen on a phone, over the column on a wide screen
          await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await p.waitForTimeout(120);
          const end = await p.evaluate(() => {
            const m = document.querySelector('.endmark')!.getBoundingClientRect();
            const col = document.querySelector('.story .delta')!.getBoundingClientRect();
            const s = document.querySelector('details.cut > summary')!.getBoundingClientRect();
            return { mark: (m.left + m.right) / 2, sum: (s.left + s.right) / 2, col: (col.left + col.right) / 2, screen: innerWidth / 2 };
          });
          const centre = w < 1000 ? end.screen : end.col;
          claim('end sign centred (screen on a phone, column when wide)', Math.abs(end.mark - centre) <= 1.5 && Math.abs(end.sum - centre) <= 1.5, where, JSON.stringify(end));
          await shot(p, `today-end-${tag}`);

          // what was cut, opened
          await p.locator('details.cut > summary').click();
          await p.waitForTimeout(350);
          const cut = await p.evaluate(() => {
            const trims = [...document.querySelectorAll('.trim')];
            const bg = getComputedStyle(document.body).backgroundColor;
            return {
              titles: trims.map((t) => {
                const title = t.querySelector<HTMLElement>('.trim-title')!;
                const a = title.querySelector('a')!;
                const why = t.querySelector('.trim-why')!.getBoundingClientRect();
                const lh = parseFloat(getComputedStyle(title).lineHeight);
                return {
                  lines: Math.round(title.getBoundingClientRect().height / lh),
                  underline: getComputedStyle(a).textDecorationLine.includes('underline'),
                  color: getComputedStyle(title).color,
                  below: why.top - title.getBoundingClientRect().bottom,
                };
              }),
              bg,
              dele: [...document.querySelectorAll('.trim .dele-mark')].every((d) => !d.closest('button') && d.getAttribute('aria-hidden') === 'true'),
              rows: [...document.querySelectorAll('.noise tbody td')].map((x) => Number(x.textContent!.replace(/\D/g, ''))),
              total: Number(document.querySelector('.noise tfoot td')!.textContent!.replace(/\D/g, '')),
              intro: document.querySelector('.cut-intro')!.textContent,
              trimSaves: [...document.querySelectorAll('.trim .save')].map((b) => b.getBoundingClientRect().left),
              storySaves: [...document.querySelectorAll('.story .save')].map((b) => b.getBoundingClientRect().left),
            };
          });
          claim('cut titles: at most two lines, links that look like links', cut.titles.every((t) => t.lines <= 2 && t.underline), where, JSON.stringify(cut.titles.find((t) => t.lines > 2 || !t.underline)));
          claim('cut titles in readable ink (4.5:1)', cut.titles.every((t) => contrast(t.color, cut.bg) >= 4.5), where);
          claim('the reason sits directly below the title', cut.titles.every((t) => t.below >= -1 && t.below <= 8), where);
          claim('the dele beside a cut item is a mark, not a button', cut.dele, where);
          claim('routine counts add up to the total', cut.rows.reduce((a, b) => a + b, 0) === cut.total && cut.total === fresh.counts.routine, where, `${cut.rows.join('+')} = ${cut.total}`);
          claim('the cut list says what adds up to the total', !!cut.intro && cut.intro.includes(`${fresh.trims.length} items`) && cut.intro.includes(`${fresh.counts.routine} routine releases`), where, cut.intro ?? '');
          const allSaves = [...cut.trimSaves, ...cut.storySaves];
          claim('save controls share one axis', Math.max(...allSaves) - Math.min(...allSaves) <= 1, where, `${Math.min(...allSaves)}-${Math.max(...allSaves)}`);
          await scrollTo(p, '.cut-body', -80);
          await check(p, `today cut open ${tag}`);
          await shot(p, `today-cut-${tag}`);

          if (w >= 1000) {
            const geo = await p.evaluate(() => {
              const col = document.querySelector('.story .delta')!.getBoundingClientRect();
              const why = document.querySelector('.story .why')!.getBoundingClientRect();
              const notes = document.querySelector('.story .notes')!.getBoundingClientRect();
              const rule = (el: Element) => {
                const r = el.getBoundingClientRect();
                return [Math.round(r.left), Math.round(r.right)];
              };
              return {
                col: [col.left, col.right],
                whyWidth: why.width,
                notesLeft: notes.left,
                notesTop: notes.top,
                saveTop: document.querySelector('.story .save')!.getBoundingClientRect().top,
                rules: [rule(document.querySelector('.opener')!), rule(document.querySelector('.cut-body')!)],
                runhead: rule(document.querySelector('.runhead')!),
              };
            });
            claim('wide: the notes sit in the margin beside the story', geo.notesLeft > geo.col[1] + 40 && geo.notesTop > geo.saveTop, where, JSON.stringify(geo));
            claim('wide: the reading column keeps its measure', geo.whyWidth <= 700 && geo.whyWidth >= 600, where, `${geo.whyWidth}`);
            claim('wide: rules share one geometry', JSON.stringify(geo.rules[0]) === JSON.stringify(geo.rules[1]) && JSON.stringify(geo.rules[0]) === JSON.stringify(geo.runhead), where, JSON.stringify(geo.rules));
          }

          // expand: in the middle of the screen, and at the very bottom
          await p.locator('details.cut > summary').click();
          await p.waitForTimeout(250);
          const ex = await expand(p, CODE_STORY, `today expand ${tag}`, tag, false);
          await check(p, `today expanded ${tag}`);
          const split = await p.evaluate(() =>
            [...document.querySelectorAll('code.nb')]
              .filter((c) => {
                const r = document.createRange();
                r.selectNodeContents(c);
                return new Set([...r.getClientRects()].filter((x) => x.width > 0.5).map((x) => Math.round(x.top))).size > 1;
              })
              .map((c) => c.textContent),
          );
          claim('short code stays on one line at normal text sizes', !split.length, where, split.join(', '));
          await scrollTo(p, CODE_STORY);
          await shot(p, `today-expanded-${tag}`);
          await ex.summary.click();
          await p.waitForTimeout(300);
          claim('collapse closes', !(await ex.story.locator('.more').evaluate((d) => (d as HTMLDetailsElement).open)), where);
          await expand(p, GEMINI, `today expand low ${tag}`, tag, true);
          await shot(p, `today-expanded-low-${tag}`);
          // close from the end of the body: the control comes back into view
          await p.locator(`${GEMINI} .more-close`).click();
          await p.waitForTimeout(500);
          const back = await p.locator(`${GEMINI} .more > summary`).evaluate((el) => {
            const r = el.getBoundingClientRect();
            return { open: (el.parentElement as HTMLDetailsElement).open, top: r.top, bottom: r.bottom, focus: document.activeElement === el };
          });
          claim('close from the end returns to the control', !back.open && back.top >= 0 && back.bottom <= (await visibleBottom(p)) && back.focus, where, JSON.stringify(back));
        });
      });

    if (want('today-motion')) {
      // the opener draws once per edition per device, painted empty first, and only then
      await visit(390, 'light', '/', 'opener motion', async (p) => {
        const ff = await p.evaluate(() => (window as unknown as { __firstFrame: { animated: string[]; cssStrikes: number } }).__firstFrame);
        const first = await p.locator('.tally svg.marks path.draw').count();
        await shot(p, 'today-motion-first-frame-390-light');
        await p.reload({ waitUntil: 'networkidle' });
        const second = await p.locator('.tally svg.marks path.draw').count();
        const stories = await p.locator('.stories svg.marks path.draw').count();
        claim('opener: drawn once on the first look, painted empty first', first === 3 && second === 0 && stories === 0 && ff.animated.length === 1 && ff.cssStrikes === 0, 'opener motion', `first ${first}, second ${second}, stories ${stories}, ${JSON.stringify(ff)}`);
      }, { motion: true });
    }

    if (want('focus'))
      for (const w of [390, 1280]) {
        console.log(`focus ${w}`);
        await visit(w, 'light', '/', `focus ${w}`, async (p) => {
          await p.keyboard.press('Tab');
          const skip = await p.evaluate(() => ({ cls: document.activeElement?.className, visible: (document.activeElement as HTMLElement).getBoundingClientRect().top >= 0 }));
          claim('a skip link comes first', skip.cls === 'skip' && skip.visible, `focus ${w}`, JSON.stringify(skip));
          await shot(p, `focus-skip-${w}-light`);
          await p.keyboard.press('Enter');
          await p.waitForTimeout(100);
          claim('the skip link goes to the content', await p.evaluate(() => location.hash === '#content'), `focus ${w}`);
          await p.goto(BASE + '/', { waitUntil: 'networkidle' });
          let hidden = 0;
          let stops = 0;
          const seen: string[] = [];
          for (let i = 0; i < 90; i++) {
            await p.keyboard.press('Tab');
            const f = await p.evaluate(() => {
              const el = document.activeElement as HTMLElement;
              if (!el || el === document.body) return null;
              const r = el.getBoundingClientRect();
              const nav = document.querySelector('.tabs')!;
              const fixed = getComputedStyle(nav).position === 'fixed';
              const vb = fixed && !nav.contains(el) ? nav.getBoundingClientRect().top : innerHeight;
              return { name: `${el.tagName} ${el.className} ${el.textContent?.slice(0, 20)}`, ok: r.top >= 0 && r.bottom <= vb + 0.5, r: [Math.round(r.top), Math.round(r.bottom), Math.round(vb)] };
            });
            if (!f) break;
            stops++;
            if (!f.ok) {
              hidden++;
              seen.push(`${f.name} ${f.r}`);
            }
          }
          claim('focus never hidden under the navigation', hidden === 0 && stops > 15, `focus ${w}`, `${hidden} of ${stops}: ${seen.slice(0, 3).join('; ')}`);
          metrics[`focusStops${w}`] = stops;
        });
      }

    if (want('text')) {
      console.log('text 200%');
      // the system text size at 200%: everything is set in rem, so this is the root size
      for (const w of [390, 320]) {
        await visit(w, 'light', '/', `text-200 ${w}`, async (p) => {
          const where = `text-200 ${w}`;
          const gapAt100 = await p.evaluate(() => (() => {
            const a = document.querySelector('.wordmark')!;
            const span = a.querySelector('span')!;
            const probe = document.createElement('i');
            probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
            span.append(probe);
            const base = probe.getBoundingClientRect().top;
            probe.remove();
            return { gap: a.querySelector('svg')!.getBoundingClientRect().top - base };
              })().gap);
          await p.addStyleTag({ content: 'html { font-size: 200% !important; }' });
          await p.waitForTimeout(400);
          const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          claim('200%: no horizontal overflow', o <= 0, where, `${o}px`);
          const m = await p.evaluate(MARKS);
          claim('200%: marks on their words, loop and caret clear', !m.problems.length, where, m.problems.join(' | '));
          const words = await p.evaluate(WORDS);
          claim('200%: no word broken mid-word (each fits its column)', !words.length, where, words.slice(0, 4).join('; '));
          const head = await p.evaluate(() => {
            const wm = document.querySelector('.wordmark')!.getBoundingClientRect();
            const d = document.querySelector('.runhead-date')!.getBoundingClientRect();
            const overlap = !(wm.right <= d.left || d.right <= wm.left || wm.bottom <= d.top || d.bottom <= wm.top);
            const wmk = (() => {
                const a = document.querySelector('.wordmark')!;
                const span = a.querySelector('span')!;
                const probe = document.createElement('i');
                probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
                span.append(probe);
                const base = probe.getBoundingClientRect().top;
                probe.remove();
                return { gap: a.querySelector('svg')!.getBoundingClientRect().top - base };
              })();
            const h2 = document.querySelector('.story .delta')!.getBoundingClientRect();
            const save = document.querySelector('.story .save')!.getBoundingClientRect();
            const margin = getComputedStyle(document.documentElement).getPropertyValue('--margin').trim();
            return { overlap, dotsGap: wmk.gap, saveBelow: save.top >= h2.bottom - 1, h2Width: h2.width, margin };
          });
          claim('200%: the running head never collides', !head.overlap, where, JSON.stringify(head));
          claim('200%: the wordmark dots keep their distance', Math.abs(head.dotsGap - gapAt100) <= 2, where, `${gapAt100} -> ${head.dotsGap}`);
          claim('200%: the margin does not grow with the text', head.margin === '52px', where, head.margin);
          claim('200%: the save control drops below the headline', head.saveBelow, where, JSON.stringify(head));
          await shot(p, `text-200-first-${w}-light`);
          await scrollTo(p, '#ai-sdk-7-1');
          await shot(p, `text-200-story-${w}-light`);
          await p.locator(`${LEAD} .more > summary`).click();
          await p.waitForTimeout(300);
          const words2 = await p.evaluate(WORDS);
          claim('200%: no word broken mid-word in an opened story', !words2.length, where, words2.slice(0, 4).join('; '));
          await p.locator('details.cut > summary').click();
          await p.waitForTimeout(300);
          const words3 = await p.evaluate(WORDS);
          claim('200%: no word broken mid-word in what was cut', !words3.length, where, words3.slice(0, 4).join('; '));
          await scrollTo(p, '.trims');
          await shot(p, `text-200-cut-${w}-light`);
          if (w === 390)
            // marks follow wrapping as the width changes
            for (const width of [320, 600, 1280, 390]) {
              await p.setViewportSize({ width, height: 844 });
              await p.waitForTimeout(150);
              const mm = await p.evaluate(MARKS);
              claim('200%: marks follow a change of width', !mm.problems.length, `${where} at ${width}`, mm.problems.join(' | '));
            }
        });
      }
      await visit(390, 'light', '/', 'resize', async (p) => {
        for (const width of [320, 360, 414, 768, 1024, 1440, 1920]) {
          await p.setViewportSize({ width, height: 844 });
          await p.waitForTimeout(120);
          const mm = await p.evaluate(MARKS);
          claim('marks follow a change of width', !mm.problems.length, `resize ${width}`, mm.problems.join(' | '));
          const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          claim('no horizontal overflow', o <= 0, `resize ${width}`, `${o}px`);
          const words = await p.evaluate(WORDS);
          claim('no word broken mid-word', !words.length, `resize ${width}`, words.slice(0, 3).join('; '));
        }
      });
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
          const where = `saved ${tag}`;
          const story = p.locator(`${GEMINI} .save`);
          await story.click();
          await p.waitForTimeout(50);
          await p.locator('details.cut > summary').click();
          await p.waitForTimeout(300);
          const trim = p.locator('.trim').nth(4).locator('.save');
          await trim.click();
          await p.waitForTimeout(400);
          claim('save marks the story', (await story.getAttribute('aria-pressed')) === 'true' && (await story.locator('.stet-mark').isVisible()), where);
          await scrollTo(p, GEMINI, -40);
          await shot(p, `today-saved-story-${tag}`);
          await scrollTo(p, '.trim >> nth=4', -120);
          await shot(p, `today-saved-trim-${tag}`);
          await p.reload({ waitUntil: 'networkidle' });
          await p.waitForTimeout(200);
          claim('a save survives a reload', (await p.locator(`${GEMINI} .save`).getAttribute('aria-pressed')) === 'true', where);
          claim('the nav counts what is saved', (await p.locator('.tabs .count').textContent()) === '2', where);
          await check(p, `today after reload ${tag}`);
          // to Saved by the tab: a client-side navigation
          await p.locator('.tabs a[href="/saved"]').click();
          await p.locator('.saved-item').first().waitFor();
          await p.waitForTimeout(200);
          const list = await p.evaluate(() => ({
            items: [...document.querySelectorAll('.saved-item')].map((e) => e.textContent ?? ''),
            head: document.querySelector('.saved-head p')?.textContent ?? '',
            from: [...document.querySelectorAll('.saved-item .nb')]
              .filter((e) => /No\. \d/.test(e.textContent ?? ''))
              .map((e) => {
                const rg = document.createRange();
                rg.selectNodeContents(e);
                const tops = new Set([...rg.getClientRects()].filter((r) => r.width > 0.5).map((r) => Math.round(r.top)));
                return { text: e.textContent, lines: tops.size };
              }),
          }));
          claim('saved: newest first', list.items.length === 2 && list.items[0].includes('anthropic-sdk-python') && list.items[1].includes('Gemini'), where, list.items.map((t) => t.slice(0, 30)).join(' | '));
          claim('saved: "No. 1, 6 December" never breaks apart', list.from.length === 2 && list.from.every((f) => f.lines === 1 && /No\. 1, 6 December/.test(f.text ?? '')), where, JSON.stringify(list.from));
          claim('saved: the header counts the list', list.head.startsWith('2 items kept'), where, list.head);
          // the whole story is here: open it
          await p.locator(`.saved-item ${GEMINI} .more > summary`).click();
          await p.waitForTimeout(350);
          const body = await p.locator(`.saved-item ${GEMINI} .more-body`).textContent();
          claim('saved: the whole story opens on Saved', !!body && body.includes(fresh.stories[2].whatChanged.slice(0, 30).replace(/`/g, '')) && body.includes('Sources'), where, body?.slice(0, 60));
          await check(p, `saved-list ${tag}`);
          await p.locator(`.saved-item ${GEMINI} .more > summary`).click();
          await p.waitForTimeout(300);
          await p.evaluate(() => window.scrollTo(0, 0));
          await shot(p, `saved-list-${tag}`);
          // unsave: the item stays until the reader leaves, so a slip can be undone, and the header says so
          await p.locator('.saved-item').first().locator('.save').click();
          await p.waitForTimeout(150);
          const after = await p.evaluate(() => ({ n: document.querySelectorAll('.saved-item').length, head: document.querySelector('.saved-head p')?.textContent ?? '' }));
          claim('saved: an unsaved item stays listed until the reader leaves', after.n === 2, where);
          claim('saved: the header count matches the list after an unsave', /^1 item kept on this device, newest first; 1 just removed/.test(after.head), where, after.head);
          await shot(p, `saved-unsaved-${tag}`);
          await p.reload({ waitUntil: 'networkidle' });
          await p.locator('.saved-item').first().waitFor();
          claim('saved: gone after a reload', (await p.locator('.saved-item').count()) === 1, where);
        });
      });

    if (want('fail')) {
      console.log('failed save');
      // the device refuses to store anything
      await visit(390, 'light', '/', 'save-fail', async (p) => {
        await p.locator(`${LEAD} .save`).click();
        await p.waitForTimeout(300);
        const r = await p.evaluate(() => {
          const e = document.querySelector('#openai-anthropic-cryptography .save-error')!;
          const b = e.getBoundingClientRect();
          return { text: e.textContent, role: e.getAttribute('role'), visible: b.height > 0, pressed: document.querySelector('#openai-anthropic-cryptography .save')!.getAttribute('aria-pressed') };
        });
        claim('a failed save is said on screen and announced', !!r.text && r.text.startsWith('Not saved') && r.role === 'status' && r.visible && r.pressed === 'false', 'save-fail', JSON.stringify(r));
        await scrollTo(p, LEAD, -40);
        await shot(p, 'save-failed-390-light');
      }, {
        init: () => {
          IDBObjectStore.prototype.put = function () {
            throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          };
        },
      });
    }

    if (want('migrate')) {
      console.log('migrate');
      // an item saved by the first version (headline only) is kept, then made whole
      await visit(390, 'light', '/saved', 'migrate', async (p) => {
        const s = fresh.stories[1];
        await p.evaluate(
          async (v1) =>
            new Promise<void>((ok, no) => {
              const open = indexedDB.open('stet', 1);
              open.onupgradeneeded = () => open.result.createObjectStore('saved', { keyPath: 'id' });
              open.onsuccess = () => {
                const tx = open.result.transaction('saved', 'readwrite');
                tx.objectStore('saved').put(v1);
                tx.oncomplete = () => {
                  open.result.close();
                  localStorage.setItem('stet:saved-ids', JSON.stringify([v1.id]));
                  ok();
                };
                tx.onerror = () => no(tx.error);
              };
            }),
          { id: s.id, kind: 'story', savedAt: '2026-12-06T04:00:00.000Z', edition: { number: fresh.number, date: fresh.date }, title: s.headline, delta: s.delta, source: s.primary.name, url: s.primary.url },
        );
        await p.reload({ waitUntil: 'networkidle' });
        await p.locator('.saved-item').first().waitFor();
        const before = await p.locator('.saved-item').first().textContent();
        claim('migrate: a first-version item is kept and says what it has', !!before && before.includes('Saved before Stet kept whole stories'), 'migrate', before?.slice(0, 80));
        await shot(p, 'saved-legacy-390-light');
        await p.goto(BASE + '/', { waitUntil: 'networkidle' });
        await p.waitForTimeout(400);
        claim('migrate: shown saved on Today', (await p.locator(`${CODE_STORY} .save`).getAttribute('aria-pressed')) === 'true', 'migrate');
        await p.goto(BASE + '/saved', { waitUntil: 'networkidle' });
        await p.locator('.saved-item').first().waitFor();
        const whole = await p.evaluate(async () => {
          const db = await new Promise<IDBDatabase>((ok) => {
            const r = indexedDB.open('stet', 1);
            r.onsuccess = () => ok(r.result);
          });
          const all = await new Promise<{ story?: unknown; savedAt: string }[]>((ok) => {
            const r = db.transaction('saved').objectStore('saved').getAll();
            r.onsuccess = () => ok(r.result);
          });
          db.close();
          return { stored: all.map((x) => ({ whole: !!x.story, savedAt: x.savedAt })), text: document.querySelector('.saved-item')!.textContent ?? '' };
        });
        claim('migrate: made whole by its edition, save time kept', whole.stored.length === 1 && whole.stored[0].whole && whole.stored[0].savedAt === '2026-12-06T04:00:00.000Z' && whole.text.includes('Details and sources'), 'migrate', JSON.stringify(whole.stored));
      });
    }

    if (want('offline'))
      await each(async (w, s, tag) => {
        console.log(`offline ${tag}`);
        // one visit online, then no network: Today still loads, and says so; Saved reads whole
        await visit(w, s, '/', `offline-cached ${tag}`, async (p, ctx) => {
          const where = `offline-cached ${tag}`;
          await swReady(p);
          for (let i = 0; i < 50 && !(await hasKeptToday(p)); i++) await p.waitForTimeout(100);
          claim('offline: Today is kept by the service worker', await hasKeptToday(p), where);
          await p.locator(`${CODE_STORY} .save`).click();
          await p.waitForTimeout(300);
          await ctx.setOffline(true);
          await p.reload({ waitUntil: 'load' });
          await p.waitForTimeout(400);
          const state = await p.evaluate(() => ({
            offline: document.documentElement.hasAttribute('data-offline'),
            notice: (document.querySelector('.notice--offline') as HTMLElement | null)?.innerText ?? '',
            shown: (document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent != null,
            line: (document.querySelector('.edition-line') as HTMLElement).innerText,
            stories: document.querySelectorAll('.story').length,
          }));
          claim('offline: the notice says which time is the kept copy', state.offline && state.shown && /^No connection\. You are reading the copy this device kept at \d\d:\d\d GMT\+5 on \d+ December\.$/.test(state.notice), where, state.notice);
          claim('offline: the edition line says which time is the cutoff', /News from the 48 hours to \d\d:\d\d GMT\+5/.test(state.line), where, state.line);
          claim('offline: the stories are there', state.stories === fresh.stories.length, where);
          await check(p, where);
          await shot(p, `offline-cached-${tag}`);
          // Saved, offline: the whole story
          await p.goto(`${BASE}/saved`, { waitUntil: 'load' });
          await p.locator('.saved-item').first().waitFor();
          await p.locator(`.saved-item ${CODE_STORY} .more > summary`).click();
          await p.waitForTimeout(350);
          const body = (await p.locator(`.saved-item ${CODE_STORY} .more-body`).textContent()) ?? '';
          claim('offline: Saved shows the full text', body.includes(fresh.stories[1].whatChanged.slice(0, 30).replace(/`/g, '')) && body.includes(fresh.stories[1].details[0].slice(0, 20).replace(/`/g, '')), where, body.slice(0, 60));
          await check(p, `offline-saved ${tag}`);
          await shot(p, `offline-saved-${tag}`);
        });
        // the service worker is there, but holds no edition
        await visit(w, s, '/saved', `offline-empty ${tag}`, async (p, ctx) => {
          await swReady(p);
          await p.evaluate(async () => (await caches.open('stet-pages-1')).delete('/'));
          await ctx.setOffline(true);
          await p.goto(`${BASE}/`, { waitUntil: 'load' });
          await p.waitForTimeout(300);
          const h1 = await p.locator('h1').textContent();
          claim('offline with nothing kept: says so', !!h1?.startsWith('No connection'), `offline-empty ${tag}`, h1 ?? '');
          await check(p, `offline-empty ${tag}`);
          await shot(p, `offline-empty-${tag}`);
        });
      }, [390, 1280]);

    if (want('nav')) {
      console.log('nav: loading and retry');
      for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
        const tag = `${w}-${s}`;
        await visit(w, s, '/saved', `nav ${tag}`, async (p, ctx) => {
          // a slow Today: the loading line appears, then the page
          await p.route('**/__data.json*', async (route) => {
            await new Promise((r) => setTimeout(r, 1500));
            await route.continue();
          });
          await p.locator('.tabs a[href="/"]').click();
          await p.waitForTimeout(700);
          const loading = await p.locator('.loading span').textContent().catch(() => null);
          claim('loading: a slow page says it is loading', loading === 'Loading Today', `nav ${tag}`, String(loading));
          await shot(p, `loading-${tag}`);
          await p.locator('.tally').waitFor();
          await p.waitForTimeout(200);
          claim('loading: the line goes when the page arrives', (await p.locator('.loading span').count()) === 0, `nav ${tag}`);
          await check(p, `nav today ${tag}`);
          await p.unroute('**/__data.json*');
          // a failed load: says so, offers to try again, and the retry works
          await p.locator('.tabs a[href="/saved"]').click();
          await p.locator('.saved-head').waitFor();
          await ctx.setOffline(true);
          await p.locator('.tabs a[href="/"]').click();
          await p.locator('.retry').waitFor({ timeout: 5000 }).catch(() => {});
          const err = await p.evaluate(() => ({ h1: document.querySelector('h1')?.textContent, retry: !!document.querySelector('.retry') }));
          claim('retry: a failed load says so and offers to try again', err.h1 === 'This page did not load.' && err.retry, `nav ${tag}`, JSON.stringify(err));
          await check(p, `nav failed ${tag}`, { marks: false });
          await shot(p, `retry-${tag}`);
          await ctx.setOffline(false);
          await p.locator('.retry').click();
          await p.locator('.tally').waitFor({ timeout: 5000 }).catch(() => {});
          claim('retry: trying again loads Today', (await p.locator('.tally').count()) === 1, `nav ${tag}`);
        });
      }
    }

    if (want('nojs'))
      for (const w of WIDTHS) {
        console.log(`nojs ${w}`);
        await visit(w, 'light', '/', `nojs ${w}`, async (p) => {
          const r = await p.evaluate(() => ({
            del: getComputedStyle(document.querySelector('.story del')!).textDecorationLine,
            caret: getComputedStyle(document.querySelector('.story ins')!, '::before').content,
            stories: document.querySelectorAll('.story').length,
          }));
          claim('without JavaScript: printed marks, every story', r.del === 'line-through' && r.caret !== 'none' && r.stories === fixture.stories.length, `nojs ${w}`, JSON.stringify(r));
          await check(p, `nojs ${w}`, { marks: false });
          await shot(p, `nojs-first-${w}-light`);
        }, { js: false });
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
            out.inline = document.getElementById('stet-marks')?.textContent?.length ?? 0;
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
      const html = Buffer.from(await (await fetch(BASE + '/')).arrayBuffer());
      const inline = html.toString().match(/<script id="stet-marks">([\s\S]*?)<\/script>/)?.[1] ?? '';
      const payload = html.toString().match(/data: \[([\s\S]*?)\],\s*form/)?.[1] ?? '';
      const wire = await wireBytes('/');
      metrics.js = { files: scripts.size, raw, gzip: gz, brotli: br, inlineMarks: { raw: inline.length, brotli: brotliCompressSync(Buffer.from(inline)).length }, totalBrotliWithInline: br + brotliCompressSync(Buffer.from(inline)).length };
      metrics.coldLoad390 = { runs: paints.length, ttfb: median('ttfb'), firstPaint: median('first-paint'), firstContentfulPaint: median('first-contentful-paint'), domContentLoaded: median('domContentLoaded'), cls: Math.max(...paints.map((x) => x.cls)) };
      metrics.html = { raw: html.byteLength, overTheWire: wire.bytes, encoding: wire.encoding, hydrationPayload: payload.length };
      claim('JavaScript for Today under 60 KB compressed (inline marks included)', br + brotliCompressSync(Buffer.from(inline)).length < 60_000, 'measure', `${br}`);
      claim('HTML served compressed', wire.encoding === 'br' && wire.bytes < html.byteLength / 3, 'measure', JSON.stringify(wire));
      console.log(JSON.stringify(metrics, null, 2));
    }
  }

  // every kind of delta: stet dots, a lone strike, the gaps
  if (want('kinds')) {
    await serve(dirs.kinds);
    await each(async (w, s, tag) => {
      console.log(`kinds ${tag}`);
      await visit(w, s, '/', `kinds ${tag}`, async (p) => {
        const r = await check(p, `kinds ${tag}`);
        const n = await p.evaluate(() => ({ dots: document.querySelectorAll('svg.marks path.dots').length, keep: document.querySelectorAll('.keep').length }));
        claim('words that stand carry stet dots', n.keep === 1 && n.dots >= 1, `kinds ${tag}`, JSON.stringify(n));
        void r;
        await scrollTo(p, '#codex-cli-0-174-0', -20);
        await shot(p, `kinds-${tag}`);
      });
    }, [390, 1280]);
  }

  // the next day: yesterday's saved story is still whole
  if (want('tomorrow')) {
    console.log('tomorrow');
    await serve(dirs.fresh);
    const ctx = await context(browser, 390, 'light');
    try {
      const p = await ctx.newPage();
      watch(p, 'tomorrow');
      await p.goto(BASE + '/', { waitUntil: 'networkidle' });
      await p.locator(`${LEAD} .save`).click();
      await p.waitForTimeout(300);
      await serve(dirs.next);
      await p.reload({ waitUntil: 'networkidle' });
      claim('tomorrow: the new edition replaced today', (await p.locator(LEAD).count()) === 0, 'tomorrow');
      await p.goto(BASE + '/saved', { waitUntil: 'networkidle' });
      await p.locator('.saved-item').first().waitFor();
      await p.locator(`.saved-item ${LEAD} .more > summary`).click();
      await p.waitForTimeout(350);
      const body = (await p.locator(`.saved-item ${LEAD} .more-body`).textContent()) ?? '';
      claim("tomorrow: yesterday's saved story reads whole", body.includes(fresh.stories[0].whatChanged.slice(0, 30)), 'tomorrow', body.slice(0, 60));
      await shot(p, 'saved-next-day-390-light');
    } finally {
      await ctx.close();
    }
  }

  // the other server states
  const states: [string, string, string][] = [
    ['stale', dirs.stale, 'This is the edition of'],
    ['none', dirs.none, 'No edition yet'],
    ['invalid', dirs.invalid, 'failed its checks'],
    ['fallback', dirs.fallback, 'this is the last good one'],
  ];
  for (const [name, dir, text] of states) {
    if (!want(name)) continue;
    await serve(dir);
    await each(async (w, s, tag) => {
      console.log(`${name} ${tag}`);
      await visit(w, s, '/', `${name} ${tag}`, async (p) => {
        const body = (await p.locator('main').textContent()) ?? '';
        claim(`state ${name}: says so`, body.includes(text), `${name} ${tag}`, `missing "${text}"`);
        claim('states speak to the reader: no server command', !/pnpm|npm run|run .* on the server/.test(body), `${name} ${tag}`);
        if (name === 'none') claim('no edition: no caret pointing at nothing', (await p.locator('main svg').count()) === 0, `${name} ${tag}`);
        if (name === 'invalid' || name === 'fallback') {
          await p.locator('.problems summary').click();
          await p.waitForTimeout(100);
        }
        await check(p, `${name} ${tag}`);
        await shot(p, `${name}-${tag}`, name === 'none' || name === 'invalid');
      });
    }, [390, 1280]);
  }

  if (want('real')) {
    let problems: string[] = ['no data/editions/latest.json yet'];
    try {
      problems = existsSync(realFile) ? validateEdition(JSON.parse(readFileSync(realFile, 'utf8'))) : problems;
    } catch (e) {
      problems = [(e as Error).message];
    }
    if (problems.length) console.log(`real: the pipeline's edition is not valid yet, skipped (${problems[0]})`);
    else {
      await serve(realDir);
      await each(async (w, s, tag) => {
        console.log(`real ${tag}`);
        await visit(w, s, '/', `real ${tag}`, async (p) => {
          await check(p, `real ${tag}`);
          await shot(p, `real-first-${tag}`);
          if (w === 390) {
            await p.locator('details.cut > summary').click();
            await p.waitForTimeout(300);
            const h = await p.evaluate(() => document.documentElement.scrollHeight);
            for (let y = 0, i = 1; y < h; y += 1600, i++) {
              await p.screenshot({ path: join(shots, `real-page-${tag}-${i}.png`), fullPage: true, clip: { x: 0, y, width: w, height: Math.min(1600, h - y) } });
            }
          }
        });
      });
    }
  }
} finally {
  await browser.close();
  await stop();
  rmSync(tmp, { recursive: true, force: true });
}

writeFileSync(join(shots, 'walk.json'), JSON.stringify({ at: new Date().toISOString(), failures, claims, metrics }, null, 2));
const tally = Object.entries(claims).map(([k, v]) => `${v.fail ? 'FAIL' : 'ok  '} ${k} (${v.pass}${v.fail ? `, ${v.fail} failed` : ''})`);
console.log('\n' + tally.join('\n'));
console.log(failures.length ? `\n${failures.length} failures` : '\nwalk passed');
process.exit(failures.length ? 1 : 0);
