<script lang="ts" module>
	// One choice in a list: 44px, the reader's text size; the one under the pointer or the
	// keys has a faint ink ground, the chosen one an ink tick.
	export const itemClass =
		'tw:relative tw:flex tw:items-center tw:min-h-11 tw:py-2 tw:pl-9 tw:pr-3 tw:text-reading tw:text-ink tw:cursor-pointer tw:select-none tw:outline-none tw:data-highlighted:bg-ink/8 tw:data-disabled:text-ink-3 tw:data-disabled:cursor-default';
</script>

<script lang="ts">
	import { Select as SelectPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, value, label, children: childrenProp, ...restProps }: WithoutChild<SelectPrimitive.ItemProps> = $props();
</script>

<SelectPrimitive.Item bind:ref {value} {label} data-slot="select-item" class={cn(itemClass, className)} {...restProps}>
	{#snippet children({ selected, highlighted })}
		{#if selected}<svg class="tw:absolute tw:left-3 tw:size-3.5 tw:text-ink" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7.4 5.6 10.4 11.5 3.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>{/if}
		<span class="tw:min-w-0">
			{#if childrenProp}{@render childrenProp({ selected, highlighted })}{:else}{label || value}{/if}
		</span>
	{/snippet}
</SelectPrimitive.Item>
