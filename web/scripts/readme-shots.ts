// Makes the pictures in docs/images that the README shows, from a running Stet.
//
//   STET_OWNER_KEY=<the server's key> pnpm --dir web readme-shots [base]
//
// base defaults to http://127.0.0.1:5312. Start the server on a copy of a data folder, not
// the one you read every day: the script signs in to show Settings with its controls, which
// writes data/reader/sessions.json, and signs out again at the end. CONTRIBUTING.md has the
// steps. Uses the local Chromium (tests/browser.ts).
//
// Each screen is the real app, taken at twice the pixels: Today and Settings 1120 CSS px
// wide, the phone screens 390. Every edge falls in a gap between lines: a phone screen ends
// (at the top of its tab bar) after a whole row or block, never inside one.
//
// The phone pair is one story opened, from its headline to its sources, beside the end of
// the edition with the cut list open. The story is STET_SHOT_STORY=<story id> if set, else
// the first that fits on one screen with its details open, one with a quotation first. Read
// the story before you commit the picture. The rest starts at its Changelogs section. Phone
// screens are set on the app's own ground colour, each in a hairline of its rule colour,
// both read from the page.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launch } from '../tests/browser.ts';

const BASE = (process.argv[2] ?? 'http://127.0.0.1:5312').replace(/\/$/, '');
const KEY = process.env.STET_OWNER_KEY ?? '';
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs/images');
const PHONE = 390;
const DESK = 1120;
const GUTTER = 28;
type Scheme = 'light' | 'dark';

if (KEY.length < 24) {
  console.error('Set STET_OWNER_KEY to the running server\'s key (24 characters or more), to show Settings signed in.');
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

async function context(browser: Browser, width: number, height: number, scheme: Scheme): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: scheme,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
}

/** Loads a page and waits until its fonts are in and nothing moves. */
async function open(ctx: BrowserContext, path: string): Promise<Page> {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.log(`${path}: page error: ${e.message}`));
  const res = await p.goto(BASE + path, { waitUntil: 'networkidle' });
  if (!res?.ok()) throw new Error(`${path}: ${res?.status()}`);
  await settle(p);
  return p;
}

async function settle(p: Page) {
  await p.evaluate(() => document.fonts.ready);
  // no caret, no focus ring, no hover left over from a click
  await p.addStyleTag({ content: '*, *::before, *::after { caret-color: transparent !important; } :focus, :focus-visible { outline: none !important; box-shadow: none !important; }' });
  await p.mouse.move(0, 0);
  await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await p.waitForTimeout(250);
}

/** The vertical extent of the ink of every line of text and every drawn mark, in page coordinates. */
function inkBands(p: Page): Promise<[number, number][]> {
  return p.evaluate(() => {
    const out: [number, number][] = [];
    // inset: a share of a line's box (its top and bottom) is the font's room, not ink
    const add = (r: DOMRect, inset = 0) => r.width > 0 && r.height > 0 && out.push([r.top + scrollY + r.height * inset, r.bottom + scrollY - r.height * inset]);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent?.trim()) continue;
      const el = n.parentElement;
      // a closed <details> keeps laying out its body in Chromium, though none of it shows
      if (!el || el.closest('.tabs, .vh, [hidden], details:not([open]) > :not(summary)') || getComputedStyle(el).visibility === 'hidden') continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) add(r, 0.12);
    }
    // drawn things; a button counts by its text, not its larger hit area
    for (const el of document.querySelectorAll('svg, img, input, textarea, [role="checkbox"]')) {
      if (el.closest('.tabs, [hidden], details:not([open]) > :not(summary)')) continue;
      add(el.getBoundingClientRect());
    }
    return out;
  });
}

const clear = (bands: [number, number][], y: number, margin: number) => bands.every(([a, b]) => y < a - margin || y > b + margin);

/** The tab bar's height on a phone (0 when there is none). */
const navHeight = (p: Page) => p.evaluate(() => {
  const bar = [...document.querySelectorAll<HTMLElement>('.tabs')].find((n) => getComputedStyle(n).position === 'fixed' && n.offsetHeight > 0);
  return bar ? bar.getBoundingClientRect().height : 0;
});

/** The page's own ground and rule colours, from its custom properties. */
const tokens = (p: Page) => p.evaluate(() => {
  const cs = getComputedStyle(document.documentElement);
  return { ground: cs.getPropertyValue('--ground').trim(), rule: cs.getPropertyValue('--rule').trim() };
});

/** The gap between the first story and the second: the last ink of the one, the top of the other. */
async function storyGap(p: Page) {
  const next = await p.locator('main article').nth(1).evaluate((a) => a.getBoundingClientRect().top + scrollY);
  const end = Math.max(...(await inkBands(p)).filter(([, b]) => b < next).map(([, b]) => b));
  return { end, next };
}

/**
 * Scrolls so that the screen starts in a gap within [lo, hi] (nearest `want`) and ends just
 * after one of the elements `rows` names, above the tab bar. Returns false when none fits.
 */
async function endAfterRow(p: Page, rows: string, height: number, want: number, lo: number, hi: number): Promise<boolean> {
  const bands = await inkBands(p);
  const nav = await navHeight(p);
  // where each row's last line of text ends (a row's box can run on into the gap below it)
  const bottoms = await p.locator(rows).evaluateAll((els) => els.map((e) => {
    let end = 0;
    const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent?.trim() || n.parentElement?.closest('.vh')) continue;
      const r = document.createRange();
      r.selectNodeContents(n);
      for (const q of r.getClientRects()) end = Math.max(end, q.bottom);
    }
    return end + scrollY;
  }));
  let best: number | null = null;
  for (const b of bottoms) {
    for (const pad of [20, 16, 24, 12, 28]) {
      const y = Math.round(b + pad - (height - nav));
      if (y < lo || y > hi || !clear(bands, y, 6) || !clear(bands, y + height - nav, 4)) continue;
      if (best === null || Math.abs(y - want) < Math.abs(best - want)) best = y;
    }
  }
  if (best === null) return false;
  await p.evaluate((top) => window.scrollTo(0, top), best);
  await p.waitForTimeout(150);
  return true;
}

/** Top of an element in page coordinates. */
const topOf = (p: Page, sel: string) => p.locator(sel).first().evaluate((e) => e.getBoundingClientRect().top + scrollY);

async function save(name: string, png: Buffer) {
  writeFileSync(resolve(OUT, name), png);
  console.log(`wrote docs/images/${name} (${Math.round(png.length / 1024)} KB)`);
}

/** Places screens side by side on the ground colour, each in a hairline, with even gutters. */
async function compose(browser: Browser, shots: Buffer[], width: number, height: number, t: { ground: string; rule: string }, scale: number): Promise<Buffer> {
  const w = shots.length * (width + 2) + (shots.length + 1) * GUTTER;
  const h = height + 2 + 2 * GUTTER;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  const p = await ctx.newPage();
  const imgs = shots.map((b) => `<img src="data:image/png;base64,${b.toString('base64')}" width="${width}" height="${height}">`).join('');
  await p.setContent(`<!doctype html><html><head><style>
    html, body { margin: 0; background: ${t.ground}; }
    body { display: flex; gap: ${GUTTER}px; padding: ${GUTTER}px; }
    img { display: block; border: 1px solid ${t.rule}; }
  </style></head><body>${imgs}</body></html>`);
  await p.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  const png = await p.screenshot({ type: 'png' });
  await ctx.close();
  return png;
}

const browser = await launch();
try {
  for (const scheme of ['light', 'dark'] as const) {
    let t = { ground: '', rule: '' };

    // ---- Today on a desktop: the masthead, the opener and the first story, ending in the gap after it
    {
      const ctx = await context(browser, DESK, 800, scheme);
      const p = await open(ctx, '/');
      t = await tokens(p);
      const g = await storyGap(p);
      const bottom = Math.round(g.end + Math.min(40, (g.next - g.end) / 2));
      await save(`today-${scheme}.png`, await p.screenshot({ clip: { x: 0, y: 0, width: DESK, height: bottom } }));
      await ctx.close();
    }

    // ---- two phone screens: one story opened, from its headline to its sources; the end of
    // the edition with the cut list open, ending after a whole row
    {
      // the story: STET_SHOT_STORY=<story id>, else the first that fits whole on a phone with
      // its details open, one with a quotation first
      const probe = await context(browser, PHONE, 844, scheme);
      const p = await open(probe, '/');
      const fits: { id: string; quote: boolean; top: number; end: number }[] = [];
      for (const a of await p.locator('main article.story').all()) {
        await a.locator('.more > summary').click();
        await settle(p);
        fits.push(await a.evaluate((el) => ({ id: el.id, quote: !!el.querySelector('blockquote'), top: el.getBoundingClientRect().top + scrollY, end: el.querySelector('.sources')!.getBoundingClientRect().bottom + scrollY })));
        await a.locator('.more > summary').click();
      }
      const short = fits.filter((f) => f.end - f.top <= 760);
      const pick = fits.find((f) => f.id === process.env.STET_SHOT_STORY) ?? short.find((f) => f.quote) ?? short[0];
      if (!pick) throw new Error('no story fits on a phone with its details open; set STET_SHOT_STORY');
      console.log(`story: ${pick.id}`);
      const nav = await navHeight(p);
      await probe.close();

      const ctx = await context(browser, PHONE, 844, scheme);
      const s1 = await open(ctx, '/');
      const story = s1.locator(`main article[id="${pick.id}"]`);
      await story.locator('.more > summary').click();
      await settle(s1);
      const top = Math.round((await story.evaluate((el) => el.getBoundingClientRect().top + scrollY)) - 20);
      const end = await story.locator('.sources').evaluate((el) => el.getBoundingClientRect().bottom + scrollY);
      // every height whose bottom edge falls in a gap after the story's sources
      const bands1 = await inkBands(s1);
      const heights: number[] = [];
      for (let b = Math.round(end + 12); b <= end + 120; b += 2) if (clear(bands1, b, 6)) heights.push(b - top + nav);

      // the end of the edition, at one of those heights
      const s2 = await open(ctx, '/');
      await s2.locator('details.cut > summary').click();
      await settle(s2);
      const mark = await topOf(s2, '.endmark');
      let height = 0;
      for (const h of heights) {
        await s2.setViewportSize({ width: PHONE, height: h });
        if (await endAfterRow(s2, 'details.cut .trim', h, mark - 24, mark - 60, mark - 8)) {
          height = h;
          break;
        }
      }
      if (!height) throw new Error('no height suits both the story and the end of the edition');
      await s1.setViewportSize({ width: PHONE, height });
      await s1.evaluate((y) => window.scrollTo(0, y), top);
      await s1.waitForTimeout(150);
      const shots = [await s1.screenshot(), await s2.screenshot()];
      await s1.close();
      await s2.close();
      await ctx.close();
      await save(`phone-${scheme}.png`, await compose(browser, shots, PHONE, height, t, 2));
    }

    // ---- The rest on a phone: the changelogs, ending after a whole row
    {
      const ctx = await context(browser, PHONE, 800, scheme);
      const p = await open(ctx, '/rest');
      const head = await topOf(p, '#changelogs-h');
      let done = false;
      for (let k = 0; k <= 90 && !done; k++) {
        const h = 800 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 2;
        await p.setViewportSize({ width: PHONE, height: h });
        if (await endAfterRow(p, '#changelogs .rest-list > li', h, head - 24, head - 40, head - 12)) {
          await save(`the-rest-${scheme}.png`, await compose(browser, [await p.screenshot()], PHONE, h, t, 2));
          done = true;
        }
      }
      if (!done) throw new Error('no clean screen for the changelogs');
      await ctx.close();
    }

    // ---- Settings, signed in so the controls show: the edition block, ending after the last run
    {
      const ctx = await context(browser, DESK, 800, scheme);
      const signin = await ctx.request.post(`${BASE}/api/owner`, { data: { key: KEY }, headers: { origin: BASE } });
      if (!signin.ok()) throw new Error(`sign-in: ${signin.status()} ${await signin.text()}`);
      try {
        const p = await open(ctx, '/settings');
        const end = await p.locator('#edition').evaluate((s) => s.getBoundingClientRect().bottom + scrollY);
        await save(`settings-${scheme}.png`, await p.screenshot({ clip: { x: 0, y: 0, width: DESK, height: Math.round(end + 32) } }));
      } finally {
        await ctx.request.delete(`${BASE}/api/owner`, { headers: { origin: BASE } });
        await ctx.close();
      }
    }
  }
} finally {
  await browser.close();
}
