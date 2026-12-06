<script lang="ts">
	// shadcn-svelte's Checkbox, drawn for Stet: an 18px square in a 1.5px rule of second
	// ink, and, when it is on, the reader's tick in pencil blue (a checked box is the
	// reader's mark, as the stet is the editor's). The button is the 44px target.
	import { Checkbox as CheckboxPrimitive } from 'bits-ui';
	import { cn, type WithoutChildrenOrChild } from '$lib/utils.js';

	let { ref = $bindable(null), checked = $bindable(false), class: className, ...restProps }: WithoutChildrenOrChild<CheckboxPrimitive.RootProps> = $props();
</script>

<!-- the button is the whole 44px target; it takes only the box's 18px of room (negative
     margins), and draws the box, its ring and its tick inside -->
<CheckboxPrimitive.Root
	bind:ref
	data-slot="checkbox"
	class={cn(
		'stet-check tw:group tw:relative tw:inline-grid tw:place-content-center tw:shrink-0 tw:size-11 tw:-m-[13px] tw:p-0 tw:border-0 tw:bg-transparent tw:text-ink tw:cursor-pointer tw:outline-none tw:disabled:cursor-default',
		className,
	)}
	bind:checked
	{...restProps}
>
	{#snippet children({ checked })}
		<span
			class="tw:block tw:size-[18px] tw:border-[1.5px] tw:border-solid tw:border-ink-2 tw:rounded-hairline tw:group-data-[state=checked]:border-ink tw:group-focus-visible:outline-2 tw:group-focus-visible:outline-solid tw:group-focus-visible:outline-ink tw:group-focus-visible:outline-offset-3 tw:group-disabled:border-ink-3 tw:group-aria-invalid:border-2 tw:group-aria-invalid:border-ink"
			aria-hidden="true"
		>
			<svg class="tw:block tw:size-[18px] tw:-m-[1.5px] tw:overflow-visible tw:text-pencil" viewBox="0 0 18 18" aria-hidden="true">
				{#if checked}<path d="M4.2 9.4 7.6 12.8 13.9 5.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />{/if}
			</svg>
		</span>
	{/snippet}
</CheckboxPrimitive.Root>
