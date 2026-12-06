<script lang="ts">
	// A value chosen from a short list (the number of stories, the kind of source): shadcn's
	// Select. Settings loads it when the page is idle or the field is reached, and draws the
	// closed field without it until then (N3). `open`: the reader pressed the field while
	// this was on its way, so it mounts open: one press opens it (app-6, A2).
	import { untrack } from 'svelte';
	import * as Select from '$lib/components/ui/select/index.js';

	let { id, value, items, shown, labelledby, describedby, class: className, onchange, open = false }: { id: string; value: string; items: { value: string; label: string }[]; shown: string; labelledby?: string; describedby?: string; class?: string; onchange: (v: string) => void; open?: boolean } = $props();
	let isOpen = $state(untrack(() => open));
</script>

<Select.Root type="single" {value} bind:open={isOpen} onValueChange={(v) => v && onchange(v)}>
	<Select.Trigger {id} aria-labelledby={labelledby} aria-describedby={describedby} class={className}>{shown}</Select.Trigger>
	<Select.Content>
		{#each items as it (it.value)}<Select.Item value={it.value} label={it.label} />{/each}
	</Select.Content>
</Select.Root>
