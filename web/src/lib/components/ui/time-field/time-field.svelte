<script lang="ts">
	// A time of day, 24-hour, as Stet prints times (07:00), in the quiet field.
	//
	// The real field (time-field-live.svelte, Bits UI's TimeField) is costly to load and set
	// up (N3: most of Settings' start-up), so the page first draws the same field as plain
	// parts, and loads the real one when the page is idle, or the moment the field is touched
	// or focused; focus then goes to the part that was reached.
	import { onMount, tick, type Component } from 'svelte';
	import { cn } from '$lib/utils.js';
	import { fieldClass } from '../input/index.js';

	type Props = { value: string; onchange: (hhmm: string) => void; onincomplete?: () => void; label: string; id: string; describedby?: string; invalid?: boolean; disabled?: boolean; class?: string };
	let props: Props = $props();

	const parts = $derived.by(() => {
		const [h, m] = props.value.split(':').map(Number);
		return { h: Number.isFinite(h) ? h : 7, m: Number.isFinite(m) ? m : 0 };
	});
	const pad = (n: number) => String(n).padStart(2, '0');
	const inputClass = $derived(cn(fieldClass, 'time-input tw:inline-flex tw:items-center tw:w-auto tw:gap-0 tw:tabular-nums tw:focus-within:outline-2 tw:focus-within:outline-solid tw:focus-within:outline-ink tw:focus-within:outline-offset-[-1px]', props.class));
	const segClass = 'tw:inline-flex tw:items-center tw:justify-center tw:min-h-8 tw:px-px tw:rounded-hairline tw:outline-none tw:focus:bg-ink tw:focus:text-ground tw:aria-disabled:text-ink-3';
	let Live = $state<Component<Props> | null>(null);
	let loading: Promise<void> | null = null;
	async function wake(part?: string | null) {
		loading ??= import('./time-field-live.svelte').then((m) => void (Live = m.default as Component<Props>));
		await loading;
		if (!part) return;
		await tick();
		document.querySelector<HTMLElement>(`#${CSS.escape(props.id)} [data-segment="${part}"]`)?.focus();
	}
	onMount(() => {
		const idle = (window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
		let gone = false;
		if (idle) idle(() => !gone && void wake(), { timeout: 4000 });
		else setTimeout(() => !gone && void wake(), 2000);
		return () => (gone = true);
	});
</script>

{#if Live}
	<Live {...props} />
{:else}
	<!-- the field as plain parts until it is used: the same look, the same names -->
	<div class="vh">{props.label}</div>
	<div
		id={props.id}
		role="group"
		aria-describedby={props.describedby}
		{...{ 'aria-invalid': props.invalid || undefined }}
		aria-disabled={props.disabled}
		class={inputClass}
		data-light=""
		onpointerdown={(e) => { e.preventDefault(); void wake((e.target as HTMLElement).closest('[data-segment]')?.getAttribute('data-segment') ?? 'hour'); }}
		onfocusin={(e) => void wake((e.target as HTMLElement).getAttribute('data-segment'))}
	>
		<span class={segClass} role="spinbutton" tabindex={props.disabled ? -1 : 0} aria-label="hour, " aria-valuemin={0} aria-valuemax={23} aria-valuenow={parts.h} aria-disabled={props.disabled} data-segment="hour">{pad(parts.h)}</span><span class="tw:text-ink-2 tw:-mx-px" aria-hidden="true" data-segment="literal">:</span><span class={segClass} role="spinbutton" tabindex={props.disabled ? -1 : 0} aria-label="minute, " aria-valuemin={0} aria-valuemax={59} aria-valuenow={parts.m} aria-disabled={props.disabled} data-segment="minute">{pad(parts.m)}</span>
	</div>
{/if}
