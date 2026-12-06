<script lang="ts">
	import { Popover as PopoverPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';
	import { floatClass } from '../select/index.js';

	let { ref = $bindable(null), class: className, sideOffset = 4, align = 'start', collisionPadding = 8, onOpenAutoFocus, ...restProps }: PopoverPrimitive.ContentProps = $props();

	// The content is drawn at the top of the page for a moment before it is placed beside
	// its trigger; focusing it then would scroll the whole page to the top. Focus its first
	// field once it is placed, and without scrolling. (A list inside must not scroll to its
	// chosen row on mount either: give Command `disableInitialScroll`.)
	function focusPlaced(e: Event) {
		onOpenAutoFocus?.(e);
		if (e.defaultPrevented) return;
		e.preventDefault();
		requestAnimationFrame(() => {
			const first = ref?.querySelector<HTMLElement>('input, button, [tabindex]:not([tabindex="-1"])') ?? ref;
			first?.focus({ preventScroll: true });
			// and only now bring a list's chosen row into its view
			ref?.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' });
		});
	}
</script>

<PopoverPrimitive.Portal>
	<PopoverPrimitive.Content bind:ref data-slot="popover-content" {sideOffset} {align} {collisionPadding} onOpenAutoFocus={focusPlaced} class={cn(floatClass, 'tw:flex tw:flex-col tw:overflow-hidden tw:w-(--bits-popover-anchor-width) tw:max-w-[calc(100vw-16px)] tw:max-h-(--bits-popover-content-available-height)', className)} {...restProps} />
</PopoverPrimitive.Portal>
