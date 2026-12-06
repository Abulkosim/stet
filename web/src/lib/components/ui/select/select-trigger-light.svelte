<script lang="ts">
	// The closed select as it is first drawn (N3): the same field, value and chevron as
	// select-trigger.svelte, on the one Button, with no Bits state behind it. The page puts
	// the real select in its place when it is idle, or as soon as this one takes focus.
	import { Button } from '../button/index.js';
	import { cn } from '$lib/utils.js';
	import { fieldClass } from '../input/index.js';
	import type { Snippet } from 'svelte';

	// With `onopen`, it is the trigger of a list drawn in the page under it (the time zone):
	// it says whether that list is open, and which one it is.
	let { id, class: className, children, onwake, onopen, expanded = false, controls, ...rest }: { id: string; class?: string; children?: Snippet; onwake?: () => void; onopen?: () => void; expanded?: boolean; controls?: string; 'aria-labelledby'?: string; 'aria-describedby'?: string; 'aria-label'?: string } = $props();
</script>

<Button
	variant="bare"
	{id}
	data-slot="select-trigger"
	data-state={expanded ? 'open' : 'closed'}
	aria-haspopup={onopen ? undefined : 'listbox'}
	aria-expanded={expanded}
	aria-controls={controls}
	class={cn(fieldClass, 'tw:flex tw:items-center tw:justify-between tw:gap-3 tw:pr-2.5 tw:text-left tw:cursor-pointer', className)}
	onfocus={onwake}
	onpointerdown={onwake}
	onclick={onopen}
	{...rest}
>
	<span class="tw:min-w-0 tw:truncate">{@render children?.()}</span>
	<svg class="tw:shrink-0 tw:size-3 tw:text-ink-2" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4.5 6 8.5 10 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
</Button>
