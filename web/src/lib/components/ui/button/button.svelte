<script lang="ts" module>
	// shadcn-svelte's Button, drawn for Stet, and the app's one button (G). Three kinds:
	// - default: the one bordered button (DESIGN.md, Retry): 1px ink border, the 2px
	//   corner, 44px tall, Schibsted 500 at the button step, a 6% ink fill on hover;
	// - quiet: words, underlined like Save, in second ink, with a 44px target;
	// - bare: nothing of its own; the class given draws it. Save, Show more and Close
	//   details on the reading pages are bare, so they look exactly as they did.
	// Plain CSS (button.css), no Tailwind: Today and Saved use it and never load Tailwind.
	import './button.css';
	import type { WithElementRef } from '$lib/utils.js';
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

	export type ButtonVariant = 'default' | 'quiet' | 'bare';
	/** The classes a variant draws with, for a control drawn as a button (the dialog's). */
	export function buttonVariants({ variant = 'default' }: { variant?: ButtonVariant } = {}): string {
		return variant === 'bare' ? '' : `ui-button ui-button--${variant}`;
	}
	export type ButtonProps = WithElementRef<HTMLButtonAttributes> & WithElementRef<HTMLAnchorAttributes> & { variant?: ButtonVariant };
</script>

<script lang="ts">
	let { class: className, variant = 'default', ref = $bindable(null), href = undefined, type = 'button', disabled, children, ...restProps }: ButtonProps = $props();
</script>

{#if href}
	<a bind:this={ref} data-slot="button" class={[buttonVariants({ variant }), className]} href={disabled ? undefined : href} aria-disabled={disabled} role={disabled ? 'link' : undefined} tabindex={disabled ? -1 : undefined} {...restProps}>
		{@render children?.()}
	</a>
{:else}
	<button bind:this={ref} data-slot="button" class={[buttonVariants({ variant }), className]} {type} {disabled} {...restProps}>
		{@render children?.()}
	</button>
{/if}
