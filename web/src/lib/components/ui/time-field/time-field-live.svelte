<script lang="ts">
	// A time of day, 24-hour, as Stet prints times (07:00): Bits UI's TimeField, its hour
	// and minute each a part the keys or typing change, in the quiet field. The part that
	// has focus is set in reverse (ground on ink), the field ringed as every field is.
	// A change is made once, when the field is left or Enter is pressed, never on each key:
	// typing 0930 passes through 09:03, which nobody chose (review 4, F6). A field left with a
	// part cleared sends nothing: the saved time comes back, and `onincomplete` says so (N4).
	//
	// This is the real field; time-field.svelte draws it as plain parts first and loads this
	// when the page is idle or the field is reached (N3).
	import { TimeField } from 'bits-ui';
	import { Time } from '@internationalized/date';
	import { cn } from '$lib/utils.js';
	import { fieldClass } from '../input/index.js';
	import { settle, type Entry } from './entry.ts';

	let {
		value,
		onchange,
		label,
		id,
		describedby,
		invalid = false,
		disabled = false,
		class: className,
		onincomplete,
	}: { value: string; onchange: (hhmm: string) => void; onincomplete?: () => void; label: string; id: string; describedby?: string; invalid?: boolean; disabled?: boolean; class?: string } = $props();

	const toTime = (hhmm: string) => {
		const [h, m] = hhmm.split(':').map(Number);
		return new Time(Number.isFinite(h) ? h : 7, Number.isFinite(m) ? m : 0);
	};
	const pad = (n: number) => String(n).padStart(2, '0');
	let time = $derived(toTime(value));
	let entry: Entry = { kind: 'none' };
	// bumped to set the field back to the saved time, segments and all
	let reset = $state(0);
	const inputClass = $derived(cn(fieldClass, 'time-input tw:inline-flex tw:items-center tw:w-auto tw:gap-0 tw:tabular-nums tw:focus-within:outline-2 tw:focus-within:outline-solid tw:focus-within:outline-ink tw:focus-within:outline-offset-[-1px]', className));
	const segClass = 'tw:inline-flex tw:items-center tw:justify-center tw:min-h-8 tw:px-px tw:rounded-hairline tw:outline-none tw:focus:bg-ink tw:focus:text-ground tw:aria-disabled:text-ink-3';
	function commit() {
		const r = settle(entry, value);
		entry = { kind: 'none' };
		if (r.send) onchange(r.send);
		if (r.restore) {
			time = toTime(value);
			reset++;
			onincomplete?.();
		}
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="tw:contents"
	onfocusout={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) commit(); }}
	onkeydown={(e) => { if (e.key === 'Enter') commit(); }}
>

{#key reset}
<TimeField.Root
	bind:value={() => time, (t) => { if (!t) entry = { kind: 'incomplete' }; else if (t.hour !== time.hour || t.minute !== time.minute || entry.kind === 'incomplete') { time = t as Time; entry = { kind: 'time', hhmm: `${pad(t.hour)}:${pad(t.minute)}` }; } }}
	hourCycle={24}
	granularity="minute"
	locale="en-GB"
	{disabled}
>
	<TimeField.Label class="vh">{label}</TimeField.Label>
	<TimeField.Input
		{id}
		aria-describedby={describedby}
		aria-invalid={invalid || undefined}
		class={inputClass}
	>
		{#snippet children({ segments })}
			{#each segments as { part, value: v }, i (part + i)}
				{#if part === 'literal'}
					<TimeField.Segment {part} class="tw:text-ink-2 tw:-mx-px">{v}</TimeField.Segment>
				{:else}
					<TimeField.Segment {part} class={segClass}>{v}</TimeField.Segment>
				{/if}
			{/each}
		{/snippet}
	</TimeField.Input>
</TimeField.Root>
{/key}
</div>
