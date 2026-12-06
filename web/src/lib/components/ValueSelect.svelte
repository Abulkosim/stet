<script lang="ts">
	// A value chosen from a short list (the number of stories, the kind of source): shadcn's
	// Select. Settings loads it when the page is idle or the field is reached, and draws the
	// closed field without it until then (N3).
	import * as Select from '$lib/components/ui/select/index.js';

	let { id, value, items, shown, labelledby, describedby, class: className, onchange }: { id: string; value: string; items: { value: string; label: string }[]; shown: string; labelledby?: string; describedby?: string; class?: string; onchange: (v: string) => void } = $props();
</script>

<Select.Root type="single" {value} onValueChange={(v) => v && onchange(v)}>
	<Select.Trigger {id} aria-labelledby={labelledby} aria-describedby={describedby} class={className}>{shown}</Select.Trigger>
	<Select.Content>
		{#each items as it (it.value)}<Select.Item value={it.value} label={it.label} />{/each}
	</Select.Content>
</Select.Root>
