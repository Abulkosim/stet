<script lang="ts">
	// Text with inline code that links out of Stet: the outbound mark is joined to the last
	// word (or the last piece of code), so it never sits alone at the start of a line.
	import { tail } from '$lib/edition/format.ts';
	import Inline from './Inline.svelte';
	import ExternalMark from './ExternalMark.svelte';
	let { text }: { text: string } = $props();
	const t = $derived(tail(text));
</script>

<Inline text={t.head} /><span class="tail"><Inline text={t.last} /><ExternalMark /></span>
