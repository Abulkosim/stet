// A3: cn() skips the merge when at most one of its strings carries the controls' own
// classes, so a page does not pay to set up tailwind-merge while it comes to life. That
// is only the same answer if no single class string fights itself: checked here for
// every string in the controls, and for cn() against the merge on the strings it is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ui = join(import.meta.dirname, '../../src/lib/components/ui');
const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));

test('A3: no class string in the controls fights itself, so cn() may join a lone one without the merge', async () => {
  const { mergeClasses } = await import('../../src/lib/classes.ts');
  const strings = files(ui).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/(['"`])((?:(?!\1)[^\n])*?tw:(?:(?!\1)[^\n])*)\1/g)].map((m) => m[2]).filter((s) => !s.includes('${')));
  assert.ok(strings.length > 20, `${strings.length} strings found`);
  for (const s of strings) {
    const norm = s.trim().split(/\s+/).join(' ');
    assert.equal(mergeClasses(norm), norm, `this string fights itself: ${s}`);
  }
});

test('A3: cn() gives what the merge gives', async () => {
  const { cn, mergeClasses } = await import('../../src/lib/classes.ts');
  const cases: unknown[][] = [
    ['tw:border tw:p-2', 'said-undo'],
    ['tw:border tw:p-2', 'tw:border-0'],
    ['tw:p-2', false, undefined, 'x'],
    [['tw:p-2', 'tw:p-4']],
    [{ 'tw:p-2': true }, 'tw:p-4'],
    ['tw:text-ink', 'tw:text-label'],
  ];
  for (const c of cases) assert.equal(cn(...(c as [])), mergeClasses((await import('clsx')).clsx(c as [])), JSON.stringify(c));
});

test('A3: the closed select\'s classes, written out, are what the merge makes of the field\'s and its own', async () => {
  const { mergeClasses } = await import('../../src/lib/classes.ts');
  const src = readFileSync(join(ui, 'input/input.svelte'), 'utf8');
  const field = src.match(/export const fieldClass =\s*'([^']*)'/)![1];
  const trigger = src.match(/export const fieldTriggerClass =\s*'([^']*)'/)![1];
  assert.equal(trigger, mergeClasses(`${field} tw:flex tw:items-center tw:justify-between tw:gap-3 tw:pr-2.5 tw:text-left tw:cursor-pointer`));
});
