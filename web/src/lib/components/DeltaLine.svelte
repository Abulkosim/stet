<script lang="ts">
	// The delta sentence as an edited line: struck words are <del>, inserted words <ins>,
	// words that stand carry stet dots. A change with two states is labelled for screen
	// readers ("was", "now"); an addition reads as the plain sentence it is. The pencil
	// marks are drawn by the block that holds this line (see $lib/marks).
	import type { Delta } from '$shared/edition.ts';
	import { deltaParts } from '$lib/edition/delta.ts';
	import Runs from './Runs.svelte';
	let { delta }: { delta: Delta } = $props();
	const parts = $derived(deltaParts(delta));
</script>

{#each parts as p}{#if p.tag === 'del'}<del data-mark="strike" class:spaced={p.spaced} class:tight={p.tight}><span class="vh">{' ' + p.label}</span><Runs runs={p.runs} /></del>{:else if p.tag === 'ins'}<ins data-mark="caret">{#if p.label}<span class="vh">{' ' + p.label}</span>{/if}<Runs runs={p.runs} /></ins>{:else if p.tag === 'keep'}<span class="keep" data-mark="stet"><Runs runs={p.runs} /></span>{:else if p.tag === 'room'}<span class="room">{' '}</span>{:else}<Runs runs={p.runs} />{/if}{/each}
