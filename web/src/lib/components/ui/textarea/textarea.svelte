<script lang="ts">
	// A field that grows with what is in it, so no word is ever hidden behind a scroll: by
	// field-sizing where the browser has it, and by its scroll height where it does not.
	import { cn, type WithElementRef } from '$lib/utils.js';
	import { fieldClass } from '../input/index.js';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	let { ref = $bindable(null), value = $bindable(), class: className, oninput, ...restProps }: WithElementRef<HTMLTextareaAttributes> = $props();

	const sizes = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');
	function grow() {
		if (!ref || sizes) return;
		ref.style.height = 'auto';
		ref.style.height = `${ref.scrollHeight + 2}px`;
	}
	$effect(() => {
		void value;
		grow();
	});
</script>

<textarea
	bind:this={ref}
	data-slot="textarea"
	class={cn(fieldClass, 'tw:py-2.5 tw:resize-none tw:overflow-hidden tw:field-sizing-content', className)}
	bind:value
	oninput={(e) => {
		grow();
		oninput?.(e);
	}}
	{...restProps}
></textarea>
