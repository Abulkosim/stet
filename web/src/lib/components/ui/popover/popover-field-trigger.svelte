<script lang="ts">
	// A popover opened from a field (the time zone): drawn as the closed select is, the
	// quiet field with its value and a drawn chevron.
	import { Popover as PopoverPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '$lib/utils.js';
	import { fieldClass } from '../input/index.js';

	let { ref = $bindable(null), class: className, children, ...restProps }: WithoutChild<PopoverPrimitive.TriggerProps> = $props();
</script>

<PopoverPrimitive.Trigger
	bind:ref
	data-slot="select-trigger"
	class={cn(fieldClass, 'tw:flex tw:items-center tw:justify-between tw:gap-3 tw:pr-2.5 tw:text-left tw:cursor-pointer', className)}
	{...restProps}
>
	<span class="tw:min-w-0 tw:truncate">{@render children?.()}</span>
	<svg class="tw:shrink-0 tw:size-3 tw:text-ink-2" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4.5 6 8.5 10 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
</PopoverPrimitive.Trigger>
