<script lang="ts">
	// The delta sentence as an edited line: struck words are <del>, inserted words <ins>,
	// each with a label for screen readers. The pencil marks are drawn by the block that
	// holds this line (see $lib/marks).
	import type { Delta } from '$shared/edition.ts';
	import { deltaParts } from '$lib/edition/delta.ts';
	import Runs from './Runs.svelte';
	let { delta }: { delta: Delta } = $props();
	const parts = $derived(deltaParts(delta));
</script>

{#each parts as p}{#if p.tag === 'del'}<del data-mark="strike"><span class="vh">{p.label}</span><Runs runs={p.runs} /></del>{:else if p.tag === 'ins'}<ins data-mark="caret"><span class="vh">{p.label}</span><Runs runs={p.runs} /></ins>{:else}<Runs runs={p.runs} />{/if}{/each}
