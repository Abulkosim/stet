// For the controls in src/lib/components/ui (shadcn-svelte): class names joined and
// merged, and the prop types the components share. Importing this brings the controls'
// stylesheet with it, so a page that has none of the controls never loads it.
import '$lib/styles/ui.css';
export { cn } from './classes.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChild<T> = T extends { child?: any } ? Omit<T, 'child'> : T;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChildren<T> = T extends { children?: any } ? Omit<T, 'children'> : T;
export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>;
export type WithElementRef<T, U extends HTMLElement = HTMLElement> = T & { ref?: U | null };
