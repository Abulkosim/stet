// The walk: every state of the app, at 320, 390, 1280 and 1600 wide, light and dark, on the
// built server (server.js), with data laid out as the pipeline publishes it (a manifest
// naming each edition file and its digest). Takes a named screenshot of each into web/shots/ and fails
// on console errors, horizontal overflow, any layout shift, marks off their words or
// touching each other, small targets, and every claim the review fixes make (see the
// `claim` calls: each is one assertion, listed in shots/walk.json).
//
//   pnpm build && pnpm walk            all states
//   pnpm walk --only=today,saved       states whose name starts with these
//   STET_WALK_REAL=<dir> pnpm walk --only=real    the real section on another data folder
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
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { launch } from './browser.ts';
import { fragmentProblems } from './fragment.ts';
import { validateEdition, deltaText } from '../../shared/edition.ts';
import { deltaParts, spoken } from '../src/lib/edition/delta.ts';
import { validateManifest, MANIFEST_SCHEMA } from '../../shared/manifest.ts';
import { createHash } from 'node:crypto';
import { widen } from './walk-widen.ts';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(web, 'shots');
const PORT = Number(process.env.STET_WALK_PORT ?? 5312);
const BASE = `http://127.0.0.1:${PORT}`;
const only = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean);
const want = (name: string) => !only.length || only.some((o) => name.startsWith(o));

const WIDTHS = [320, 390, 768, 1280, 1600] as const;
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
let outboundChecked = 0;

if (!existsSync(join(web, 'build/handler.js'))) {
  console.error('No build. Run `pnpm build` first.');
  process.exit(1);
}
mkdirSync(shots, { recursive: true });

// ------------------------------------------------------------------ data folders, one per state

type Ed = ReturnType<typeof JSON.parse>;
const fixture: Ed = JSON.parse(readFileSync(join(web, 'tests/fixtures/edition.json'), 'utf8'));
const tmp = mkdtempSync(join(tmpdir(), 'stet-walk-'));
const sha = (b: string) => createHash('sha256').update(b).digest('hex');
/**
 * A data folder as the pipeline publishes it: each edition in archive/, named by its run,
 * and manifest.json naming the current one and its digest, then the earlier ones.
 * Every edition the walk serves is valid, except the ones that are broken on purpose.
 * `manifest: false` writes none; a string is written as the manifest, as it is.
 */
function dataDir(name: string, eds: Ed[], opts: { manifest?: false | string; tamper?: boolean } = {}): string {
  const dir = join(tmp, name);
  mkdirSync(join(dir, 'editions'), { recursive: true });
  const published = eds.map((v, i) => {
    const { __broken, ...body } = v as Ed;
    const problems = validateEdition(body);
    if (problems.length && !__broken) throw new Error(`walk data ${name}[${i}] is not valid: ${problems.join('; ')}`);
    const json = JSON.stringify(body);
    const rel = `archive/${body.date}/run-${i}.json`;
    mkdirSync(join(dir, 'editions/archive', body.date), { recursive: true });
    // tamper: the current file changes after its digest was taken
    writeFileSync(join(dir, 'editions', rel), i === 0 && opts.tamper ? json.replace('"number":', '"number": ') : json);
    const pv = `archive/${body.date}/run-${i}.provenance.json`;
    writeFileSync(join(dir, 'editions', pv), '{}');
    return { date: body.date, number: body.number, runId: `run-${i}`, generatedAt: body.generatedAt, edition: { file: rel, sha256: sha(json) }, provenance: { file: pv, sha256: sha('{}') } };
  });
  if (opts.manifest === false) return dir;
  const m = typeof opts.manifest === 'string' ? opts.manifest : JSON.stringify({ schema: MANIFEST_SCHEMA, ...published[0], previous: published.slice(1) });
  if (typeof opts.manifest !== 'string' && validateManifest(JSON.parse(m)).length) throw new Error(`walk manifest ${name} is not valid`);
  writeFileSync(join(dir, 'editions/manifest.json'), m);
  return dir;
}
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
// The fresh edition is set in the owner's zone, so every time on screen must read in it.
const ZONE = 'Asia/Tashkent';
const ZONE_NAME = 'GMT+5';
const fresh = { ...fixture, timezone: ZONE, date: '2026-12-06', generatedAt: hoursAgo(1) };
const yesterday = { ...fresh, date: '2026-12-05', generatedAt: hoursAgo(26) };
const broken = structuredClone(fresh);
broken.stories[0].delta.segments = broken.stories[0].delta.segments.filter((g: { t: string }) => g.t !== 'del');
broken.counts.kept = 7;
broken.__broken = true;
// every kind of delta, with stet dots and a lone strike (tests/fixtures/kinds.json, written by make-fixture.ts)
const kinds = structuredClone(fresh);
const kindDeltas: Record<string, Ed> = JSON.parse(readFileSync(join(web, 'tests/fixtures/kinds.json'), 'utf8')).stories;
for (const st of kinds.stories) if (kindDeltas[st.id]) st.delta = kindDeltas[st.id];
const REMOVED_ID = `#${Object.keys(kindDeltas).find((k) => kindDeltas[k].kind === 'removed')}`;
// the next day's edition: a different number, without the stories saved the day before
const next = structuredClone(fresh);
next.number = 2;
next.date = '2026-12-07';
next.stories = next.stories.slice(3);
// the rest of it points only at stories it has
{
  const ids = new Set(next.stories.map((x: Ed) => x.id));
  for (const sec of next.rest ?? []) for (const it of sec.items) if (it.storyId && !ids.has(it.storyId)) delete it.storyId;
}
next.counts.kept = 3;
next.counts.merged += 3;
// a long cut list, as the pipeline now writes it: every item not kept has a row, and
// many share a short reason
const long = structuredClone(fresh);
{
  const reasons = ['minor update', 'ranked below the stories kept', 'outside the topics', 'roundup of older news', 'duplicate of a story above'];
  // the first reason is shared by more than eight rows, as "below the cut on substance" is in the pipeline's editions
  const extra = Array.from({ length: 16 }, (_, i) => ({
    id: `trim-long-${i}`,
    title: [`Vercel AI Gateway adds model fallbacks for region ${i}`, `uv 0.13.${i}`, `Hugging Face Spaces gets persistent storage tier ${i}`, `LangGraph Platform: cron jobs for long-running agents, part ${i}`][i % 4],
    source: ['Vercel blog + changelog', 'astral-sh/uv releases', 'Hugging Face blog', 'LangChain blog'][i % 4],
    kind: 'post',
    url: `https://example.com/long/${i}`,
    why: i < 8 ? reasons[0] : reasons[i % reasons.length],
  }));
  long.trims = [...long.trims.map((t: Ed, i: number) => ({ ...t, why: i % 3 ? reasons[i % reasons.length] : t.why })), ...extra];
  long.counts.cut = long.trims.length + long.counts.routine;
  long.counts.merged -= extra.length;
}
// review 3, R15: an edition where nothing was cut or merged: every item seen was kept
const uncut = structuredClone(fresh);
uncut.trims = [];
uncut.noise = [];
uncut.counts = { ...uncut.counts, routine: 0, cut: 0, merged: 0, itemsSeen: uncut.counts.kept };
const dirs = {
  fresh: dataDir('fresh', [fresh]),
  next: dataDir('next', [next, fresh]),
  kinds: dataDir('kinds', [kinds]),
  long: dataDir('long', [long]),
  older: dataDir('older', [yesterday]),
  uncut: dataDir('uncut', [uncut]),
  stale: dataDir('stale', [{ ...fresh, generatedAt: hoursAgo(50) }]),
  none: dataDir('none', [fresh], { manifest: false }),
  invalid: dataDir('invalid', [broken]),
  fallback: dataDir('fallback', [broken, yesterday]),
  digest: dataDir('digest', [fresh, yesterday], { tamper: true }),
  damaged: dataDir('damaged', [fresh], { manifest: '{"schema": 2, "date": "2026-12-06", ' }),
};
// the pipeline's data folder; STET_WALK_REAL points the walk at another one laid out the same way
const realDir = resolve(process.env.STET_WALK_REAL ?? resolve(web, '../data'));
const realManifest = join(realDir, 'editions/manifest.json');
let realEdition: Ed = null;

// ------------------------------------------------------------------ server

let server: ChildProcess | null = null;
async function serve(dataDirPath: string, opts: { key?: string } = {}) {
  await stop();
  server = spawn(process.execPath, ['server.js'], {
    cwd: web,
    // the owner key is made up for the walk (WALK_KEY), or none: writes off
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ORIGIN: BASE, STET_DATA_DIR: dataDirPath, STET_FIXTURE: '1', STET_OWNER_KEY: opts.key ?? '' },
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
    viewport: { width, height: width < 700 ? 844 : width < 1000 ? 1024 : 900 },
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
    // the page the server sent must be the page the app hydrates, or it is thrown away and built again
    if (/hydration_mismatch/.test(m.text())) fail(where, `hydration mismatch: ${m.text()}`);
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
  /** How far a character's ink rises above the baseline, in its element's font. */
  const ctx2 = document.createElement('canvas').getContext('2d')!;
  const inkAscent = (el: Element, ch: string) => {
    const cs = getComputedStyle(el);
    ctx2.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return ctx2.measureText(ch).actualBoundingBoxAscent;
  };
  /** The first visible character after a struck phrase, in the same block. */
  const afterText = (host: Element, del: Element) => {
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let past = false;
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (!past) {
        if (del.contains(t) || !(del.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        past = true;
      }
      if (t.parentElement?.closest('.vh')) continue;
      const c = t.data.trimStart()[0];
      if (c) return c;
    }
    return '';
  };
  /** Distance from the top of a line's text box to its baseline, in an element's font. */
  const ascentOf = (el: Element) => {
    const cs = getComputedStyle(el);
    const box = document.createElement('div');
    box.style.cssText = `position:absolute;left:0;top:0;visibility:hidden;white-space:nowrap;font:${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const span = document.createElement('span');
    const foot = document.createElement('i');
    foot.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    span.append('x', foot);
    box.append(span);
    document.body.append(box);
    const a = foot.getBoundingClientRect().top - span.getBoundingClientRect().top;
    box.remove();
    return a;
  };
  /** The baseline of an element's last line (or its first), in the coordinates of its block. */
  const baseline = (el: Element, first = false) => {
    const o = el.closest('[data-marks]')!.getBoundingClientRect();
    const ls = lines(el, o);
    const l = first ? ls[0] : ls[ls.length - 1];
    return l.top + ascentOf(el);
  };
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
        // review N8: the strike starts at the first struck letter, not in the space before it
        if (b.x > l.left + fs * 0.05 + 0.5 || b.x < l.left - fs * 0.02 - 0.5) problems.push(`${name}: strike starts at ${b.x.toFixed(1)}, words at ${l.left.toFixed(1)} (${((b.x - l.left) / fs).toFixed(2)} em)`);
        if (b.x + b.width < l.right - 1 || b.x + b.width > l.right + fs * 0.7) problems.push(`${name}: strike ends at ${r(b.x + b.width)}, words at ${r(l.right)}`);
        const bottom = b.y + b.height;
        if (bottom < l.top + (l.bottom - l.top) * 0.3 || bottom > l.bottom) problems.push(`${name}: strike at y ${r(bottom)} is off the line ${r(l.top)}-${r(l.bottom)}`);
      }
      // the loop is clear of whatever letter comes next on its line
      const loop = loops[di];
      const lastI = g.map((x) => x.mark).lastIndexOf(del);
      const after = g[lastI + 1];
      const gap = Math.max(1.5, fs * 0.06);
      // a full stop or comma sits low, under the loop: it must clear the loop from below
      const ch = after ? afterText(host, del) : '';
      if (loop && after && sameLine(after, loop) && after.mark !== del && /[.,;:!?]/.test(ch)) {
        // the punctuation's own ink, measured in its font: the loop is clear of it, above or beside
        const base = baseline(del);
        const top = base - inkAscent(del, ch);
        const dv = top - loop.bottom;
        const dh = after.left - loop.right;
        const d = Math.max(dv, dh);
        const need = Math.max(gap, fs * 0.08);
        gaps++;
        minGap = Math.min(minGap, d / fs);
        if (d < need) problems.push(`${name}: the loop is ${dv.toFixed(1)}px above and ${dh.toFixed(1)}px beside the "${ch}" after it (needs ${need.toFixed(1)})`);
      } else if (loop && after && sameLine(after, loop) && after.mark !== del) {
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
      // raised so it reads as attached to the first inserted word: the apex above the
      // baseline, the legs ending in the descender room (review, pencil precision)
      const base = baseline(ins, true);
      if (c.raw.y > base - fs * 0.12 + 0.5 || c.raw.y < base - fs * 0.3) problems.push(`${name}: caret apex ${((base - c.raw.y) / fs).toFixed(2)} em above the baseline (wants 0.12 to 0.3)`);
      if (c.raw.y + c.raw.height > base + fs * 0.25 + 0.5) problems.push(`${name}: caret legs reach ${((c.raw.y + c.raw.height - base) / fs).toFixed(2)} em below the baseline`);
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
      // review N9: an insert that starts a line keeps the text edge; its caret hangs in the gutter
      const prev = g[fi - 1];
      if (firstGlyph && (!prev || !sameLine(prev, firstGlyph))) {
        const edge = parseFloat(getComputedStyle(host).paddingLeft) || 0;
        if (Math.abs(firstGlyph.left - edge) > 1) problems.push(`${name}: an insert that starts a line is set in by ${(firstGlyph.left - edge).toFixed(1)}px from the text edge`);
        if (o.left + c.left < 0) problems.push(`${name}: the caret hangs off the screen`);
      }
      // the letter before the insert, struck or not, is clear of the caret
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
        // a proofreader's dots: round, spaced, under the words; not a dotted underline
        // one row of dots per line that stands, under that line's baseline
        const path = svg.querySelectorAll<SVGPathElement>('path.dots')[ki - 1];
        const xs = [...(path.getAttribute('d') ?? '').matchAll(/M([\d.-]+) ([\d.-]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
        const base = l.top + ascentOf(keep);
        if (xs.some(([, y]) => y < base + fs * 0.18)) problems.push(`${name}: stet dots sit on the baseline, like an underline`);
        const steps = xs.slice(1).map(([x], i) => (x - xs[i][0]) / fs);
        const sw = parseFloat(path.getAttribute('stroke-width') ?? '0') / fs;
        if (steps.some((st) => st < 0.45 || st > 0.85)) problems.push(`${name}: stet dots ${steps.map((x) => x.toFixed(2)).join(', ')} em apart (wants 0.45 to 0.85)`);
        if (sw < 0.1) problems.push(`${name}: stet dots ${sw.toFixed(3)} em across, specks rather than dots`);
        if (getComputedStyle(path).stroke !== getComputedStyle(svg).stroke) problems.push(`${name}: stet dots not in pencil`);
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

/**
 * Words broken across two lines: each word (letters and digits between spaces, hyphens,
 * slashes and punctuation of the source) whose letters sit on more than one line. Code is
 * left out: it has break points of its own. A word broken where the source has no hyphen
 * is either hyphenated by the browser or split without a hyphen; `hyphens` says which.
 */
const BREAKS = () => {
  const out: { word: string; hyphens: string; in: string }[] = [];
  const rg = document.createRange();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
    const el = t.parentElement;
    if (!el || el.closest('.vh, code, script, style, svg, [hidden]') || !el.getClientRects().length) continue;
    const hy = getComputedStyle(el).hyphens;
    for (const m of t.data.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*[\p{L}\p{N}]/gu)) {
      rg.setStart(t, m.index!);
      rg.setEnd(t, m.index! + m[0].length);
      const rects = [...rg.getClientRects()].filter((x) => x.width > 0.5);
      if (rects.length < 2) continue;
      const lines = new Set(rects.map((x) => Math.round((x.top + x.bottom) / 2 / 4)));
      if (lines.size > 1) out.push({ word: m[0], hyphens: hy, in: (el.closest('[class]') as HTMLElement | null)?.className ?? el.tagName });
    }
  }
  return out;
};

/**
 * Each outbound mark sits on the line of the word before it, just after it: never alone
 * at the start of a line, never thrown to the far edge of its column.
 */
const OUTBOUND = () => {
  const out: string[] = [];
  let n = 0;
  for (const ext of document.querySelectorAll<SVGElement>('svg.ext')) {
    const r = ext.getBoundingClientRect();
    if (!r.width) continue;
    // the last letter before the mark, in document order
    const host = ext.closest('a')!;
    // a cut title: its own mark went with the hidden words; the copy follows the ellipsis
    const clampBox = ext.closest<HTMLElement>('.trim-title');
    const cut = clampBox && (() => {
      const o = clampBox.getBoundingClientRect();
      let end: DOMRect | null = null;
      let hidden = false;
      const rg = document.createRange();
      const tw = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      for (let t = tw.nextNode() as Text | null; t; t = tw.nextNode() as Text | null) {
        if (!t.data.trim()) continue;
        rg.selectNodeContents(t);
        for (const x of rg.getClientRects()) {
          if (x.width <= 0.5) continue;
          if (x.top >= o.bottom - 1) hidden = true;
          else if (!end || x.top > end.top + 1 || (Math.abs(x.top - end.top) <= 1 && x.right > end.right)) end = x;
        }
      }
      return hidden && end ? { o, end } : null;
    })();
    if (clampBox && (cut ? !ext.classList.contains('ext-cut') : ext.classList.contains('ext-cut'))) {
      if (!cut) out.push(`"${host.textContent?.trim().slice(0, 24)}": a second mark on a title that is not cut off`);
      continue;
    }
    if (cut) {
      const { o, end } = cut;
      const cs = getComputedStyle(clampBox!);
      const fs = parseFloat(cs.fontSize);
      const c2 = document.createElement('canvas').getContext('2d')!;
      c2.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const ellEnd = Math.min(end.right + c2.measureText('\u2026').width, o.right - parseFloat(cs.paddingRight));
      n++;
      const dx = r.left - ellEnd;
      const inside = r.right <= o.right + 0.5 && r.bottom <= o.bottom + 0.5;
      const sameLine = Math.abs((r.top + r.bottom) / 2 - (end.top + end.bottom) / 2) < end.height / 2;
      if (!sameLine || !inside || dx < 0 || dx > fs * 0.6) out.push(`cut title "${host.textContent?.trim().slice(0, 24)}": mark ${Math.round(dx)}px after the ellipsis${sameLine ? '' : ', on another line'}${inside ? '' : ', clipped'}`);
      continue;
    }
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh') || !t.data.trim()) continue;
      if (ext.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING) last = t;
    }
    if (!last) continue;
    const end = last.data.trimEnd().length;
    const cr = document.createRange();
    cr.setStart(last, end - 1);
    cr.setEnd(last, end);
    const c = cr.getBoundingClientRect();
    if (!c.width) continue; // clamped away, with its word
    n++;
    const fs = parseFloat(getComputedStyle(host).fontSize);
    const dx = r.left - c.right;
    const sameLine = Math.abs((r.top + r.bottom) / 2 - (c.top + c.bottom) / 2) < c.height / 2;
    if (!sameLine || dx < 0 || dx > fs * 0.6) out.push(`"${host.textContent?.trim().slice(-24)}": mark ${Math.round(dx)}px after its word${sameLine ? '' : ', on another line'}`);
  }
  // (without JavaScript there is no copy: a cut-off title's mark goes with its hidden words)
  for (const t of document.querySelectorAll<HTMLElement>('.trim-title')) {
    if (!t.getClientRects().length || !document.documentElement.hasAttribute('data-js')) continue;
    const o = t.getBoundingClientRect();
    const rg = document.createRange();
    rg.selectNodeContents(t);
    const hidden = [...rg.getClientRects()].some((x) => x.width > 0.5 && x.top >= o.bottom - 1);
    if (hidden && !(t.querySelector('svg.ext-cut')?.getBoundingClientRect().width)) out.push(`cut title "${t.textContent?.slice(0, 24)}" shows no outbound mark`);
  }
  return { n, out };
};

/**
 * Lines of text that sit on each other (review N1: a selector too broad set a source name
 * over itself). In each block, two pieces of text on different lines that share columns
 * must not share more than a quarter of their height.
 */
const OVERLAP = () => {
  const out: string[] = [];
  const rg = document.createRange();
  for (const b of document.querySelectorAll<HTMLElement>('.sources li, .notes > p, .trim, .edition-line, .saved-head, .cut-intro, .account, .runhead, .end, .more-body > p, .facts li, .state > p, .state > div > p, .why, .group-why, .notice')) {
    if (!b.getClientRects().length) continue;
    const rects: DOMRect[] = [];
    const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      // (a closed <details> keeps laying out its body in Chromium, but none of it is on screen)
      if (!t.data.trim() || t.parentElement?.closest('.vh, [hidden], svg, details:not([open]) > :not(summary)')) continue;
      rg.selectNodeContents(t);
      // the lines a cut-off title hides are not on screen
      const clip = t.parentElement?.closest('.trim-title')?.getBoundingClientRect();
      rects.push(...[...rg.getClientRects()].filter((x) => x.width > 0.5 && x.height > 0.5 && !(clip && x.top >= clip.bottom - 1)));
    }
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], c = rects[j];
        const h = Math.min(a.height, c.height);
        const cross = Math.min(a.right, c.right) - Math.max(a.left, c.left);
        const shared = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
        const apart = Math.abs((a.top + a.bottom) / 2 - (c.top + c.bottom) / 2) > h * 0.3;
        if (cross > 1 && apart && shared > h * 0.25) {
          out.push(`${b.className || b.tagName}: "${b.textContent?.trim().slice(0, 30)}" lines overlap by ${Math.round(shared)}px`);
          i = rects.length;
          break;
        }
      }
  }
  return out;
};

/** Review N11: a number set by the app and the word after it are on one line. */
const NUMBERS = () => {
  const out: string[] = [];
  const rg = document.createRange();
  for (const b of document.querySelectorAll<HTMLElement>('.tally, .edition-line, .cut > summary, .cut-intro, .account, .saved-head, .end-cut, .sources li > span, .noise-note, .more > summary, .group-why, .notice, .show-more')) {
    if (!b.getClientRects().length) continue;
    const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh, code')) continue;
      for (const m of t.data.matchAll(/\d(\s+)\p{L}/gu)) {
        const at = (i: number) => {
          rg.setStart(t!, i);
          rg.setEnd(t!, i + 1);
          return rg.getBoundingClientRect();
        };
        const d = at(m.index!);
        const w = at(m.index! + 1 + m[1].length);
        if (!d.width || !w.width) continue;
        if (Math.abs((d.top + d.bottom) / 2 - (w.top + w.bottom) / 2) > d.height / 2) out.push(`"${t.data.slice(Math.max(0, m.index! - 6), m.index! + 12)}" breaks after the number (${b.className})`);
      }
    }
  }
  return out;
};

/** Review N3: the wordmark's link is the wordmark, not the width of the column; it never takes in the date. */
const WORDMARK = () => {
  const a = document.querySelector<HTMLElement>('.wordmark');
  if (!a) return null;
  const r = a.getBoundingClientRect();
  const word = a.querySelector('span')!.getBoundingClientRect();
  const date = document.querySelector('.runhead-date')?.getBoundingClientRect();
  const meets = !!date && !(r.right <= date.left || date.right <= r.left || r.bottom <= date.top || date.bottom <= r.top);
  return { width: Math.round(r.width), word: Math.round(word.width), meets };
};

/**
 * Review N10: no hole at the end of a headline's first line. The first word of the second
 * line (up to its next space) would not have fit at the end of the first, beside Save.
 */
const HOLE = () => {
  const out: string[] = [];
  const rg = document.createRange();
  for (const h of document.querySelectorAll<HTMLElement>('.delta')) {
    if (!h.getClientRects().length) continue;
    const o = h.getBoundingClientRect();
    const cs = getComputedStyle(h);
    const fs = parseFloat(cs.fontSize);
    const chars: { c: string; left: number; right: number; mid: number; el: Element | null }[] = [];
    const walk = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh')) continue;
      for (let i = 0; i < t.data.length; i++) {
        rg.setStart(t, i);
        rg.setEnd(t, i + 1);
        const b = rg.getBoundingClientRect();
        chars.push({ c: t.data[i], left: b.left, right: b.right, mid: (b.top + b.bottom) / 2, el: t.parentElement });
      }
    }
    const ink = chars.filter((x) => !/\s/.test(x.c) && x.right - x.left > 0.5);
    if (!ink.length) continue;
    const line1 = ink[0].mid;
    const firstOf2 = ink.findIndex((x) => Math.abs(x.mid - line1) > fs * 0.5);
    if (firstOf2 < 0) continue;
    const right1 = Math.max(...ink.slice(0, firstOf2).map((x) => x.right));
    // the room the first line has: the headline's width, less what is kept beside it for Save
    const before = getComputedStyle(h, '::before');
    const kept = before.float === 'right' ? parseFloat(before.width) || 0 : 0;
    const avail = o.right - parseFloat(cs.paddingRight) - kept;
    const start = chars.indexOf(ink[firstOf2]);
    let end = start;
    // what may not break: up to the next space, or the whole of code kept on one line
    const unit = chars[start].el?.closest('code.nb, .flag, .nb');
    while (end + 1 < chars.length && (!/\s/.test(chars[end + 1].c) || (unit && unit.contains(chars[end + 1].el))) && Math.abs(chars[end + 1].mid - ink[firstOf2].mid) < fs * 0.5) end++;
    const word = chars[end].right - chars[start].left;
    const room = (chars[start].el?.closest('ins[data-mark]') ? fs * 0.46 : 0) + fs * 0.3;
    if (right1 + room + word < avail - 2) out.push(`${h.id || h.className}: line one ends ${Math.round(avail - right1)}px short, and "${chars.slice(start, end + 1).map((x) => x.c).join('')}" (${Math.round(word)}px) would fit`);
  }
  return out;
};

/** Review N20: each cut title's link is a 44px target that the pointer reaches at its top and its bottom. */
const TRIM_TARGETS = () => {
  const out: string[] = [];
  let n = 0;
  for (const a of document.querySelectorAll<HTMLElement>('.trim-title a, .trim-head a')) {
    const r = a.getBoundingClientRect();
    // what the reader sees ends at the bottom tabs on a phone
    const nav = [...document.querySelectorAll('.tabs')].find((x) => x.getClientRects().length && getComputedStyle(x).position === 'fixed');
    if (!r.width || r.top < 0 || r.bottom > (nav ? nav.getBoundingClientRect().top : innerHeight)) continue;
    n++;
    if (r.height < 43.5) {
      out.push(`"${a.textContent?.trim().slice(0, 20)}" ${Math.round(r.height)}px tall`);
      continue;
    }
    const x = r.left + Math.min(r.width / 2, 20);
    for (const y of [r.top + 2, r.bottom - 2]) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit === a || a.contains(hit))) out.push(`"${a.textContent?.trim().slice(0, 20)}": ${y === r.top + 2 ? 'top' : 'bottom'} of the target goes to ${hit?.tagName.toLowerCase()}.${hit?.className}`);
    }
  }
  return { n, out };
};

/** Review N6: a flag in code ("--cloud", "-p") is never broken, and its dashes stay with its word. */
/** No line starts with a full stop, comma, colon or semicolon left behind by the line before. */
const PUNCTSTART = () => {
  const out: string[] = [];
  const rg = document.createRange();
  for (const block of document.querySelectorAll<HTMLElement>('h1, h2, h3, p, li, th, td')) {
    if (!block.getClientRects().length || block.querySelector('h1, h2, h3, p, li')) continue;
    // lines: glyphs in reading order; a glyph whose middle is below the current line's box starts the next
    const lines: { top: number; bottom: number; x: number; c: string }[] = [];
    const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh, svg, [hidden]')) continue;
      for (let i = 0; i < t.data.length; i++) {
        if (/\s/.test(t.data[i])) continue;
        rg.setStart(t, i);
        rg.setEnd(t, i + 1);
        const r = rg.getBoundingClientRect();
        if (!r.width) continue;
        const mid = (r.top + r.bottom) / 2;
        const cur = lines[lines.length - 1];
        if (cur && mid > cur.top && mid < cur.bottom) {
          if (r.left < cur.x) { cur.x = r.left; cur.c = t.data[i]; }
        } else lines.push({ top: r.top, bottom: r.bottom, x: r.left, c: t.data[i] });
      }
    }
    lines.slice(1).forEach((l) => {
      if (/[.,;:!?]/.test(l.c)) out.push(`"${l.c}" starts a line in ${block.tagName.toLowerCase()}.${block.className}: ${(block.textContent ?? '').slice(0, 30)}`);
    });
  }
  return out;
};

/** Review 3, R5: an insert that starts a line starts at the text edge, whatever comes before it. */
const INSET = () => {
  const out: string[] = [];
  const rg = document.createRange();
  const firstText = (el: Node): [Text, number] | null => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh')) continue;
      const i = t.data.search(/\S/);
      if (i >= 0) return [t, i];
    }
    return null;
  };
  for (const ins of document.querySelectorAll<HTMLElement>('ins[data-mark]')) {
    if (!ins.getClientRects().length) continue;
    const block = ins.closest('.delta, .tally') as HTMLElement;
    const f = firstText(ins);
    if (!block || !f) continue;
    rg.setStart(f[0], f[1]);
    rg.setEnd(f[0], f[1] + 1);
    const r = rg.getBoundingClientRect();
    const b = block.getBoundingClientRect();
    const edge = b.left + parseFloat(getComputedStyle(block).paddingLeft);
    // starts a line: nothing of the block's text sits on its line to its left
    let onLine = false;
    const tw = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const q = document.createRange();
    for (let t = tw.nextNode() as Text | null; t && t !== f[0]; t = tw.nextNode() as Text | null) {
      if (t.parentElement?.closest('.vh, svg') || ins.contains(t)) continue;
      for (let i = 0; i < t.data.length; i++) {
        if (/\s/.test(t.data[i])) continue;
        q.setStart(t, i);
        q.setEnd(t, i + 1);
        const x = q.getBoundingClientRect();
        if (x.width > 0 && x.bottom > r.top + 2 && x.top < r.bottom - 2) onLine = true;
      }
    }
    if (!onLine && Math.abs(r.left - edge) > 1) out.push(`${block.id || block.className}: an insert starts a line ${(r.left - edge).toFixed(1)}px in`);
  }
  return out;
};

/** Review 3, R12: code that holds a hyphen ("llama-server") breaks at it only when the whole word cannot fit its line. */
const HYCODE = () => {
  const out: string[] = [];
  let n = 0;
  const rg = document.createRange();
  for (const code of document.querySelectorAll<HTMLElement>('code')) {
    if (!code.getClientRects().length) continue;
    const walk = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) nodes.push(t);
    const box = (code.closest('p, h2, h3, li, td, th, .delta') ?? code.parentElement!) as HTMLElement;
    const cs = getComputedStyle(box);
    const width = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    // tokens with an inner hyphen, within one text node or across the nodes of a unit span
    const text = nodes.map((t) => t.data).join('');
    const starts: number[] = [];
    let at = 0;
    for (const t of nodes) { starts.push(at); at += t.data.length; }
    const pos = (i: number) => { const k = starts.findLastIndex((s) => s <= i); return [nodes[k], i - starts[k]] as const; };
    for (const m of text.matchAll(/[^\s]*\w-\w[^\s]*/g)) {
      n++;
      const [t0, o0] = pos(m.index!);
      const [t1, o1] = pos(m.index! + m[0].length - 1);
      void t0; void o0; void t1; void o1;
      // where the word changes line: a break right after one of its hyphens is the fault
      let atHyphen = '';
      let prev: DOMRect | null = null;
      for (let k = 0; k < m[0].length; k++) {
        const [tk, ok] = pos(m.index! + k);
        rg.setStart(tk, ok);
        rg.setEnd(tk, ok + 1);
        const r = rg.getBoundingClientRect();
        if (!r.width) continue;
        if (prev && r.top >= prev.bottom - 2 && m[0][k - 1] === '-') atHyphen = m[0].slice(0, k);
        prev = r;
      }
      if (!atHyphen) continue;
      const probe = document.createElement('span');
      probe.textContent = m[0].match(/[^\s/_:]*-[^\s/_:]*/)?.[0] ?? m[0];
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap';
      code.append(probe);
      const need = probe.getBoundingClientRect().width;
      probe.remove();
      if (need <= width) out.push(`"${m[0]}" (${Math.round(need)}px) breaks though its line is ${Math.round(width)}px`);
    }
  }
  return { n, out };
};

const FLAGS = () => {
  const out: string[] = [];
  let n = 0;
  const rg = document.createRange();
  for (const code of document.querySelectorAll<HTMLElement>('code')) {
    if (!code.getClientRects().length) continue;
    const nodes: { t: Text; at: number }[] = [];
    let len = 0;
    const walk = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      nodes.push({ t, at: len });
      len += t.data.length;
    }
    const text = nodes.map((x) => x.t.data).join('');
    const pos = (i: number) => {
      const k = nodes.findLastIndex((x) => x.at <= i);
      return [nodes[k].t, i - nodes[k].at] as const;
    };
    for (const m of text.matchAll(/(?:^|\s)(-{1,2}[A-Za-z][\w-]*)/g)) {
      const a = m.index! + m[0].length - m[1].length;
      const [t0, o0] = pos(a);
      const [t1, o1] = pos(a + m[1].length - 1);
      rg.setStart(t0, o0);
      rg.setEnd(t1, o1 + 1);
      n++;
      const tops = new Set([...rg.getClientRects()].filter((x) => x.width > 0.5).map((x) => Math.round((x.top + x.bottom) / 2 / 4)));
      if (tops.size > 1) out.push(`"${m[1]}" breaks across lines`);
    }
  }
  return { n, out };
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
    const navs = [...document.querySelectorAll('nav.tabs')].filter((n) => n.getClientRects().length).length;
    return { overflow: document.documentElement.scrollWidth - innerWidth, shifts: w.__shifts ?? [], small, navs, hasNav: !!document.querySelector('nav.tabs') };
  });
  claim('one set of sections on screen, never two', !r.hasNav || r.navs === 1, where, `${r.navs} shown`);
  // review 3, R2: no space lost between words (a space dropped at the edge of a block, an
  // {#if} or a span), in any text the page holds, shown or not; code aside
  const joined = await page.evaluate(() => {
    const c = document.body.cloneNode(true) as HTMLElement;
    // (a select's options are a list, not running text)
    c.querySelectorAll('code, script, style, svg, select').forEach((x) => x.replaceWith(' \u2022 '));
    const t = (c.textContent ?? '').replace(/\s+/g, ' ');
    const bad = [/\d(?:on|to|at|in|of|and|now|starts|with|from|kept)\b/g, /\b(?:to|at|on|in|of|from)\d/g, /GMT[+-]\d+[A-Za-z]/g];
    return bad.flatMap((re) => [...t.matchAll(re)].map((m) => t.slice(Math.max(0, m.index! - 16), m.index! + m[0].length + 8)));
  });
  claim('no two words run together in the page\'s text', !joined.length, where, joined.slice(0, 3).join(' | '));
  const orphans = await page.evaluate(PUNCTSTART);
  claim('no line starts with punctuation left behind by the line before', !orphans.length, where, orphans.slice(0, 3).join('; '));
  claim('no horizontal overflow', r.overflow <= 0, where, `${r.overflow}px`);
  const cls = r.shifts.reduce((s, e) => s + e.value, 0);
  claim('no layout shift', !r.shifts.length, where, `${cls.toFixed(4)} from ${[...new Set(r.shifts.flatMap((s) => s.nodes))].join(', ')}`);
  claim('targets at least 44px', !r.small.length, where, r.small.join('; '));
  // at the default text size, nothing is hyphenated and no word is split
  const br = await page.evaluate(BREAKS);
  claim('default text size: no word broken across lines, no hyphen the source lacks', !br.length, where, br.slice(0, 4).map((b) => `${b.word} (${b.in})`).join('; '));
  const ov = await page.evaluate(OVERLAP);
  claim('text lines never sit on each other', !ov.length, where, ov.slice(0, 3).join('; '));
  const nu = await page.evaluate(NUMBERS);
  claim('a number never parts from its noun', !nu.length, where, nu.slice(0, 3).join('; '));
  const wm = await page.evaluate(WORDMARK);
  if (wm) claim('the wordmark link is the wordmark, clear of the date', !wm.meets && wm.width <= wm.word + 16, where, JSON.stringify(wm));
  const hole = await page.evaluate(HOLE);
  claim('no hole at the end of a headline\'s first line', !hole.length, where, hole.slice(0, 3).join('; '));
  const tt = await page.evaluate(TRIM_TARGETS);
  claim('every cut-title link is a 44px target, reached at its top and bottom', !tt.out.length, where, tt.out.slice(0, 3).join('; '));
  const fl = await page.evaluate(FLAGS);
  claim('a flag in code never breaks', !fl.out.length, where, fl.out.slice(0, 3).join('; '));
  const ob = await page.evaluate(OUTBOUND);
  claim('the outbound mark stays on the line of its last word, just after it', !ob.out.length, where, ob.out.slice(0, 3).join('; '));
  outboundChecked += ob.n;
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
  return page.evaluate(async () => !!(await (await (async () => { const ns = (await caches.keys()).filter((n) => n.startsWith('stet-pages-')); const cs = await Promise.all(ns.map((n) => caches.open(n))); return { match: async (k: string) => (await Promise.all(cs.map((c) => c.match(k)))).find(Boolean), delete: async (k: string) => (await Promise.all(cs.map((c) => c.delete(k)))).some(Boolean) }; })()).match('/')));
}

const visibleBottom = (page: Page) =>
  page.evaluate(() => {
    const nav = [...document.querySelectorAll('.tabs')].find((x) => x.getClientRects().length);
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

/**
 * A reason shared by more than eight rows shows five, then "Show N more": a real button,
 * reached by the keyboard, that shows the rest in place, moves nothing above it, and stays
 * open while the page lives (here: the cut list closed and opened again).
 */
/**
 * Review 3, R3: every story's heading, its article and its Save button are named, in the
 * accessibility tree, with the sentence as written (labels and both states, words apart).
 */
async function axNames(p: Page, where: string, stories: { id: string; delta: Parameters<typeof deltaText>[0] }[]) {
  const cdp = await p.context().newCDPSession(p);
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
  const nameOf = async (selector: string) => {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) return null;
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    return String(nodes[0]?.name?.value ?? '');
  };
  const wrong: string[] = [];
  for (const st of stories) {
    const heard = spoken(deltaParts(st.delta));
    const sentence = deltaText(st.delta).replace(/`/g, '');
    const pressed = await p.evaluate((id) => document.querySelector(`[id="${id}"] .save`)?.getAttribute('aria-pressed'), st.id);
    const expected: [string, string][] = [
      [`[id="${st.id}-h"]`, heard],
      [`article[id="${st.id}"]`, heard],
      [`[id="${st.id}"] .save`, pressed === 'true' ? `Saved. Remove: ${sentence}` : `Save: ${sentence}`],
    ];
    for (const [sel, w] of expected) {
      const got = await nameOf(sel);
      if (got !== w) wrong.push(`${sel}: "${got}" vs "${w}"`);
    }
  }
  const opener = await nameOf('#opener-h');
  if (opener !== null && (/\S(?:now|was):/.test(opener) || !/^Edition No\. \d+\. From /.test(opener))) wrong.push(`#opener-h: "${opener}"`);
  await cdp.detach();
  claim('every story heading, article and Save button is named with the sentence as written', !wrong.length, where, wrong.slice(0, 3).join('; '));
}

async function showMore(p: Page, where: string, sizes: number[]) {
  const groups = await p.evaluate(() =>
    [...document.querySelectorAll('.trim-group')].map((g) => ({ rows: g.querySelectorAll('.trim').length, button: (g.querySelector('button.show-more')?.textContent ?? '').replace(/ /g, ' '), shown: Number(g.querySelector('.group-n')?.textContent) })),
  );
  const big = groups.filter((g) => g.shown > 8);
  claim('a reason with more than eight rows shows five, then "Show N more"', big.length === sizes.length && big.every((g) => g.rows === 5 && g.button === `Show ${g.shown - 5} more`), where, JSON.stringify(groups));
  if (!big.length || !(await p.locator('button.show-more').count())) return;
  const btn = p.locator('button.show-more').first();
  await btn.scrollIntoViewIfNeeded();
  await p.waitForTimeout(100);
  // by the keyboard: focus it from the link before it, then Enter
  await btn.evaluate((b) => (b.closest('.trim-group')!.querySelectorAll<HTMLElement>('.trim-title a, .trim-head a')[4]).focus());
  await p.keyboard.press('Tab');
  const focused = await p.evaluate(() => document.activeElement?.classList.contains('show-more'));
  // skip any Save between the last link and the button
  for (let i = 0; i < 3 && !(await p.evaluate(() => document.activeElement?.classList.contains('show-more'))); i++) await p.keyboard.press('Tab');
  const reached = await p.evaluate(() => document.activeElement?.classList.contains('show-more'));
  // the hard case (app-6, C): the button at the foot of the screen, so the first row it shows overhangs the edge
  const foot = await visibleBottom(p);
  await p.evaluate((vb) => scrollBy(0, document.querySelector('button.show-more')!.getBoundingClientRect().bottom - vb + 1), foot);
  await p.waitForTimeout(100);
  const before = await p.evaluate(() => {
    const g = document.querySelector('.trim-group:has(button.show-more)')!;
    const w = window as unknown as { __shifts: { value: number }[] };
    w.__shifts.length = 0;
    return { top: g.getBoundingClientRect().top, opener: document.querySelector('.opener')!.getBoundingClientRect().top };
  });
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  const after = await p.evaluate(() => {
    const g = [...document.querySelectorAll('.trim-group')].find((x) => Number(x.querySelector('.group-n')?.textContent) > 8)!;
    const w = window as unknown as { __shifts: { value: number }[] };
    return {
      top: g.getBoundingClientRect().top,
      opener: document.querySelector('.opener')!.getBoundingClientRect().top,
      rows: g.querySelectorAll('.trim').length,
      n: Number(g.querySelector('.group-n')?.textContent),
      button: !!g.querySelector('button.show-more'),
      focusIn: !!document.activeElement?.closest('.trim-group') && document.activeElement?.tagName === 'A',
      shifts: w.__shifts.length,
      // the focus ring, as drawn: does it cross any text of the rows beside it?
      ringOver: (() => {
        const a = document.activeElement as HTMLElement | null;
        if (!a) return 'no focus';
        const ringed = [a, ...a.querySelectorAll<HTMLElement>('*')].find((x) => getComputedStyle(x).outlineStyle !== 'none' && parseFloat(getComputedStyle(x).outlineWidth) > 0);
        if (!ringed) return 'no ring';
        const cs = getComputedStyle(ringed);
        const out = parseFloat(cs.outlineOffset) + parseFloat(cs.outlineWidth);
        const r = ringed.getBoundingClientRect();
        const ring = { l: r.left - out, r: r.right + out, t: r.top - out, b: r.bottom + out };
        const hit = [...g.querySelectorAll<HTMLElement>('.trim-why, .trim-src, .trim-title')].filter((x) => !a.contains(x)).find((x) => {
          const q = x.getBoundingClientRect();
          return q.right > ring.l && q.left < ring.r && q.bottom > ring.t + 1 && q.top < ring.b - 1;
        });
        return hit ? hit.className : '';
      })(),
    };
  });
  claim('the focus ring on a cut title crosses no other text', after.ringOver === '', where, after.ringOver);
  claim('"Show N more" is a button the keyboard reaches and opens', reached === true && after.rows === after.n && !after.button && after.focusIn, where, JSON.stringify({ focused, reached, ...after }));
  claim('"Show N more" moves nothing above it', Math.abs(after.top - before.top) <= 0.5 && Math.abs(after.opener - before.opener) <= 0.5 && after.shifts === 0, where, JSON.stringify({ before, after }));
  await check(p, `${where} shown`);
  await shot(p, `${where.replace(/ /g, '-')}-shown`);
  // closed and opened again: the rows stay shown
  await p.locator('details.cut > summary').click();
  await p.waitForTimeout(300);
  await p.locator('details.cut > summary').click();
  await p.waitForTimeout(300);
  // (the group just opened: the first with more than eight rows)
  const kept = await p.evaluate(() => [...document.querySelectorAll('.trim-group')].filter((x) => Number(x.querySelector('.group-n')?.textContent) > 8).slice(0, 1).every((g) => g.querySelectorAll('.trim').length === Number(g.querySelector('.group-n')?.textContent)));
  claim('"Show N more" stays open while the page lives', kept, where);
}

// ------------------------------------------------------------------ the walk

const browser = await launch();
const each = async (fn: (w: number, s: Scheme, tag: string) => Promise<void>, widths: readonly number[] = WIDTHS) => {
  for (const w of widths) for (const s of SCHEMES) await fn(w, s, `${w}-${s}`);
};
async function visit(w: number, s: Scheme, path: string, where: string, fn: (p: Page, ctx: BrowserContext) => Promise<void>, opts: { js?: boolean; motion?: boolean; init?: () => void; route?: (r: Route) => Promise<void> } = {}) {
  const ctx = await context(browser, w, s, opts);
  try {
    const page = await ctx.newPage();
    watch(page, where);
    if (opts.route) await page.route(BASE + path, opts.route);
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
    // review N5: where each line of the story sits, to the half pixel
    const tops = [...el.closest('article')!.querySelectorAll(':scope > :not(details), :scope > .notes > p')].map((c) => c.getBoundingClientRect().top - r.top);
    return { top: r.top, doc: r.top + scrollY, above, tops };
  });
  await summary.click();
  await p.waitForTimeout(low ? 700 : 400);
  const after = await summary.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const above = [...el.closest('article')!.children].filter((c) => !c.matches('details')).map((c) => Math.round(c.getBoundingClientRect().height));
    const body = el.parentElement!.querySelector('.more-body')!;
    const first = body.firstElementChild as HTMLElement;
    const tops = [...el.closest('article')!.querySelectorAll(':scope > :not(details), :scope > .notes > p')].map((c) => c.getBoundingClientRect().top - r.top);
    return { top: r.top, bottom: r.bottom, doc: r.top + scrollY, above, tops, bodyTop: body.getBoundingClientRect().top, first: first.className || first.tagName, firstText: first.textContent?.slice(0, 40) };
  });
  const vb = await visibleBottom(p);
  claim('expand: nothing above the control changes', JSON.stringify(before.above) === JSON.stringify(after.above), where, `${before.above} -> ${after.above}`);
  const moved = Math.max(...before.tops.map((t, i) => Math.abs(t - after.tops[i])));
  claim('expand: no line of the story moves, not by a pixel', moved <= 0.5, where, `${moved.toFixed(2)}px`);
  claim('expand: the control keeps its place in the page', Math.abs(after.doc - before.doc) <= 1, where, `${before.doc} -> ${after.doc}`);
  if (!low) claim('expand: the control does not move on screen', Math.abs(after.top - before.top) <= 1, where, `${before.top} -> ${after.top}`);
  claim('expand: the control stays on screen', after.top >= 0 && after.bottom <= vb, where, `${after.top}-${after.bottom} of ${vb}`);
  claim('expand: the opened body starts in view, above the navigation', after.bodyTop + 60 <= vb, where, `body at ${Math.round(after.bodyTop)}, visible to ${Math.round(vb)}`);
  claim('expand: the body starts with the first new fact', after.first === 'why-rest' || after.firstText === 'What changed', where, `${after.first}: ${after.firstText}`);
  return { summary, story, tag };
}

try {
  if (['today', 'focus', 'saved', 'migrate', 'offline', 'offnav', 'nojs', 'text', 'measure', 'nav', 'fail', 'norender', 'small', 'sweep'].some((g) => want(g) || only.some((o) => o.startsWith(g)))) {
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
              ink: getComputedStyle(document.body).color,
              evidence: stories.map((s) => s.querySelector('.evidence')?.textContent),
              primary: stories.map((s) => {
                const a = s.querySelector<HTMLElement>('.notes a.primary')!;
                const r = a.getBoundingClientRect();
                const u = getComputedStyle(a.firstElementChild!).textDecorationLine;
                return { h: r.height, ext: !!a.querySelector('svg.ext'), underline: u.includes('underline') };
              }),
              merged: stories.map((s) => s.querySelector('.notes')!.textContent ?? ''),
              more: stories.map((s) => (s.querySelector('.more > summary')!.textContent ?? '').replace(/\u00A0/g, ' ')),
              // one outer inset on a phone: text, rules, the date and Save share the edges
              inset: (() => {
                const page = document.querySelector('.page')!;
                const cs = getComputedStyle(page);
                const pr = page.getBoundingClientRect();
                const left = pr.left + parseFloat(cs.paddingLeft);
                const right = pr.right - parseFloat(cs.paddingRight);
                const save = document.querySelector('.story .save-word')!.getBoundingClientRect();
                const why = [...document.querySelectorAll('.story .why')].map((x) => x.getBoundingClientRect());
                const notes = [...document.querySelectorAll('.story .notes')].map((x) => x.getBoundingClientRect());
                const opener = document.querySelector('.opener')!.getBoundingClientRect();
                // the date and Settings close the running head's line
                const date = document.querySelector('.runhead-end')!.getBoundingClientRect();
                const tally = document.querySelector('.tally')!.getBoundingClientRect();
                const delta = document.querySelector('.story .delta')!.getBoundingClientRect();
                return { left, right, padL: parseFloat(cs.paddingLeft), padR: parseFloat(cs.paddingRight), save: save.right, whyRight: Math.min(...why.map((x) => x.right)), notesRight: Math.min(...notes.map((x) => x.right)), rule: [opener.left, opener.right], date: date.right, text: [tally.left, delta.left], deltaRight: delta.right };
              })(),
              // review N14 and the rhythm: the opener's caret and the edition line
              opener: (() => {
                const t = document.querySelector('.tally')!;
                const c = t.querySelector<SVGPathElement>('svg.marks path.caret')!;
                const cb = c.getBoundingClientRect();
                const sw = parseFloat(c.getAttribute('stroke-width') ?? '0');
                const line = document.querySelector('.edition-line')!;
                const span = line.querySelector('span')!;
                const probe = (el: Element, first: boolean) => {
                  const i = document.createElement('i');
                  i.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
                  if (first) el.prepend(i);
                  else el.append(i);
                  const y = i.getBoundingClientRect().top;
                  i.remove();
                  return y;
                };
                const cs = getComputedStyle(span);
                const cv = document.createElement('canvas').getContext('2d')!;
                cv.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
                const lineBase = probe(span, true);
                const inkTop = lineBase - cv.measureText('No').actualBoundingBoxAscent;
                const lastLine = [...line.querySelectorAll(':scope > span')].pop()!;
                return { clear: inkTop - (cb.bottom + sw / 2), tallyBase: probe(t, false), lineBase: probe(lastLine, false) };
              })(),
              // the pause before the end sign: from the last story's last words to the sign's ink
              endGap: (() => {
                const last = [...document.querySelectorAll('.stories > li')].pop()!;
                const sum = last.querySelector('.more > summary span')!;
                const rg = document.createRange();
                rg.selectNodeContents(sum);
                const words = rg.getBoundingClientRect();
                const ink = [...document.querySelectorAll('.endmark path')].map((x) => x.getBoundingClientRect().top);
                return Math.round(Math.min(...ink) - words.bottom);
              })(),
              // the editor's notes on a wide screen: about 14px with comfortable leading
              notesType: [...document.querySelectorAll('.story .notes, .edition-line')].map((x) => {
                const cs = getComputedStyle(x);
                return [parseFloat(cs.fontSize), parseFloat(cs.lineHeight)];
              }),
              // review N5: on a wide screen the notes beside a story do not space out its lines
              rows: [...document.querySelectorAll('.story')].map((st) => {
                const d = st.querySelector('.delta')!.getBoundingClientRect();
                const err = st.querySelector('.save-error')!;
                const why = st.querySelector('.why')!;
                return Math.round((why.getBoundingClientRect().top - d.bottom - err.getBoundingClientRect().height - parseFloat(getComputedStyle(why).marginTop) - (err.textContent ? parseFloat(getComputedStyle(err).marginTop) : 0)) * 10) / 10;
              }),
              names: [...document.querySelectorAll('.story .save')].map((b) => b.getAttribute('aria-label')),
              words: [...document.querySelectorAll('.save .save-word')].map((x) => x.textContent),
              h2: stories.map((s) => s.querySelector('h2')!.textContent ?? ''),
              times: [...document.querySelectorAll('.edition-line, .notice')].map((x) => (x as HTMLElement).innerText),
              body: document.body.innerText,
              saveRight: innerWidth - firstSave.right,
              nav: (() => {
                const cur = [...document.querySelectorAll('.tabs a[aria-current] .tab')].find((x) => x.getClientRects().length);
                if (!cur) return null;
                const lab = cur.getBoundingClientRect();
                const bar = getComputedStyle(cur, '::after');
                const navTop = cur.closest('.tabs')!.getBoundingClientRect().top;
                return { labelTop: lab.top, labelBottom: lab.bottom, barBottom: parseFloat(bar.bottom), navTop, content: bar.content };
              })(),
              carets: [document.querySelector('.tally')!, ...document.querySelectorAll('.story .delta')]
                .filter((h) => h.querySelector('svg.marks path.caret'))
                .map((h) => {
                  const c = h.querySelector<SVGPathElement>('svg.marks path.caret')!;
                  const ins = h.querySelector('ins[data-mark]')!;
                  const fs = parseFloat(getComputedStyle(ins).fontSize);
                  const b = c.getBoundingClientRect();
                  return { fs, left: b.left, edge: h.getBoundingClientRect().left, stroke: parseFloat(c.getAttribute('stroke-width')!) / fs, size: b.height / fs };
                }),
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
          {
            // the disclosure carries the count of the sources it lists; no separate "Merged with" line
            const n = fresh.stories.map((x: Ed) => 1 + x.alsoIn.length + (x.discussion ? 1 : 0));
            claim('the disclosure counts the sources it lists', facts.more.every((m, i) => m === (n[i] === 1 ? 'Details and source' : `Details and ${n[i]} sources`)) && facts.merged.every((m) => !/Merged with/.test(m)), where, facts.more.join(' | '));
          }
          claim('dark or light, struck words are clearly quieter than ink, still 4.5:1', contrast(facts.struck, facts.bg) >= 4.5 && contrast(facts.struck, facts.bg) / contrast(facts.ink, facts.bg) <= 0.45, where, `${contrast(facts.struck, facts.bg).toFixed(2)} vs ink ${contrast(facts.ink, facts.bg).toFixed(2)}`);
          if (w < 1000) {
            const i = facts.inset;
            const near = (a: number, b: number) => Math.abs(a - b) <= 1;
            if (w < 700) claim('phone: one outer inset, 24px each side, for text, rules, the date and Save', i.padL === 24 && i.padR === 24 && near(i.rule[0], i.left) && near(i.rule[1], i.right) && near(i.date, i.right) && near(i.save, i.right) && i.text.every((x) => near(x, i.left)), where, JSON.stringify(i));
            claim('below the headline, a story uses the full text width: Save narrows the headline only', near(i.whyRight, i.right) && near(i.notesRight, i.right) && near(i.deltaRight, i.right), where, JSON.stringify(i));
            claim('about 12px clear between the opener caret and the edition line', facts.opener.clear >= 10 && facts.opener.clear <= 16, where, `${facts.opener.clear.toFixed(1)}px`);
          } else {
            claim('wide: the edition line sits on the opener\'s last baseline', Math.abs(facts.opener.tallyBase - facts.opener.lineBase) <= 1, where, JSON.stringify(facts.opener));
            claim('wide: the editor\'s notes at about 14px, comfortably led', facts.notesType.every(([f, l]) => f >= 14 && l >= 19), where, JSON.stringify(facts.notesType));
            claim('wide: the notes beside a story do not space out its lines', facts.rows.every((x) => Math.abs(x) <= 0.5), where, JSON.stringify(facts.rows));
          }
          if (w < 700) claim('phone: 72 to 80px from the last story to the end sign', facts.endGap >= 72 && facts.endGap <= 80, where, `${facts.endGap}px`);
          metrics[`endGap${w}`] = facts.endGap;
          const expect = fresh.stories.map((x: Ed) => `Save: ${deltaText(x.delta).replace(/`/g, '')}`);
          claim('save buttons named from the visible sentence', JSON.stringify(facts.names) === JSON.stringify(expect), where, `${facts.names[0]} vs ${expect[0]}`);
          claim('save reads "Save" on stories and cut items', facts.words.length === fresh.stories.length + fresh.trims.length && facts.words.every((x) => x === 'Save'), where, `${facts.words.length}`);
          claim('no "new:" spliced into a headline', facts.h2.every((h) => !/new:/.test(h)), where);
          if (tag === '390-light' || tag === '1280-dark') await axNames(p, where, fresh.stories);
          claim('the edition line reads as words: "News from the 48 hours to 03:04"', facts.times.some((t) => /News from the \d+ hours to \d\d:\d\d/.test(t.replace(/\u00A0/g, ' '))), where, facts.times[0]);
          claim('one time zone: times carry the edition zone once', facts.times.filter((t) => /\d\d:\d\d/.test(t)).every((t) => t.split(ZONE_NAME).length === 2) && !/\bUTC\b/.test(facts.body), where, facts.times.join(' | '));
          claim('struck words readable (4.5:1)', contrast(facts.struck, facts.bg) >= 4.5, where, contrast(facts.struck, facts.bg).toFixed(2));
          claim('the edition ends at the end sign; what was cut is closed', facts.endAfterStories && facts.cutOpen === false && facts.cutLine?.replace(/\u00A0/g, ' ') === `${fresh.counts.cut} items were cut to make it`, where, `${facts.cutOpen} ${facts.cutLine}`);
          {
            // amendment 7 and the comp: the opener's caret is one hand's mark, like a story's
            const [op, ...st] = facts.carets;
            const near = (a: number, b: number) => Math.abs(a - b) / b <= 0.12;
            claim('opener: the caret hangs in the gutter, on the screen; the count keeps the text edge (review N9)', op.left < op.edge && op.left >= 0, where, `${Math.round(op.left)} vs ${Math.round(op.edge)}`);
            claim("opener: the caret's size and stroke match a story caret's, in proportion to its words", st.every((x) => near(op.stroke, x.stroke) && near(op.size, x.size)), where, JSON.stringify(facts.carets.map((x) => [x.fs, x.stroke.toFixed(3), x.size.toFixed(3)])));
          }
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
                const a = (title.closest('a') ?? title.querySelector('a'))!;
                const whyEl = t.querySelector('.trim-why');
                const why = whyEl?.getBoundingClientRect();
                const lh = parseFloat(getComputedStyle(title).lineHeight);
                return {
                  lines: Math.round(title.getBoundingClientRect().height / lh),
                  underline: getComputedStyle(a).textDecorationLine.includes('underline') || getComputedStyle(title).textDecorationLine.includes('underline'),
                  color: getComputedStyle(title).color,
                  below: why ? why.top - title.getBoundingClientRect().bottom : null,
                };
              }),
              bg,
              dele: [...document.querySelectorAll('.trim .dele-mark')].every((d) => !d.closest('button') && d.getAttribute('aria-hidden') === 'true'),
              rows: [...document.querySelectorAll('.noise tbody td')].map((x) => Number(x.textContent!.replace(/\D/g, ''))),
              total: Number(document.querySelector('.noise tfoot td')!.textContent!.replace(/\D/g, '')),
              intro: document.querySelector('.cut-intro')?.textContent ?? '',
              account: [...document.querySelectorAll('.account li')].map((x) => (x.textContent ?? '').replace(/\u00A0/g, ' ')),
              openerItems: Number(document.querySelector('.tally del')!.textContent!.replace(/\D/g, '')),
              reasoned: document.querySelectorAll('.trim').length,
              groups: [...document.querySelectorAll('.trim-group')].map((g) => ({ n: g.querySelectorAll('.trim').length, shown: Number(g.querySelector('.group-n')!.textContent), reasons: g.querySelectorAll('.trim-why').length })),
              // the deletion sign: once on a reason's heading for the rows under it, on each row that stands alone
              deles: {
                headings: [...document.querySelectorAll('.trim-group')].map((g) => g.querySelectorAll(':scope > .group-why .dele-mark').length),
                grouped: document.querySelectorAll('.trim-group .trim .dele-mark').length,
                single: [...document.querySelectorAll('.trims > li:not(.trim-group) .trim')].map((t) => t.querySelectorAll('.dele-mark').length),
              },
              trimSaves: [...document.querySelectorAll('.trim .save')].map((b) => b.getBoundingClientRect().left),
              storySaves: [...document.querySelectorAll('.story .save')].map((b) => b.getBoundingClientRect().left),
            };
          });
          claim('cut titles: at most two lines, links that look like links', cut.titles.every((t) => t.lines <= 2 && t.underline), where, JSON.stringify(cut.titles.find((t) => t.lines > 2 || !t.underline)));
          claim('cut titles in readable ink (4.5:1)', cut.titles.every((t) => contrast(t.color, cut.bg) >= 4.5), where);
          claim('the reason sits directly below the title', cut.titles.every((t) => t.below === null || (t.below >= -1 && t.below <= 8)), where);
          claim('a shared reason is read once, over three or more titles', cut.groups.every((g) => g.n >= 3 && g.shown === g.n && g.reasons === 0), where, JSON.stringify(cut.groups));
          claim('the dele beside a cut item is a mark, not a button', cut.dele, where);
          claim('routine counts add up to the total', cut.rows.reduce((a, b) => a + b, 0) === cut.total && cut.total === fresh.counts.routine, where, `${cut.rows.join('+')} = ${cut.total}`);
          {
            // the opener's struck count, accounted for in short lines, each a number and its noun, that add up to it
            const num = (x: string) => Number(x.match(/\d[\d,]*/)?.[0].replace(/,/g, '') ?? NaN);
            const total = num(cut.intro);
            const parts = cut.account.map(num);
            const nouns = ['kept', 'cut with a reason', 'routine release', 'repeat'];
            const ok = total === cut.openerItems && parts.length >= 2 && parts.reduce((a, b) => a + b, 0) === total && parts[0] === fresh.counts.kept && parts[1] === cut.reasoned && cut.account.every((l, i) => /^\d[\d,]* \p{L}/u.test(l) && l.includes(nouns[i]));
            claim('the account of every item is short lines, each a number and its noun, adding up to the opener', ok, where, `${cut.intro} | ${cut.account.join(' | ')} (opener ${cut.openerItems}, ${cut.reasoned} with a reason)`);
            claim('the deletion sign: once per reason heading, once per single row, none on grouped rows', cut.deles.headings.every((n) => n === 1) && cut.deles.grouped === 0 && cut.deles.single.every((n) => n === 1), where, JSON.stringify(cut.deles));
          }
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
      // review N13, review 3 R8: on a slow phone the pencil waits for the page to be idle, so
      // hydration never stutters the draw; three cold loads, each must hold
      for (let run = 1; run <= 3; run++) {
        const ctx = await context(browser, 390, 'light', {
          motion: true,
          init: () => {
            const w = window as unknown as { __long: [number, number][]; __draw: number[] };
            w.__long = [];
            w.__draw = [];
            new PerformanceObserver((l) => {
              for (const e of l.getEntries()) w.__long.push([e.startTime, e.startTime + e.duration]);
            }).observe({ type: 'longtask', buffered: true });
            // the pencil starts when the engine lets the paused strokes run (data-wait goes)
            new MutationObserver((ms) => {
              for (const m of ms) if (m.attributeName === 'data-wait' && (m.target as Element).closest('.tally') && !(m.target as Element).hasAttribute('data-wait')) w.__draw.push(performance.now());
            }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-wait'] });
            addEventListener('stet:ready', () => ((window as unknown as { __ready: number }).__ready = performance.now()));
          },
        });
        try {
          const p = await ctx.newPage();
          watch(p, 'opener idle');
          const cdp = await ctx.newCDPSession(p);
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
          await p.goto(BASE + '/', { waitUntil: 'load' });
          await p.waitForTimeout(3000);
          const r = await p.evaluate(() => {
            const w = window as unknown as { __long: [number, number][]; __draw: number[]; __ready: number };
            const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
            const start = Math.min(...w.__draw);
            const animated = document.querySelectorAll('.tally svg.marks path.draw').length;
            return { start, ready: w.__ready, load: nav.loadEventEnd, animated, during: w.__long.filter(([a, b]) => b > start && a < start + 520) };
          });
          claim('opener: the pencil starts once the page is whole and idle, and no long task interrupts it', r.animated === 3 && Number.isFinite(r.start) && r.start >= r.ready && r.start >= r.load && r.during.length === 0, `opener idle ${run}`, JSON.stringify({ start: Math.round(r.start), ready: Math.round(r.ready), load: Math.round(r.load), animated: r.animated, during: r.during.map(([a, b]) => [Math.round(a), Math.round(b)]) }));
          metrics.openerDrawStartsAt = Math.round(r.start);
        } finally {
          await ctx.close();
        }
      }
    }

    if (want('norender')) {
      // Safari has no render blocking (rel=expect): it may paint before the marks engine at
      // the end of the page has run. Simulated here by serving the page without the link
      // and with the engine held back 600ms. The first frame must show no printed strike or
      // caret (only the words), and the drawn marks must follow.
      for (const motion of [false, true])
        await visit(390, 'light', '/', `norender ${motion ? 'motion' : 'reduced'}`, async (p) => {
          const where = `norender ${motion ? 'motion' : 'reduced'}`;
          await p.waitForTimeout(800);
          const ff = await p.evaluate(() => (window as unknown as { __firstFrame: { hosts: number; drawn: number; cssStrikes: number } }).__firstFrame);
          const cssCarets = await p.evaluate(() => (window as unknown as { __cssCarets: number }).__cssCarets);
          claim('without render blocking: the first frame has no printed strike or caret to swap', !!ff && ff.drawn === 0 && ff.cssStrikes === 0 && cssCarets === 0, where, JSON.stringify({ ...ff, cssCarets }));
          const after = await p.evaluate(() => [...document.querySelectorAll('[data-marks]')].every((h) => h.hasAttribute('data-drawn')));
          claim('without render blocking: the drawn marks follow', after, where);
          await check(p, where);
        }, {
          motion,
          init: () => {
            requestAnimationFrame(() => {
              (window as unknown as { __cssCarets: number }).__cssCarets = [...document.querySelectorAll('ins[data-mark]')].filter((i) => getComputedStyle(i, '::before').content !== 'none').length;
            });
          },
          route: async (r) => {
            const res = await r.fetch();
            const html = (await res.text())
              .replace(/<link rel="expect"[^>]*>/, '')
              .replace(/<script id="stet-marks">([\s\S]*?)<\/script>/, (_m, code: string) => `<script id="stet-marks">setTimeout(function(){${code}}, 600)</script>`);
            const { 'content-encoding': _e, 'content-length': _l, ...headers } = res.headers();
            await r.fulfill({ status: res.status(), body: html, headers });
          },
        });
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
              const nav = [...document.querySelectorAll('.tabs')].find((x) => x.getClientRects().length)!;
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
          {
            // review N15: on a phone the tab order reads the content before the bottom tabs
            await p.goto(BASE + '/', { waitUntil: 'networkidle' });
            const order: string[] = [];
            for (let i = 0; i < 140; i++) {
              await p.keyboard.press('Tab');
              const where = await p.evaluate(() => {
                const el = document.activeElement;
                if (!el || el === document.body) return null;
                return el.closest('.tabs') ? 'tabs' : el.closest('main') ? 'main' : 'head';
              });
              if (!where) break;
              order.push(where);
            }
            const lastMain = order.lastIndexOf('main');
            const firstTabs = order.indexOf('tabs');
            if (w < 720) claim('phone: the tab order reads the content before the bottom tabs', firstTabs > lastMain && lastMain > 0, `focus ${w}`, order.join(','));
            else claim('wide: the sections come with the running head, before the content', firstTabs >= 0 && firstTabs < order.indexOf('main'), `focus ${w}`, order.join(','));
          }
          {
            // review N15: a source's name reads to a screen reader as it is written
            await p.locator(`${CODE_STORY} .more > summary`).click();
            await p.waitForTimeout(300);
            const want = await p.evaluate((sel) => [...document.querySelectorAll(`${sel} a.primary, ${sel} .sources a`)].map((a) => {
              const name = (a.querySelector('.name')?.textContent ?? '').trim();
              return a.classList.contains('primary') ? `${name}, the primary source` : name;
            }), CODE_STORY);
            const cdp = await p.context().newCDPSession(p);
            const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
            const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: `${CODE_STORY} a.primary, ${CODE_STORY} .sources a` });
            const got: string[] = [];
            for (const nodeId of nodeIds) {
              const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
              got.push(String(nodes[0]?.name?.value ?? ''));
            }
            await cdp.detach();
            claim('source names read to a screen reader as written, no stray spaces', got.length === want.length && got.every((g, i) => g === want[i]), `focus ${w}`, got.map((g, i) => (g === want[i] ? '' : `"${g}" vs "${want[i]}"`)).filter(Boolean).join('; '));
          }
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
          const hy = async (stage: string) => {
            const b = await p.evaluate(BREAKS);
            const bare = b.filter((x) => x.hyphens !== 'auto');
            claim('200%: a word breaks only with a hyphen, never bare', !bare.length, `${where} ${stage}`, bare.slice(0, 4).map((x) => `${x.word} (${x.in})`).join('; '));
            claim('200%: a cut title is never hyphenated', !b.some((x) => /trim-title/.test(x.in)), `${where} ${stage}`);
            (metrics.hyphenated200 ??= {} as Record<string, number>) as Record<string, number>;
            (metrics.hyphenated200 as Record<string, number>)[`${w} ${stage}`] = b.length;
          };
          await hy('first');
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
          const flags = await p.evaluate(FLAGS);
          claim('200%: a flag in code never breaks, "--" stays with its word', !flags.out.length && flags.n >= 3, where, `${flags.n} flags: ${flags.out.join('; ')}`);
          {
            const hc = await p.evaluate(HYCODE);
            claim('200%: code breaks at its inner hyphen only when the whole word cannot fit', !hc.out.length && hc.n >= 1, where, `${hc.n}: ${hc.out.slice(0, 3).join('; ')}`);
            const orphans = await p.evaluate(PUNCTSTART);
            claim('200%: no line starts with punctuation left behind', !orphans.length, where, orphans.slice(0, 3).join('; '));
          }
          await shot(p, `text-200-first-${w}-light`);
          await scrollTo(p, '#ai-sdk-7-1');
          await shot(p, `text-200-story-${w}-light`);
          await scrollTo(p, '#codex-cli-0-174-0', -10);
          await shot(p, `text-200-flag-${w}-light`);
          await p.locator(`${LEAD} .more > summary`).click();
          await p.waitForTimeout(300);
          const words2 = await p.evaluate(WORDS);
          claim('200%: no word broken mid-word in an opened story', !words2.length, where, words2.slice(0, 4).join('; '));
          await hy('opened');
          await p.locator('details.cut > summary').click();
          await p.waitForTimeout(300);
          const words3 = await p.evaluate(WORDS);
          claim('200%: no word broken mid-word in what was cut', !words3.length, where, words3.slice(0, 4).join('; '));
          await hy('cut');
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
        for (const width of [320, 340, 360, 375, 414, 600, 768, 1024, 1280, 1440, 1600, 1920]) {
          await p.setViewportSize({ width, height: 844 });
          await p.waitForTimeout(120);
          const mm = await p.evaluate(MARKS);
          claim('marks follow a change of width', !mm.problems.length, `resize ${width}`, mm.problems.join(' | '));
          const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          claim('no horizontal overflow', o <= 0, `resize ${width}`, `${o}px`);
          const words = await p.evaluate(WORDS);
          claim('no word broken mid-word', !words.length, `resize ${width}`, words.slice(0, 3).join('; '));
          const b = await p.evaluate(BREAKS);
          claim('default text size: no word broken across lines, no hyphen the source lacks', !b.length, `resize ${width}`, b.slice(0, 4).map((x) => `${x.word} (${x.in})`).join('; '));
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
          {
            // the circled stet says what it does: its name, and on a wide screen a hint on hover and focus
            const sentence = deltaText(fresh.stories[2].delta).replace(/`/g, '');
            const label = await story.getAttribute('aria-label');
            claim('a saved story\'s control is named "Saved. Remove: <sentence>"', label === `Saved. Remove: ${sentence}`, where, String(label));
            if (w >= 1000) {
              await story.hover();
              await p.waitForTimeout(250);
              const hint = await story.evaluate((b) => {
                const cs = getComputedStyle(b, '::after');
                return { content: cs.content, shown: cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.9 };
              });
              claim('wide: hovering the circled stet says "Remove from Saved"', hint.content === '"Remove from Saved"' && hint.shown, where, JSON.stringify(hint));
              await p.mouse.move(1, 1);
              const cdp = await p.context().newCDPSession(p);
              const { root } = await cdp.send('DOM.getDocument');
              const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `${GEMINI} .save` });
              await cdp.send('CSS.enable');
              await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['focus-visible', 'focus'] });
              await p.waitForTimeout(250);
              const focusHint = await story.evaluate((b) => {
                const cs = getComputedStyle(b, '::after');
                return { content: cs.content, shown: cs.display !== 'none' && parseFloat(cs.opacity) > 0.9 };
              });
              claim('wide: focusing the circled stet says "Remove from Saved"', focusHint.content === '"Remove from Saved"' && focusHint.shown, where, JSON.stringify(focusHint));
              await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
              await cdp.detach();
            }
          }
          await scrollTo(p, GEMINI, -40);
          await shot(p, `today-saved-story-${tag}`);
          await scrollTo(p, '.trim >> nth=4', -120);
          await shot(p, `today-saved-trim-${tag}`);
          await p.reload({ waitUntil: 'networkidle' });
          await p.waitForTimeout(200);
          claim('a save survives a reload', (await p.locator(`${GEMINI} .save`).getAttribute('aria-pressed')) === 'true', where);
          claim('the nav counts what is saved', (await p.locator('.tabs .count:visible').textContent()) === '2', where);
          await check(p, `today after reload ${tag}`);
          // to Saved by the tab: a client-side navigation
          await p.locator('.tabs a[href="/saved"]:visible').click();
          await p.locator('.saved-item').first().waitFor();
          await p.waitForTimeout(200);
          const list = await p.evaluate(() => ({
            items: [...document.querySelectorAll('.saved-item')].map((e) => e.textContent ?? ''),
            head: document.querySelector('.saved-head p')?.textContent ?? '',
            from: [...document.querySelectorAll('.saved-item .note, .saved-item .trim-from')]
              .filter((e) => /No\.\s\d/.test(e.textContent ?? ''))
              .map((e) => {
                const rg = document.createRange();
                rg.selectNodeContents(e);
                const tops = new Set([...rg.getClientRects()].filter((r) => r.width > 0.5).map((r) => Math.round(r.top)));
                return { text: e.textContent, lines: tops.size };
              }),
          }));
          claim('saved: newest first', list.items.length === 2 && list.items[0].includes('anthropic-sdk-python') && list.items[1].includes('Gemini'), where, list.items.map((t) => t.slice(0, 30)).join(' | '));
          claim('saved: "From No. 1, 6 December" reads on one line at the normal text size', list.from.length === 2 && list.from.every((f) => f.lines === 1 && /No\. 1, 6 December/.test((f.text ?? '').replace(/\u00A0/g, ' '))), where, JSON.stringify(list.from));
          claim('saved: the header counts the list', list.head.replace(/\u00A0/g, ' ').startsWith('2 items, newest first'), where, list.head);
          {
            // the count sits inside the active tab's underline
            const u = await p.evaluate(() => {
              const tab = [...document.querySelectorAll<HTMLElement>('.tabs a[aria-current="page"] .tab')].find((x) => x.getClientRects().length)!;
              const count = tab.querySelector('.count')!;
              const t = tab.getBoundingClientRect();
              const c = count.getBoundingClientRect();
              const cu = getComputedStyle(count, '::after');
              const tu = getComputedStyle(tab, '::after');
              return { tabRight: t.right, countLeft: c.left, countBottom: c.bottom, tabBottom: t.bottom, countLine: cu.content !== 'none' && cu.content !== '' ? parseFloat(cu.bottom) : null, tabLine: parseFloat(tu.bottom), text: count.textContent };
            });
            claim('the count in "Saved 2" sits inside the active underline', u.text === '2' && u.countLine === 0 && Math.abs(u.countBottom - u.tabBottom) <= 0.5 && u.countLeft <= u.tabRight + 0.5, where, JSON.stringify(u));
            // a saved cut item keeps its whole title, and on a wide screen its reason sits right under it
            const t = await p.evaluate(() => {
              const tr = document.querySelector('.saved-item .trim')!;
              const title = tr.querySelector<HTMLElement>('.trim-title')!;
              const why = tr.querySelector('.trim-why')!.getBoundingClientRect();
              const cs = getComputedStyle(title);
              return { clamp: cs.webkitLineClamp, overflow: cs.overflow, below: Math.round(why.top - title.getBoundingClientRect().bottom), full: title.scrollHeight <= title.clientHeight + 1 };
            });
            claim('saved: a cut title is never cut off', (t.clamp === 'none' || t.clamp === '') && t.full, where, JSON.stringify(t));
            claim('saved: a cut item\'s reason sits right under its title', t.below >= -1 && t.below <= 8, where, JSON.stringify(t));
          }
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
          claim('saved: the header count matches the list after an unsave', /^1 item, newest first; 1 removed since this page opened/.test(after.head.replace(/\u00A0/g, ' ')), where, after.head);
          await shot(p, `saved-unsaved-${tag}`);
          // both removed: the header says so in words that fit nothing
          await p.locator('.saved-item').nth(1).locator('.save').click();
          await p.waitForTimeout(150);
          const none = (await p.locator('.saved-head p').textContent())?.replace(/\u00A0/g, ' ') ?? '';
          claim('saved: with everything removed, the header says so plainly', none.replace(/\u00A0/g, ' ') === 'Nothing is saved now; 2 removed since this page opened, listed until you leave it.', where, none);
          // a slip undone: save both again (a story and a cut item), and they are kept for good
          const kinds = await p.evaluate(() => [...document.querySelectorAll('.saved-item')].map((li) => (li.querySelector('.story') ? 'story' : li.querySelector('.trim') ? 'trim' : '?')).sort().join(','));
          for (const k of [0, 1]) {
            await p.locator('.saved-item').nth(k).locator('.save').click();
            await p.waitForTimeout(200);
          }
          const resaved = await p.evaluate(() => ({
            errors: [...document.querySelectorAll<HTMLElement>('.save-error')].map((e) => e.innerText.trim()).filter(Boolean),
            pressed: [...document.querySelectorAll('.saved-item .save')].map((b) => b.getAttribute('aria-pressed')),
          }));
          claim('saved: unsaved then saved again, a story and a cut item, with no error', kinds === 'story,trim' && !resaved.errors.length && resaved.pressed.every((x) => x === 'true'), where, JSON.stringify({ kinds, ...resaved }));
          await p.reload({ waitUntil: 'networkidle' });
          await p.locator('.saved-item').first().waitFor();
          await p.waitForTimeout(200);
          claim('saved: saved again, both are still there after a reload', (await p.locator('.saved-item').count()) === 2, where);
          await p.locator('.saved-item').first().locator('.save').click();
          await p.waitForTimeout(150);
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
        claim('migrate: made whole by its edition, save time kept', whole.stored.length === 1 && whole.stored[0].whole && whole.stored[0].savedAt === '2026-12-06T04:00:00.000Z' && /Details and(\s|\u00A0)\d+(\s|\u00A0)sources/.test(whole.text), 'migrate', JSON.stringify(whole.stored));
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
          claim('offline: the kept copy\'s time is labelled plainly, "Copy kept at"', state.offline && state.shown && /^No connection\. Copy kept at \d\d:\d\d GMT\+5( on \d+ December)?\.$/.test(state.notice.replace(/\u00A0/g, ' ')), where, state.notice);
          claim('offline: the news cutoff is labelled plainly, "News up to"', /News up to \d\d:\d\d GMT\+5/.test(state.line.replace(/\u00A0/g, ' ')), where, state.line);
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
          await p.evaluate(async () => (await (async () => { const ns = (await caches.keys()).filter((n) => n.startsWith('stet-pages-')); const cs = await Promise.all(ns.map((n) => caches.open(n))); return { match: async (k: string) => (await Promise.all(cs.map((c) => c.match(k)))).find(Boolean), delete: async (k: string) => (await Promise.all(cs.map((c) => c.delete(k)))).some(Boolean) }; })()).delete('/'));
          await ctx.setOffline(true);
          await p.goto(`${BASE}/`, { waitUntil: 'load' });
          await p.waitForTimeout(300);
          const h1 = await p.locator('h1:visible').first().textContent();
          claim('offline with nothing kept: says so', !!h1?.startsWith('No connection'), `offline-empty ${tag}`, h1 ?? '');
          await check(p, `offline-empty ${tag}`);
          await shot(p, `offline-empty-${tag}`);
        });
      });

    if (want('small')) {
      // review 3, R10: on a wide screen, the focus ring on the circled stet clears its hint
      await visit(1280, 'light', '/', 'ring', async (p) => {
        await p.locator(`${LEAD} .save`).click();
        await p.waitForTimeout(400);
        await p.locator(`${LEAD} .save`).blur();
        await p.keyboard.press('Shift+Tab');
        await p.keyboard.press('Tab');
        await p.evaluate((sel) => (document.querySelector(`${sel} .save`) as HTMLElement).focus({ focusVisible: true } as FocusOptions), LEAD);
        await p.waitForTimeout(200);
        const g = await p.evaluate((sel) => {
          const b = document.querySelector(`${sel} .save`) as HTMLElement;
          const cs = getComputedStyle(b);
          const after = getComputedStyle(b, '::after');
          const r = b.getBoundingClientRect();
          const ringRight = r.right + parseFloat(cs.outlineOffset) + parseFloat(cs.outlineWidth);
          const hintLeft = r.left + parseFloat(after.left);
          return { focus: b.matches(':focus-visible'), ring: cs.outlineStyle, gap: hintLeft - ringRight, shown: after.opacity };
        }, LEAD);
        claim('the focus ring on the circled stet clears its hint by 4px or more', g.focus && g.ring !== 'none' && g.gap >= 4, 'ring 1280', JSON.stringify(g));
        await shot(p, 'saved-hint-focus-1280-light');
      });
      // review 3, R9: forced colours keep the current tab's indicator and draw the marks in a system colour
      for (const w of [390, 1280]) {
        await visit(w, 'light', '/', `forced ${w}`, async (p) => {
          await p.emulateMedia({ forcedColors: 'active' });
          await p.waitForTimeout(300);
          const f = await p.evaluate(() => {
            const tab = [...document.querySelectorAll<HTMLElement>('.tabs a[aria-current="page"] .tab')].find((x) => x.getClientRects().length)!;
            const cs = getComputedStyle(tab);
            const probe = document.createElement('i');
            probe.style.color = 'CanvasText';
            document.body.append(probe);
            const system = getComputedStyle(probe).color;
            probe.remove();
            const strokes = [...document.querySelectorAll('svg.marks path')].map((x) => getComputedStyle(x).stroke);
            return { border: `${cs.borderBottomStyle} ${cs.borderBottomWidth}`, system, strokes: [...new Set(strokes)] };
          });
          claim('forced colours: the current tab keeps its indicator, a border', /^solid [2-9]/.test(f.border), `forced ${w}`, f.border);
          claim('forced colours: the marks take a system colour', f.strokes.length > 0 && f.strokes.every((s) => s === f.system), `forced ${w}`, JSON.stringify(f));
          await shot(p, `forced-colors-${w}`);
        });
      }
      // review 3, R15: nothing cut: the opener says so plainly, with no strike and no caret
      await serve(dirs.uncut);
      await visit(390, 'light', '/', 'uncut', async (p) => {
        const o = await p.evaluate(() => ({ text: (document.querySelector('.tally') as HTMLElement).innerText.replace(/\s+/g, ' ').trim().replace(/^Edition No\. \d+\. /, ''), del: document.querySelectorAll('.tally del, .tally ins').length, marks: document.querySelectorAll('.tally svg.marks path').length }));
        claim('nothing cut: the opener states it plainly, no strike, no insert', o.text === `From ${uncut.counts.sourcesRead} sources, ${uncut.counts.kept} stories. Nothing was cut.` && o.del === 0 && o.marks === 0, 'uncut', JSON.stringify(o));
        await check(p, 'uncut', { marks: false });
        await shot(p, 'uncut-390-light');
      });
      await serve(dirs.fresh);
    }

    if (want('sweep')) {
      // review 3, R5: the left text edge holds for every insert at every width, 320 to 1600 in 4px steps
      const pages: [string, string][] = [[dirs.fresh, 'fixture'], [dirs.kinds, 'kinds'], [realDir, 'real']];
      for (const [dir, name] of pages) {
        if (name === 'real' && !realEdition && !existsSync(realManifest)) continue;
        await serve(dir);
        await visit(320, 'light', '/', `sweep ${name}`, async (p) => {
          const bad: string[] = [];
          for (let w = 320; w <= 1600; w += 4) {
            await p.setViewportSize({ width: w, height: 900 });
            await p.waitForTimeout(30);
            for (const x of await p.evaluate(INSET)) bad.push(`${w}: ${x}`);
          }
          claim('every insert that starts a line keeps the left text edge, 320 to 1600 in 4px steps', !bad.length, `sweep ${name}`, `${bad.length} cases: ${bad.slice(0, 4).join('; ')}`);
        });
      }
      await serve(dirs.fresh);
    }

    if (want('text-states')) {
      // review 3, R4: at 200% text, no page or state scrolls sideways, and no word breaks bare
      const at200 = async (p: Page, where: string, shotName?: string) => {
        await p.addStyleTag({ content: 'html { font-size: 200% !important; }' });
        await p.waitForTimeout(400);
        const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        claim('200%: no horizontal overflow, in every state', o <= 0, where, `${o}px`);
        const orphans = await p.evaluate(PUNCTSTART);
        claim('200%: no line starts with punctuation left behind, in every state', !orphans.length, where, orphans.slice(0, 3).join('; '));
        const bare = (await p.evaluate(BREAKS)).filter((x) => x.hyphens !== 'auto');
        claim('200%: a word breaks only with a hyphen, never bare, in every state', !bare.length, where, bare.slice(0, 4).map((x) => `${x.word} (${x.in})`).join('; '));
        if (shotName) await shot(p, shotName);
      };
      for (const w of [320, 390]) {
        // Saved with a story and a cut item
        await visit(w, 'light', '/', `text-200 saved ${w}`, async (p) => {
          await p.locator(`${LEAD} .save`).click();
          await p.locator('details.cut > summary').click();
          await p.waitForTimeout(300);
          await p.locator('.trims .trim .save').first().click();
          await p.waitForTimeout(300);
          await p.goto(`${BASE}/saved`, { waitUntil: 'networkidle' });
          await p.locator('.saved-item').nth(1).waitFor();
          await at200(p, `text-200 saved ${w}`, `text-200-saved-${w}-light`);
        });
        await visit(w, 'light', '/saved', `text-200 saved empty ${w}`, async (p) => at200(p, `text-200 saved empty ${w}`));
        await visit(w, 'light', '/no-such-page', `text-200 missing ${w}`, async (p) => at200(p, `text-200 missing ${w}`));
        await visit(w, 'light', '/offline', `text-200 offline page ${w}`, async (p) => at200(p, `text-200 offline page ${w}`));
        // Today offline, from the kept copy
        await visit(w, 'light', '/', `text-200 offline today ${w}`, async (p, ctx) => {
          await swReady(p);
          for (let i = 0; i < 50 && !(await hasKeptToday(p)); i++) await p.waitForTimeout(100);
          await ctx.setOffline(true);
          await p.reload({ waitUntil: 'load' });
          await at200(p, `text-200 offline today ${w}`, `text-200-offline-${w}-light`);
        });
        // Today did not load: offline, nothing kept
        await visit(w, 'light', '/saved', `text-200 error ${w}`, async (p, ctx) => {
          await swReady(p);
          await p.evaluate(async () => {
            const c = await (async () => { const ns = (await caches.keys()).filter((n) => n.startsWith('stet-pages-')); const cs = await Promise.all(ns.map((n) => caches.open(n))); return { match: async (k: string) => (await Promise.all(cs.map((c) => c.match(k)))).find(Boolean), delete: async (k: string) => (await Promise.all(cs.map((c) => c.delete(k)))).some(Boolean) }; })();
            await c.delete('/');
            await c.delete('/__data.json');
          });
          await ctx.setOffline(true);
          await p.locator('.tabs a[href="/"]:visible').click();
          await p.locator('.state h1').waitFor({ timeout: 6000 }).catch(() => {});
          await at200(p, `text-200 error ${w}`, `text-200-error-${w}-light`);
        });
      }
    }

    if (want('offline-more')) {
      // review 3, R2, R6, R7: the notice's words, a page that is not kept, and the connection coming back
      const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: ZONE }).format(new Date());
      for (const [dir, ed, w, s] of [[dirs.older, yesterday, 390, 'light'], [dirs.fresh, fresh, 1280, 'dark']] as const) {
        await serve(dir);
        const tag = `${w}-${s} ${ed.date}`;
        await visit(w, s, '/', `offline-more ${tag}`, async (p, ctx) => {
          const where = `offline-more ${tag}`;
          await swReady(p);
          for (let i = 0; i < 50 && !(await hasKeptToday(p)); i++) await p.waitForTimeout(100);
          await ctx.setOffline(true);
          await p.reload({ waitUntil: 'load' });
          await p.waitForTimeout(400);
          const notice = ((await p.locator('.notice--offline').innerText()) ?? '').replace(/\u00A0/g, ' ');
          const t = notice.match(/\d\d:\d\d/)?.[0] ?? '??';
          const keptToday = day === new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' }).format(new Date(`${ed.date}T12:00:00Z`));
          const want2 = `No connection. Copy kept at ${t} GMT+5${keptToday ? '' : ` on ${day}`}.`;
          claim('offline: the notice reads exactly as written, kept on the edition\'s day or another', notice === want2, where, `"${notice}" vs "${want2}"`);
          await check(p, where);
          await shot(p, `offline-notice-${w}-${s}`);
          // the connection comes back: the notice goes
          await ctx.setOffline(false);
          // the page asks the server again before it drops the notice; on a busy machine that
          // answer has taken longer than the 600 ms this used to wait, so look until it is gone
          const gone = () => p.evaluate(() => ({ attr: document.documentElement.hasAttribute('data-offline'), shown: !!(document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent }));
          let after = await gone();
          const since = Date.now();
          while ((after.attr || after.shown) && Date.now() - since < 4000) {
            await p.waitForTimeout(100);
            after = await gone();
          }
          metrics[`offlineNoticeGone ${tag}`] = Date.now() - since;
          // and it stays gone: a late answer from the device's copy must not bring it back
          if (!after.attr && !after.shown) {
            await p.waitForTimeout(700);
            after = await gone();
          }
          claim('offline: the "No connection" notice goes when the connection returns', !after.attr && !after.shown, where, JSON.stringify(after));
          // offline, a page that is not on the device: say so, and lead to Today, which is
          await ctx.setOffline(true);
          await p.goto(`${BASE}/no-such-page`, { waitUntil: 'load' });
          await p.waitForTimeout(300);
          const nope = await p.evaluate(() => ({ h1: document.querySelector('h1')?.textContent ?? '', text: (document.querySelector('main') as HTMLElement | null)?.innerText ?? '', today: !!document.querySelector('main a[href="/"]') }));
          claim('offline, a page not kept: says it is not available offline and leads to Today, never "no edition"', /not available offline/i.test(nope.h1 + nope.text) && nope.today && !/no (copy of )?(today's )?edition/i.test(nope.text), where, JSON.stringify(nope));
          await check(p, `${where} unknown`);
          await shot(p, `offline-unknown-${w}-${s}`);
          await p.locator('main a[href="/"]').first().click();
          await p.waitForTimeout(600);
          claim('offline, from that page to Today: the kept edition', (await p.locator('.story').count()) === ed.stories.length, where);
        });
      }
      await serve(dirs.fresh);
    }

    if (want('offnav')) {
      // review N2: every in-app navigation works offline, both ways, when the edition is on the device
      for (const [w, s] of [[390, 'light'], [768, 'dark'], [1280, 'dark'], [320, 'light']] as const) {
        const tag = `${w}-${s}`;
        console.log(`offnav ${tag}`);
        await visit(w, s, '/', `offnav ${tag}`, async (p, ctx) => {
          const where = `offnav ${tag}`;
          await swReady(p);
          const kept = async () => p.evaluate(async () => {
            const c = await (async () => { const ns = (await caches.keys()).filter((n) => n.startsWith('stet-pages-')); const cs = await Promise.all(ns.map((n) => caches.open(n))); return { match: async (k: string) => (await Promise.all(cs.map((c) => c.match(k)))).find(Boolean), delete: async (k: string) => (await Promise.all(cs.map((c) => c.delete(k)))).some(Boolean) }; })();
            return !!(await c.match('/')) && !!(await c.match('/__data.json'));
          });
          for (let i = 0; i < 60 && !(await kept()); i++) await p.waitForTimeout(100);
          claim('offline: the service worker keeps Today and the data the router asks for', await kept(), where);
          await ctx.setOffline(true);
          const onToday = async (how: string) => {
            await p.locator('.tally, .state h1').first().waitFor({ timeout: 6000 }).catch(() => {});
            await p.waitForTimeout(200);
            const r = await p.evaluate(() => ({
              stories: document.querySelectorAll('.story').length,
              error: document.querySelector('.state h1')?.textContent ?? null,
              notice: (document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent != null,
              text: ((document.querySelector('.notice--offline') as HTMLElement | null)?.innerText ?? '').replace(/ /g, ' '),
            }));
            claim(`offline: ${how} shows the edition kept on the device, and says it is offline`, r.stories === fresh.stories.length && !r.error && r.notice && /^No connection\. Copy kept at/.test(r.text), where, JSON.stringify(r));
          };
          const onSaved = async (how: string) => {
            await p.locator('.saved-head, .state h1').first().waitFor({ timeout: 6000 }).catch(() => {});
            const h1 = await p.locator('main h1:visible').first().textContent().catch(() => null);
            claim(`offline: ${how} shows Saved`, h1 === 'Saved', where, String(h1));
          };
          await p.locator('.tabs a[href="/saved"]:visible').click();
          await onSaved('Today to Saved by the tab');
          await p.locator('.tabs a[href="/"]:visible').click();
          await onToday('Saved to Today by the tab');
          await check(p, `${where} today`);
          await shot(p, `offnav-today-${tag}`);
          await p.locator('.tabs a[href="/saved"]:visible').click();
          await onSaved('Today to Saved again');
          await p.locator('.wordmark').click();
          await onToday('Saved to Today by the wordmark');
          // Saved opened offline from the device, then Today
          await p.goto(`${BASE}/saved`, { waitUntil: 'load' });
          await onSaved('Saved loaded offline');
          await p.locator('.tabs a[href="/"]:visible').click();
          await onToday('Saved (loaded offline) to Today by the tab');
          // back online: the next Today is the server's, and the offline notice goes
          await ctx.setOffline(false);
          await p.locator('.tabs a[href="/saved"]:visible').click();
          await onSaved('Today to Saved, online again');
          await p.locator('.tabs a[href="/"]:visible').click();
          await p.locator('.tally').waitFor();
          await p.waitForTimeout(300);
          const shown = await p.evaluate(() => (document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent != null);
          claim('online again: Today no longer says it is offline', !shown, where);
        });
      }
      // nothing kept: the error says what is true, and trying again leads to the offline page
      await visit(390, 'light', '/saved', 'offnav none', async (p, ctx) => {
        await swReady(p);
        await p.evaluate(async () => {
          const c = await (async () => { const ns = (await caches.keys()).filter((n) => n.startsWith('stet-pages-')); const cs = await Promise.all(ns.map((n) => caches.open(n))); return { match: async (k: string) => (await Promise.all(cs.map((c) => c.match(k)))).find(Boolean), delete: async (k: string) => (await Promise.all(cs.map((c) => c.delete(k)))).some(Boolean) }; })();
          await c.delete('/');
          await c.delete('/__data.json');
        });
        await ctx.setOffline(true);
        await p.locator('.tabs a[href="/"]:visible').click();
        await p.locator('.state h1').waitFor({ timeout: 6000 }).catch(() => {});
        const err = await p.evaluate(() => ({ h1: document.querySelector('.state h1')?.textContent, p: document.querySelector('.state p')?.textContent }));
        claim('offline, nothing kept: the error says the device has no copy', err.h1 === 'Today did not load.' && /no copy of today's edition on this device/i.test(err.p ?? ''), 'offnav none', JSON.stringify(err));
        await check(p, 'offnav none', { marks: false });
        await shot(p, 'offnav-none-390-light');
        await p.locator('.retry').click();
        await p.locator('h1:visible').first().waitFor();
        await p.waitForTimeout(300);
        const h1 = await p.locator('main h1:visible').first().textContent();
        claim('offline, nothing kept: trying again shows the offline page', !!h1?.startsWith('No connection'), 'offnav none', String(h1));
      });
    }

    if (want('nav')) {
      console.log('nav: loading and retry');
      for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
        const tag = `${w}-${s}`;
        await visit(w, s, '/saved', `nav ${tag}`, async (p, ctx) => {
          // a slow Today: the loading line appears, then the page
          // on the context, so the service worker's fetch of the data is slow too
          await ctx.route('**/__data.json*', async (route) => {
            await new Promise((r) => setTimeout(r, 1500));
            await route.continue();
          });
          await p.locator('.tabs a[href="/"]:visible').click();
          await p.waitForTimeout(700);
          const loading = await p.locator('.loading span').textContent().catch(() => null);
          claim('loading: a slow page says it is loading', loading === 'Loading Today', `nav ${tag}`, String(loading));
          await shot(p, `loading-${tag}`);
          await p.locator('.tally').waitFor();
          await p.waitForTimeout(200);
          claim('loading: the line goes when the page arrives', (await p.locator('.loading span').count()) === 0, `nav ${tag}`);
          await check(p, `nav today ${tag}`);
          await p.unroute('**/__data.json*');
          // a failed load (nothing kept on the device): says so, offers to try again, and the retry works
          await p.locator('.tabs a[href="/saved"]:visible').click();
          await p.locator('.saved-head').waitFor();
          await swReady(p);
          await p.waitForTimeout(500);
          await p.evaluate(async () => {
            const c = await (async () => { const ns = (await caches.keys()).filter((n) => n.startsWith('stet-pages-')); const cs = await Promise.all(ns.map((n) => caches.open(n))); return { match: async (k: string) => (await Promise.all(cs.map((c) => c.match(k)))).find(Boolean), delete: async (k: string) => (await Promise.all(cs.map((c) => c.delete(k)))).some(Boolean) }; })();
            await c.delete('/');
            await c.delete('/__data.json');
          });
          await ctx.setOffline(true);
          await p.locator('.tabs a[href="/"]:visible').click();
          await p.locator('.retry').waitFor({ timeout: 5000 }).catch(() => {});
          const err = await p.evaluate(() => ({ h1: document.querySelector('h1')?.textContent, retry: !!document.querySelector('.retry') }));
          claim('retry: a failed load says so and offers to try again', /did not load\.$/.test(err.h1 ?? '') && err.retry, `nav ${tag}`, JSON.stringify(err));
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
      const page = html.toString();
      const cutAt = page.indexOf('<details class="cut"');
      const cutHtml = cutAt >= 0 ? page.slice(cutAt, page.indexOf('</details>', page.indexOf('class="noise', cutAt)) + 10) : '';
      metrics.html = { raw: html.byteLength, overTheWire: wire.bytes, encoding: wire.encoding, hydrationPayload: payload.length, closedCutList: Buffer.byteLength(cutHtml) };
      // 60 KB was the bar until SvelteKit 3, whose own runtime is 1.6 KB heavier (58.5 KB became 60.2 KB)
      claim('JavaScript for Today under 61 KB compressed (inline marks included)', br + brotliCompressSync(Buffer.from(inline)).length < 61_000, 'measure', `${br}`);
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
        if (tag === '390-light' || tag === '1280-dark') await axNames(p, `kinds ${tag}`, kinds.stories);
        const n = await p.evaluate(() => ({ dots: document.querySelectorAll('svg.marks path.dots').length, keep: document.querySelectorAll('.keep').length }));
        claim('words that stand carry stet dots', n.keep === 1 && n.dots >= 1, `kinds ${tag}`, JSON.stringify(n));
        void r;
        await scrollTo(p, REMOVED_ID, -20);
        await shot(p, `kinds-${tag}`);
      });
    });
  }

  // a long cut list, as the pipeline now writes it: rows that share a reason come under it
  if (want('long')) {
    await serve(dirs.long);
    {
      const html = await (await fetch(BASE + '/')).text();
      const shared = new Map<string, number>();
      for (const t of long.trims) shared.set(t.why.toLowerCase(), (shared.get(t.why.toLowerCase()) ?? 0) + 1);
      const hidden = [...shared.values()].filter((n) => n > 8).reduce((a, n) => a + n - 5, 0);
      const rows = html.match(/<article class="trim[" ]/g)?.length ?? 0;
      claim('the rows behind "Show N more" are not in the page until opened', hidden > 0 && rows === long.trims.length - hidden, 'long html', `${rows} rows of ${long.trims.length}, ${hidden} behind the button`);
      metrics.longHtml = { raw: Buffer.byteLength(html), rows };
    }
    await each(async (w, s, tag) => {
      console.log(`long ${tag}`);
      await visit(w, s, '/', `long ${tag}`, async (p) => {
        await p.locator('details.cut > summary').click();
        await p.waitForTimeout(350);
        const g = await p.evaluate(() => ({
          groups: [...document.querySelectorAll('.trim-group')].map((x) => ({ why: x.querySelector('.group-why span')!.textContent, n: x.querySelectorAll('.trim').length, reasons: x.querySelectorAll('.trim-why').length })),
          single: [...document.querySelectorAll('.trims > li:not(.trim-group) .trim')].map((x) => !!x.querySelector('.trim-why')),
          rows: document.querySelectorAll('.trim').length,
          height: document.querySelector('.cut-body')!.getBoundingClientRect().height,
        }));
        const shared = new Map<string, number>();
        for (const t of long.trims) shared.set(t.why.toLowerCase(), (shared.get(t.why.toLowerCase()) ?? 0) + 1);
        const expectGroups = [...shared.values()].filter((n) => n >= 3).length;
        const big = [...shared.entries()].filter(([, n]) => n > 8);
        claim('long cut list: each reason shared by three or more is read once, over its titles', g.groups.length === expectGroups && g.groups.every((x) => x.n >= 3 && x.reasons === 0) && g.single.every(Boolean) && g.rows === long.trims.length - big.reduce((a, [, n]) => a + n - 5, 0), `long ${tag}`, JSON.stringify(g.groups));
        await showMore(p, `long ${tag}`, big.map(([, n]) => n));
        (metrics.longCutHeight ??= {} as Record<string, number>) as Record<string, number>;
        (metrics.longCutHeight as Record<string, number>)[tag] = Math.round(g.height);
        await check(p, `long ${tag}`);
        await scrollTo(p, '.cut-body', -40);
        await shot(p, `long-cut-${tag}`);
        await scrollTo(p, '.trim-group >> nth=1', -40);
        await shot(p, `long-cut-2-${tag}`);
      });
    });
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
    // the file the manifest names was changed after it was published: its digest no longer matches
    ['digest', dirs.digest, 'this is the last good one'],
    // the manifest itself is damaged
    ['damaged', dirs.damaged, 'failed its checks'],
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
        if (name === 'digest') claim('state digest: the last good edition is the earlier one', body.includes('No. 1, 5 December') && body.includes('sha256'), `${name} ${tag}`);
        if (name === 'invalid' || name === 'fallback' || name === 'digest' || name === 'damaged') {
          await p.locator('.problems summary').click();
          await p.waitForTimeout(100);
        }
        await check(p, `${name} ${tag}`);
        await shot(p, `${name}-${tag}`, name === 'none' || name === 'invalid' || name === 'damaged');
      });
    });
  }

  if (want('real')) {
    // the pipeline's edition, read the way the app reads it: through the manifest
    let problems: string[] = ['no data/editions/manifest.json yet'];
    try {
      if (existsSync(realManifest)) {
        const m = JSON.parse(readFileSync(realManifest, 'utf8'));
        problems = validateManifest(m);
        if (!problems.length) {
          const body = readFileSync(join(realDir, 'editions', m.edition.file));
          problems = sha(body.toString('utf8')) === m.edition.sha256 ? validateEdition(JSON.parse(body.toString('utf8'))) : ['digest does not match'];
        }
      }
    } catch (e) {
      problems = [(e as Error).message];
    }
    if (problems.length) console.log(`real: the pipeline's edition is not valid yet, skipped (${problems[0]})`);
    else {
      const m = JSON.parse(readFileSync(realManifest, 'utf8'));
      realEdition = JSON.parse(readFileSync(join(realDir, 'editions', m.edition.file), 'utf8'));
      for (const st of realEdition.stories) {
        const f = fragmentProblems(st.delta);
        claim('real: every delta reads whole with its struck words gone', !f.length, `real ${st.id}`, f.join('; '));
      }
      await serve(realDir);
      await each(async (w, s, tag) => {
        console.log(`real ${tag}`);
        await visit(w, s, '/', `real ${tag}`, async (p) => {
          await check(p, `real ${tag}`);
          if (tag === '390-light' || tag === '1280-dark') await axNames(p, `real ${tag}`, realEdition.stories);
          await shot(p, `real-first-${tag}`);
          // the whole page, what was cut open, in pieces a screen or two tall
          await p.locator('details.cut > summary').click();
          await p.waitForTimeout(300);
          await check(p, `real cut open ${tag}`);
          await scrollTo(p, '.cut-body', -40);
          await shot(p, `real-cut-${tag}`);
          const reasons = new Map<string, number>();
          for (const t of realEdition.trims) reasons.set(t.why.trim().toLowerCase(), (reasons.get(t.why.trim().toLowerCase()) ?? 0) + 1);
          await showMore(p, `real ${tag}`, [...reasons.values()].filter((n) => n > 8));
          if (tag === '320-light') {
            // review 3, R12: at 200%, with every story open, code keeps a hyphenated word whole when it fits
            for (const s of await p.locator('.story .more > summary').all()) await s.click();
            await p.addStyleTag({ content: 'html { font-size: 200% !important; }' });
            await p.waitForTimeout(400);
            const hc = await p.evaluate(HYCODE);
            claim('200%: code breaks at its inner hyphen only when the whole word cannot fit (real edition)', !hc.out.length, `real 200% ${tag}`, `${hc.n}: ${hc.out.slice(0, 3).join('; ')}`);
            const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
            claim('200%: no horizontal overflow (real edition, all open)', o <= 0, `real 200% ${tag}`, `${o}px`);
            const orphans = await p.evaluate(PUNCTSTART);
            claim('200%: no line starts with punctuation left behind (real edition)', !orphans.length, `real 200% ${tag}`, orphans.slice(0, 3).join('; '));
            await p.addStyleTag({ content: 'html { font-size: 100% !important; }' });
            for (const s of await p.locator('.story .more > summary').all()) await s.click();
            await p.waitForTimeout(400);
          }
          const h = await p.evaluate(() => document.documentElement.scrollHeight);
          const step = w < 700 ? 1600 : 1800;
          for (let y = 0, i = 1; y < h; y += step, i++) {
            await p.screenshot({ path: join(shots, `real-page-${tag}-${i}.png`), fullPage: true, clip: { x: 0, y, width: w, height: Math.min(step, h - y) } });
          }
        });
      });
    }
  }
  // The rest, Settings, sending links, the owner key, Saved across devices (walk-widen.ts)
  if (['rest', 'settings', 'share', 'flow', 'perf', 'real'].some((g) => want(g) || only.some((o) => o.startsWith(g))))
    await widen({ browser, BASE, PORT, web, tmp, shots, WIDTHS, want, only, serve, context, watch, check, shot, claim, swReady, scrollTo, dataDir, fresh, yesterday, broken, hoursAgo, metrics, WORDS, realDir, realEdition: () => realEdition });
} finally {
  await browser.close();
  await stop();
  rmSync(tmp, { recursive: true, force: true });
}

metrics.outboundMarksChecked = outboundChecked;
writeFileSync(join(shots, 'walk.json'), JSON.stringify({ at: new Date().toISOString(), failures, claims, metrics }, null, 2));
const tally = Object.entries(claims).map(([k, v]) => `${v.fail ? 'FAIL' : 'ok  '} ${k} (${v.pass}${v.fail ? `, ${v.fail} failed` : ''})`);
console.log('\n' + tally.join('\n'));
console.log(failures.length ? `\n${failures.length} failures` : '\nwalk passed');
process.exit(failures.length ? 1 : 0);
