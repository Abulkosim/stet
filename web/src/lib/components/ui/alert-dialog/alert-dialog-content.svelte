<script lang="ts">
	// A question that must be answered before going on: the ground, a 1px ink rule, the 2px
	// corner, over the page dimmed. Its title in the serif, its text in second ink.
	import { AlertDialog as AlertDialogPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, ...restProps }: WithoutChild<AlertDialogPrimitive.ContentProps> = $props();
</script>

<AlertDialogPrimitive.Portal>
	<AlertDialogPrimitive.Overlay class="tw:fixed tw:inset-0 tw:z-50 tw:bg-[rgb(0_0_0/0.45)]" />
	<AlertDialogPrimitive.Content
		bind:ref
		data-slot="alert-dialog-content"
		class={cn(
			'tw:fixed tw:left-1/2 tw:top-1/2 tw:z-50 tw:-translate-x-1/2 tw:-translate-y-1/2 tw:w-[min(28rem,calc(100vw-32px))] tw:max-h-[calc(100dvh-32px)] tw:overflow-y-auto tw:p-6 tw:border tw:border-solid tw:border-ink tw:rounded-hairline tw:bg-ground tw:text-ink tw:outline-none',
			className,
		)}
		{...restProps}
	/>
</AlertDialogPrimitive.Portal>
