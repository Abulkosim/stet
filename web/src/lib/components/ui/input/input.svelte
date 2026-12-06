<script lang="ts" module>
	// The quiet field every control here shares: no fill, a 1px rule in third ink (6.3:1,
	// so the field is found), the 2px corner, 44px tall, set in the reader's text size (no
	// zoom on focus on a phone). Focus is the page's ring; an error thickens the rule to 2px ink.
	export const fieldClass =
		'tw:block tw:w-full tw:min-w-0 tw:min-h-11 tw:m-0 tw:px-3 tw:border tw:border-solid tw:border-ink-3 tw:rounded-hairline tw:bg-transparent tw:text-ink tw:font-sans tw:text-reading tw:placeholder:text-ink-3 tw:focus-visible:outline-2 tw:focus-visible:outline-solid tw:focus-visible:outline-ink tw:focus-visible:outline-offset-2 tw:aria-invalid:border-2 tw:aria-invalid:border-ink tw:disabled:text-ink-3 tw:disabled:border-rule tw:disabled:cursor-default';
</script>

<script lang="ts">
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLInputAttributes } from 'svelte/elements';

	type Props = WithElementRef<Omit<HTMLInputAttributes, 'type'> & { type?: 'text' | 'url' | 'password' | 'search' }>;
	let { ref = $bindable(null), value = $bindable(), type = 'text', class: className, ...restProps }: Props = $props();
</script>

<input bind:this={ref} data-slot="input" class={cn(fieldClass, className)} {type} bind:value {...restProps} />
