// Draws the app icons from the wordmark: "Stet" in Literata with the stet dots under it,
// in ink on proofing stock. Run: node scripts/make-icons.ts (uses the local Chromium).

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { launch } from '../tests/browser.ts';

const here = dirname(fileURLToPath(import.meta.url));
const font = readFileSync(resolve(here, '../static/fonts/literata-latin.woff2')).toString('base64');
const out = resolve(here, '../static/icons');

const dots = `<svg viewBox="0 0 40 6" preserveAspectRatio="none"><circle cx="3.2" cy="3" r="1.55"/><circle cx="11.6" cy="3.3" r="1.4"/><circle cx="20.3" cy="2.8" r="1.6"/><circle cx="28.6" cy="3.2" r="1.45"/><circle cx="36.9" cy="2.9" r="1.5"/></svg>`;

function page(size: number, word: string, scale: number) {
  const fs = size * scale;
  return `<!doctype html><html><head><style>
  @font-face { font-family: L; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 400 500; }
  html, body { margin: 0; width: ${size}px; height: ${size}px; background: #f4f6f7; }
  body { display: grid; place-items: center; }
  .w { position: relative; font: 500 ${fs}px/1 L; letter-spacing: -0.01em; color: #16181b; transform: translateY(-${fs * 0.08}px); }
  .w svg { position: absolute; left: 0.03em; bottom: -0.3em; width: ${word.length > 1 ? '1.64em' : '0.62em'}; height: 0.246em; fill: #2a4dc8; }
  </style></head><body><div class="w">${word}${word.length > 1 ? dots : dots.replace(/<circle cx="(2[0-9]|3[0-9])[^>]*>/g, '')}</div></body></html>`;
}

const icons: [string, number, string, number][] = [
  ['icon-512.png', 512, 'Stet', 0.3],
  ['icon-192.png', 192, 'Stet', 0.3],
  ['icon-maskable-512.png', 512, 'Stet', 0.24],
  ['apple-touch-icon.png', 180, 'Stet', 0.28],
  ['favicon-32.png', 32, 'S', 0.72],
];

const browser = await launch();
try {
  for (const [name, size, word, scale] of icons) {
    const p = await browser.newPage({ viewport: { width: size, height: size } });
    await p.setContent(page(size, word, scale));
    await p.evaluate(() => document.fonts.ready);
    writeFileSync(resolve(out, name), await p.screenshot({ type: 'png' }));
    await p.close();
    console.log('wrote', name);
  }
} finally {
  await browser.close();
}
