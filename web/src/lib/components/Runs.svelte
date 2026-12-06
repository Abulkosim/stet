<script lang="ts">
	// Inline runs: plain words and code. No whitespace between tags, so the words keep
	// exactly the spaces the edition gives them.
	import type { Inline } from '$lib/edition/format.ts';
	let { runs }: { runs: Inline[] } = $props();
</script>

{#each runs as r}{#if r.code}<code class:nb={r.nb}>{#if r.parts}{#each r.parts as p, i}{#if i}<wbr />{/if}{#if p.nb}<span class="flag">{p.s}</span>{:else}{p.s}{/if}{/each}{:else}{r.s}{/if}</code>{:else}{r.s}{/if}{/each}
