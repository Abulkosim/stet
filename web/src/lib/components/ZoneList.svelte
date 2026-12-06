<script lang="ts">
	// The time zone list inside the picker, loaded when the picker is first wanted (I, N2).
	// Only what shows is made: the current zone and the common ones until something is typed,
	// then at most 50 matches; a row that stays is kept, not made again (keyed by zone).
	import { onMount } from 'svelte';
	import * as Command from '$lib/components/ui/command/index.js';
	import { zoneMatches } from '$lib/settings/view.ts';
	import { zoneParts } from '$lib/settings/model.ts';

	// `search`: what was typed into the page's field while this was on its way, kept (app-6,
	// A2); `focus`: the reader was still in that field, so focus comes here, the caret at the end.
	let { zones, current, onpick, search = $bindable(''), focus = false }: { zones: { id: string; label: string }[]; current: string; onpick: (id: string) => void; search?: string; focus?: boolean } = $props();
	let input = $state<HTMLInputElement | null>(null);
	onMount(() => {
		if (!focus || !input) return;
		input.focus({ preventScroll: true });
		input.setSelectionRange(input.value.length, input.value.length);
	});
	const shown = $derived(zoneMatches(zones, current, search));
</script>

{#snippet zoneName(label: string)}{#each zoneParts(label) as p, i (i)}{#if i}<wbr />{/if}{p}{/each}{/snippet}

<Command.Root label="Time zones" shouldFilter={false} disableInitialScroll>
	<Command.Input id="zone-find" bind:ref={input} placeholder="Type a city or zone" aria-label="Find a time zone" bind:value={search} />
	<Command.List>
		<Command.Empty>No zone by that name.</Command.Empty>
		{#each shown as z (z.id)}
			<Command.Item value={z.label} keywords={[z.id]} chosen={z.id === current} onSelect={() => onpick(z.id)}>{@render zoneName(z.label)}</Command.Item>
		{/each}
	</Command.List>
</Command.Root>
