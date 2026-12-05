// Launches the Chromium already on this machine (~/.cache/ms-playwright). Never downloads one.

import { chromium, type Browser } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function chromiumPath(): string {
  if (process.env.STET_CHROMIUM) return process.env.STET_CHROMIUM;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache/ms-playwright');
  const dirs = existsSync(root) ? readdirSync(root).sort().reverse() : [];
  // Full Chromium first: the headless shell hints text differently, which shows as uneven
  // letter spacing in screenshots. The shell is the fallback.
  for (const d of dirs) {
    const full = join(root, d, 'chrome-linux64/chrome');
    if (d.startsWith('chromium-') && existsSync(full)) return full;
  }
  for (const d of dirs) {
    const shell = join(root, d, 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (d.startsWith('chromium_headless_shell-') && existsSync(shell)) return shell;
  }
  throw new Error(`No Chromium under ${root}. Set STET_CHROMIUM to a Chromium binary.`);
}

export function launch(): Promise<Browser> {
  return chromium.launch({ executablePath: chromiumPath(), args: ['--no-sandbox', '--disable-dev-shm-usage'] });
}
