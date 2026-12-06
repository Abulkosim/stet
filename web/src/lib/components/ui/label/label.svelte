<script lang="ts">
	// A field's name, above it: Schibsted 500 at the label step, in ink. A plain <label>, as
	// shadcn's is once Bits' wrapper is taken away: it has no state, and Settings has many (N3).
	import type { HTMLLabelAttributes } from 'svelte/elements';
	import { cn, type WithElementRef } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, children, ...restProps }: WithElementRef<HTMLLabelAttributes, HTMLLabelElement> = $props();
</script>

<label bind:this={ref} data-slot="label" class={cn('tw:block tw:font-sans tw:text-label tw:font-medium tw:text-ink', className)} {...restProps}>{@render children?.()}</label>
