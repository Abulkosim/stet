<script lang="ts" module>
	// One choice in a list: 44px, the reader's text size, in second ink. The one under the
	// pointer or the keys is in ink and underlined, as a link under the pointer is, and the
	// chosen one has a short ink rule at its left and is set in medium: marks made of text
	// and borders, which forced colours keep (N6), not a grey fill and a stock tick.
	export const itemClass =
		'tw:relative tw:flex tw:items-center tw:min-h-11 tw:py-2 tw:pl-5 tw:pr-3 tw:text-reading tw:text-ink-2 tw:cursor-pointer tw:select-none tw:outline-none tw:data-highlighted:text-ink tw:data-highlighted:underline tw:data-highlighted:decoration-1 tw:data-highlighted:underline-offset-[0.25em] tw:data-disabled:text-ink-3 tw:data-disabled:cursor-default';
	/** The chosen one's mark: a short ink rule at the left (a border, so forced colours keep it). */
	export const chosenMark = 'tw:absolute tw:left-2 tw:top-3 tw:bottom-3 tw:border-l-2 tw:border-solid tw:border-ink';
</script>

<script lang="ts">
	import { Select as SelectPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, value, label, children: childrenProp, ...restProps }: WithoutChild<SelectPrimitive.ItemProps> = $props();
</script>

<SelectPrimitive.Item bind:ref {value} {label} data-slot="select-item" class={cn(itemClass, className)} {...restProps}>
	{#snippet children({ selected, highlighted })}
		{#if selected}<span class={chosenMark} aria-hidden="true"></span>{/if}
		<span class={selected ? 'tw:min-w-0 tw:text-ink tw:font-medium' : 'tw:min-w-0'}>
			{#if childrenProp}{@render childrenProp({ selected, highlighted })}{:else}{label || value}{/if}
		</span>
	{/snippet}
</SelectPrimitive.Item>
