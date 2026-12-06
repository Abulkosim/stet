// For the controls in src/lib/components/ui (shadcn-svelte): class names joined and
// merged, and the prop types the components share. Importing this brings the controls'
// stylesheet with it, so a page that has none of the controls never loads it.
import '$lib/styles/ui.css';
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

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChild<T> = T extends { child?: any } ? Omit<T, 'child'> : T;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChildren<T> = T extends { children?: any } ? Omit<T, 'children'> : T;
export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>;
export type WithElementRef<T, U extends HTMLElement = HTMLElement> = T & { ref?: U | null };
