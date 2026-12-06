<script lang="ts" module>
	// shadcn-svelte's Button, drawn for Stet. Two kinds:
	// - default: the one bordered button (DESIGN.md, Retry): 1px ink border, the 2px
	//   corner, 44px tall, Schibsted 500 at the button step, a 6% ink fill on hover;
	// - quiet: words, underlined like Save, in second ink, with a 44px target.
	// Both take the page's focus ring: 2px ink, 3px off.
	import { type VariantProps, tv } from 'tailwind-variants';
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

	export const buttonVariants = tv({
		base: 'tw:inline-flex tw:items-center tw:justify-center tw:gap-2 tw:min-h-11 tw:min-w-11 tw:m-0 tw:cursor-pointer tw:font-sans tw:select-none tw:no-underline tw:focus-visible:outline-2 tw:focus-visible:outline-solid tw:focus-visible:outline-ink tw:focus-visible:outline-offset-3 tw:disabled:cursor-default tw:aria-disabled:cursor-default',
		variants: {
			variant: {
				default:
					'tw:px-4 tw:border tw:border-solid tw:border-ink tw:rounded-hairline tw:bg-transparent tw:text-ink tw:text-button tw:font-medium tw:hover:bg-ink/6 tw:disabled:border-rule tw:disabled:text-ink-3 tw:disabled:hover:bg-transparent',
				quiet:
					'tw:px-0.5 tw:border-0 tw:bg-transparent tw:text-ink-2 tw:text-label-large tw:font-normal tw:underline tw:decoration-1 tw:decoration-underline tw:underline-offset-[0.25em] tw:hover:text-ink tw:hover:decoration-current tw:disabled:text-ink-3 tw:disabled:no-underline',
			},
		},
		defaultVariants: { variant: 'default' },
	});

	export type ButtonVariant = VariantProps<typeof buttonVariants>['variant'];
	export type ButtonProps = WithElementRef<HTMLButtonAttributes> & WithElementRef<HTMLAnchorAttributes> & { variant?: ButtonVariant };
</script>

<script lang="ts">
	let { class: className, variant = 'default', ref = $bindable(null), href = undefined, type = 'button', disabled, children, ...restProps }: ButtonProps = $props();
</script>

{#if href}
	<a bind:this={ref} data-slot="button" class={cn(buttonVariants({ variant }), className)} href={disabled ? undefined : href} aria-disabled={disabled} role={disabled ? 'link' : undefined} tabindex={disabled ? -1 : undefined} {...restProps}>
		{@render children?.()}
	</a>
{:else}
	<button bind:this={ref} data-slot="button" class={cn(buttonVariants({ variant }), className)} {type} {disabled} {...restProps}>
		{@render children?.()}
	</button>
{/if}
