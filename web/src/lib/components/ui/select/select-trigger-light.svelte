<script lang="ts">
	// The closed select as it is first drawn (N3): the same field, value and chevron as
	// select-trigger.svelte, on the one Button, with no Bits state behind it. The page puts
	// the real select in its place when it is idle, or as soon as this one takes focus.
	import { Button } from '../button/index.js';
	import { cn } from '$lib/utils.js';
	import { fieldTriggerClass } from '../input/index.js';
	import type { Snippet } from 'svelte';

	// With `onopen`, it is the trigger of a list drawn in the page under it (the time zone):
	// it says whether that list is open, and which one it is. A press (a click, Enter, Space,
	// an arrow key) is never lost while the real select is on its way: `onpress` says it, and
	// the page opens the real one when it comes (app-6, A2).
	let { id, class: className, children, onwake, onopen, onpress, oncancel, expanded = false, controls, ...rest }: { id: string; class?: string; children?: Snippet; onwake?: () => void; onopen?: () => void; onpress?: () => void; oncancel?: () => void; expanded?: boolean; controls?: string; 'aria-labelledby'?: string; 'aria-describedby'?: string; 'aria-label'?: string } = $props();
	const press = () => (onopen ?? onpress)?.();
</script>

<Button
	variant="bare"
	{id}
	data-slot="select-trigger"
	data-state={expanded ? 'open' : 'closed'}
	aria-haspopup={onopen ? undefined : 'listbox'}
	aria-expanded={expanded}
	aria-controls={controls}
	class={cn(fieldTriggerClass, className)}
	onfocus={onwake}
	onpointerdown={onwake}
	onclick={press}
	onkeydown={(e) => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			press();
		}
		// Escape takes back a press whose list is still on its way (app-7 11)
		if (e.key === 'Escape') oncancel?.();
	}}
	{...rest}
>
	<span class="tw:min-w-0 tw:truncate">{@render children?.()}</span>
	<svg class="tw:shrink-0 tw:size-3 tw:text-ink-2" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4.5 6 8.5 10 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
</Button>
