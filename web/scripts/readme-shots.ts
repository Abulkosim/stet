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
// wide, the phone screens 390. A phone screen is as tall as needed for its bottom edge (the
// top of the tab bar) to fall in a gap between lines, and a scrolled one starts in a gap
// too. The phone screens are set side by side on the app's own ground colour, with a
// hairline in its rule colour round each, both read from the page; the row of three is
// scaled to about 1600 pixels across.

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

/**
 * Scrolls near `want` so that the top edge and the bottom edge of what shows (above the
 * tab bar) both fall in gaps between lines. Prefers the nearest such place.
 */
async function scrollClean(p: Page, want: number, height: number) {
  const bands = await inkBands(p);
  const nav = await navHeight(p);
  const max = await p.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  for (const margin of [12, 8, 4, 2]) {
    for (let d = 0; d <= 160; d++) {
      for (const y of [want - d, want + d]) {
        if (y < 0 || y > max) continue;
        if ((y === 0 || clear(bands, y, margin)) && clear(bands, y + height - nav, margin)) {
          await p.evaluate((top) => window.scrollTo(0, top), y);
          await p.waitForTimeout(150);
          return;
        }
      }
    }
  }
  throw new Error(`no clean place to stop near ${want}`);
}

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

/** A height near `want` whose bottom edge (above the tab bar) falls in a gap, at the top of the page. */
async function cleanHeight(p: Page, want: number): Promise<number> {
  const bands = await inkBands(p);
  const nav = await navHeight(p);
  for (const margin of [12, 8, 4]) {
    for (let d = 0; d <= 120; d++) for (const h of [want - d, want + d]) if (clear(bands, h - nav, margin)) return h;
  }
  throw new Error(`no clean height near ${want}`);
}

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
    // ---- Today on a desktop: the masthead, the opener and the first story, ending in the gap after it
    {
      const ctx = await context(browser, DESK, 800, scheme);
      const p = await open(ctx, '/');
      const g = await storyGap(p);
      const bottom = Math.round(g.end + Math.min(40, (g.next - g.end) / 2));
      await save(`today-${scheme}.png`, await p.screenshot({ clip: { x: 0, y: 0, width: DESK, height: bottom } }));
      await ctx.close();
    }

    // ---- three phone screens: Today, the first story opened, what was cut
    let height = 0;
    let t = { ground: '', rule: '' };
    const shots: Buffer[] = [];
    {
      // as tall as the first story: the tab bar starts in the gap after it
      const probe = await context(browser, PHONE, 844, scheme);
      const p = await open(probe, '/');
      const g = await storyGap(p);
      height = Math.round(g.end + Math.min(24, (g.next - g.end) / 2) + (await navHeight(p)));
      t = await tokens(p);
      await probe.close();
    }
    const ctx = await context(browser, PHONE, height, scheme);
    {
      const p = await open(ctx, '/');
      shots.push(await p.screenshot());
      await p.close();
    }
    {
      // the end of the opened story: what changed, and the sources it was written from
      const p = await open(ctx, '/');
      const more = p.locator('main article').first().locator('.more');
      await more.locator('summary').click();
      await settle(p);
      const nav = await navHeight(p);
      const top = await more.locator('.sources').evaluate((d, shown) => d.getBoundingClientRect().bottom + scrollY + 20 - shown, height - nav);
      await scrollClean(p, top, height);
      shots.push(await p.screenshot());
      await p.close();
    }
    {
      const p = await open(ctx, '/');
      await p.locator('details.cut > summary').click();
      await settle(p);
      const top = await p.locator('details.cut').evaluate((d) => d.getBoundingClientRect().top + scrollY - 96);
      await scrollClean(p, top, height);
      shots.push(await p.screenshot());
      await p.close();
    }
    await ctx.close();
    // about 1600 pixels across: sharp at twice the README's 760-pixel column
    await save(`phone-${scheme}.png`, await compose(browser, shots, PHONE, height, t, 1.25));

    // ---- The rest on a phone
    {
      const probe = await context(browser, PHONE, 844, scheme);
      const h = await cleanHeight(await open(probe, '/rest'), 780);
      await probe.close();
      const ctx = await context(browser, PHONE, h, scheme);
      const p = await open(ctx, '/rest');
      await save(`the-rest-${scheme}.png`, await compose(browser, [await p.screenshot()], PHONE, h, t, 2));
      await ctx.close();
    }

    // ---- Settings, signed in so the controls show: the edition, then the topics
    {
      const ctx = await context(browser, DESK, 800, scheme);
      const signin = await ctx.request.post(`${BASE}/api/owner`, { data: { key: KEY }, headers: { origin: BASE } });
      if (!signin.ok()) throw new Error(`sign-in: ${signin.status()} ${await signin.text()}`);
      try {
        const p = await open(ctx, '/settings');
        const end = await p.locator('#topics').evaluate((s) => s.getBoundingClientRect().bottom + scrollY);
        await save(`settings-${scheme}.png`, await p.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: DESK, height: Math.round(end + 24) } }));
      } finally {
        await ctx.request.delete(`${BASE}/api/owner`, { headers: { origin: BASE } });
        await ctx.close();
      }
    }
  }
} finally {
  await browser.close();
}
