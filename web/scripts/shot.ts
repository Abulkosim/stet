// Quick look: node scripts/shot.ts <url> <out-prefix> [width=390] [light|dark] [tiles] [dpr]
// "tiles" writes the whole page as tiles of 1400 CSS px: <out-prefix>-1.png, -2.png, ...
import { launch } from '../tests/browser.ts';
const [url, out, w = '390', scheme = 'light', mode = '', dpr = ''] = process.argv.slice(2);
const browser = await launch();
try {
  const phone = +w < 700;
  const ctx = await browser.newContext({ viewport: { width: +w, height: phone ? 844 : 900 }, deviceScaleFactor: dpr ? +dpr : phone ? 2 : 1, colorScheme: scheme as 'light' | 'dark', reducedMotion: 'reduce' });
  const p = await ctx.newPage();
  p.on('console', (m) => m.type() === 'error' && console.log('console:', m.text()));
  p.on('pageerror', (e) => console.log('pageerror:', e.message));
  await p.goto(url, { waitUntil: 'networkidle' });
  await p.waitForTimeout(300);
  if (mode === 'tiles') {
    const h = await p.evaluate(() => document.documentElement.scrollHeight);
    const step = 1400;
    for (let y = 0, i = 1; y < h; y += step, i++) {
      await p.screenshot({ path: `${out}-${i}.png`, fullPage: true, clip: { x: 0, y, width: +w, height: Math.min(step, h - y) } });
    }
    console.log('height', h);
  } else await p.screenshot({ path: `${out}.png` });
} finally {
  await browser.close();
}
