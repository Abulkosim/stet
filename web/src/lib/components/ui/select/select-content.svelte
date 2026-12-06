<script lang="ts" module>
	// What opens over the page (a select's list, a popover): the ground, a 1px rule of third
	// ink, the 2px corner, and only the shadow it needs to stand off the page under it.
	export const floatClass =
		'tw:z-50 tw:border tw:border-solid tw:border-ink-3 tw:rounded-hairline tw:bg-ground tw:text-ink tw:font-sans tw:shadow-[0_6px_18px_-6px_rgb(0_0_0/0.28)] tw:outline-none';
</script>

<script lang="ts">
	import { Select as SelectPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, sideOffset = 4, align = 'start', children, ...restProps }: WithoutChild<SelectPrimitive.ContentProps> = $props();
</script>

<SelectPrimitive.Portal>
	<SelectPrimitive.Content
		bind:ref
		{sideOffset}
		{align}
		data-slot="select-content"
		class={cn(floatClass, 'tw:min-w-(--bits-select-anchor-width) tw:max-w-[calc(100vw-16px)] tw:max-h-(--bits-select-content-available-height) tw:overflow-y-auto tw:py-1', className)}
		{...restProps}
	>
		<SelectPrimitive.Viewport>
			{@render children?.()}
		</SelectPrimitive.Viewport>
	</SelectPrimitive.Content>
</SelectPrimitive.Portal>
