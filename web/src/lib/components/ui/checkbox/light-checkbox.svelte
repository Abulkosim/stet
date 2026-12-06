<script lang="ts">
	// The same checkbox, drawn the same, as the app's one button with role="checkbox": no
	// Bits state machine per row, for long lists (the sources, N3). Space and Enter press it
	// as any button; a <label for> names and presses it, as it does a button.
	import { Button } from '../button/index.js';

	let {
		id,
		checked = false,
		onCheckedChange,
		class: className = '',
		disabled = false,
		'aria-invalid': invalid,
		'aria-describedby': describedby,
	}: { id?: string; checked?: boolean; onCheckedChange?: (v: boolean) => void; class?: string; disabled?: boolean; 'aria-invalid'?: boolean; 'aria-describedby'?: string } = $props();
</script>

<Button
	variant="bare"
	role="checkbox"
	aria-checked={checked}
	data-slot="checkbox"
	data-state={checked ? 'checked' : 'unchecked'}
	class={['stet-check tw:group tw:relative tw:inline-grid tw:place-content-center tw:shrink-0 tw:size-11 tw:-m-[13px] tw:p-0 tw:border-0 tw:bg-transparent tw:text-ink tw:cursor-pointer tw:outline-none tw:disabled:cursor-default', className]}
	{id}
	{disabled}
	aria-invalid={invalid}
	aria-describedby={describedby}
	onclick={() => onCheckedChange?.(!checked)}
>
	<span
		class="tw:block tw:size-[18px] tw:border-[1.5px] tw:border-solid tw:border-ink-2 tw:rounded-hairline tw:group-data-[state=checked]:border-ink tw:group-focus-visible:outline-2 tw:group-focus-visible:outline-solid tw:group-focus-visible:outline-ink tw:group-focus-visible:outline-offset-3 tw:group-disabled:border-ink-3 tw:group-aria-invalid:border-2 tw:group-aria-invalid:border-ink"
		aria-hidden="true"
	>
		<svg class="tw:block tw:size-[18px] tw:-m-[1.5px] tw:overflow-visible tw:text-pencil" viewBox="0 0 18 18" aria-hidden="true">
			{#if checked}<path d="M4.2 9.4 7.6 12.8 13.9 5.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />{/if}
		</svg>
	</span>
</Button>
