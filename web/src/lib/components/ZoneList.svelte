<script lang="ts">
	// The time zone list inside the picker, loaded when the picker is first wanted (I, N2).
	// Only what shows is made: the current zone and the common ones until something is typed,
	// then at most 50 matches; a row that stays is kept, not made again (keyed by zone).
	import * as Command from '$lib/components/ui/command/index.js';
	import { zoneMatches } from '$lib/settings/view.ts';
	import { zoneParts } from '$lib/settings/model.ts';

	let { zones, current, onpick }: { zones: { id: string; label: string }[]; current: string; onpick: (id: string) => void } = $props();
	let search = $state('');
	const shown = $derived(zoneMatches(zones, current, search));
</script>

{#snippet zoneName(label: string)}{#each zoneParts(label) as p, i (i)}{#if i}<wbr />{/if}{p}{/each}{/snippet}

<Command.Root label="Time zones" shouldFilter={false} disableInitialScroll>
	<Command.Input placeholder="Type a city or zone" aria-label="Find a time zone" bind:value={search} />
	<Command.List>
		<Command.Empty>No zone by that name.</Command.Empty>
		{#each shown as z (z.id)}
			<Command.Item value={z.label} keywords={[z.id]} chosen={z.id === current} onSelect={() => onpick(z.id)}>{@render zoneName(z.label)}</Command.Item>
		{/each}
	</Command.List>
</Command.Root>
