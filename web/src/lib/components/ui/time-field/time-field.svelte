<script lang="ts">
	// A time of day, 24-hour, as Stet prints times (07:00): Bits UI's TimeField, its hour
	// and minute each a part the keys or typing change, in the quiet field. The part that
	// has focus is set in reverse (ground on ink), the field ringed as every field is.
	// A change is made once, when the field is left or Enter is pressed, never on each key:
	// typing 0930 passes through 09:03, which nobody chose (review 4, F6).
	import { TimeField } from 'bits-ui';
	import { Time } from '@internationalized/date';
	import { cn } from '$lib/utils.js';
	import { fieldClass } from '../input/index.js';

	let {
		value,
		onchange,
		label,
		id,
		describedby,
		invalid = false,
		disabled = false,
		class: className,
	}: { value: string; onchange: (hhmm: string) => void; label: string; id: string; describedby?: string; invalid?: boolean; disabled?: boolean; class?: string } = $props();

	const toTime = (hhmm: string) => {
		const [h, m] = hhmm.split(':').map(Number);
		return new Time(Number.isFinite(h) ? h : 7, Number.isFinite(m) ? m : 0);
	};
	const pad = (n: number) => String(n).padStart(2, '0');
	let time = $derived(toTime(value));
	let pending: string | null = null;
	function commit() {
		if (pending !== null && pending !== value) onchange(pending);
		pending = null;
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="tw:contents"
	onfocusout={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) commit(); }}
	onkeydown={(e) => { if (e.key === 'Enter') commit(); }}
>

<TimeField.Root
	bind:value={() => time, (t) => { if (t && (t.hour !== time.hour || t.minute !== time.minute)) { time = t as Time; pending = `${pad(t.hour)}:${pad(t.minute)}`; } }}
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
		class={cn(fieldClass, 'tw:inline-flex tw:items-center tw:w-auto tw:gap-px tw:tabular-nums tw:focus-within:outline-2 tw:focus-within:outline-solid tw:focus-within:outline-ink tw:focus-within:outline-offset-2', className)}
	>
		{#snippet children({ segments })}
			{#each segments as { part, value: v }, i (part + i)}
				{#if part === 'literal'}
					<TimeField.Segment {part} class="tw:text-ink-2">{v}</TimeField.Segment>
				{:else}
					<TimeField.Segment {part} class="tw:inline-flex tw:items-center tw:justify-center tw:min-w-[2ch] tw:min-h-8 tw:px-0.5 tw:rounded-hairline tw:outline-none tw:focus:bg-ink tw:focus:text-ground tw:aria-disabled:text-ink-3">{v}</TimeField.Segment>
				{/if}
			{/each}
		{/snippet}
	</TimeField.Input>
</TimeField.Root>
</div>
