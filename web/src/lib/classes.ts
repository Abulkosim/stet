// cn() for the controls in src/lib/components/ui: class names joined, and merged by
// tailwind-merge when they could fight. Kept apart from utils.ts so it can be tested
// without the stylesheet utils.ts brings.
import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// the theme's own names, so a size and a colour that share the `text-` prefix are not
// taken for each other (tw:text-label is a size, tw:text-ink a colour)
const merge = extendTailwindMerge({
  prefix: 'tw',
  extend: {
    theme: {
      text: ['label', 'label-large', 'button', 'reading', 'body'],
      color: ['ground', 'ink', 'ink-2', 'ink-3', 'rule', 'underline', 'pencil', 'select', 'transparent'],
      radius: ['hairline'],
    },
  },
});

export const mergeClasses = (s: string): string => merge(s);

/**
 * Class names joined, and merged when two of them carry the controls' own classes. A lone
 * string of them is joined as it is (A3): the merge is set up on first use, a cost a page
 * coming to life should not pay for a merge that changes nothing (tests/unit/class-merge).
 */
export function cn(...inputs: ClassValue[]): string {
  let tw = 0;
  const parts: string[] = [];
  for (const x of inputs) {
    if (!x) continue;
    if (typeof x !== 'string') return merge(clsx(inputs));
    if (x.includes('tw:')) tw++;
    parts.push(x);
  }
  const joined = parts.join(' ');
  return tw > 1 ? merge(joined) : joined;
}
