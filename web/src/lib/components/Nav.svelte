<script lang="ts">
	import { saved } from '$lib/save/saved.svelte.ts';
	// The sections. On a wide screen they sit in the running head; on a phone they are the
	// bottom bar, which comes after the content in the page, so the tab order reads the
	// content first (the layout places it; see `where`).
	let { current, where = 'head' }: { current: 'today' | 'saved' | null; where?: 'head' | 'foot' } = $props();
	const n = $derived(saved.ready ? saved.items.length : 0);
</script>

<nav class="tabs tabs--{where}" aria-label="Sections">
	<a href="/" aria-current={current === 'today' ? 'page' : undefined}><span class="tab">Today</span></a>
	<a href="/saved" aria-current={current === 'saved' ? 'page' : undefined}><span class="tab">Saved<span class="count" aria-hidden="true">{n || ''}</span>{#if n}<span class="vh">, {n}</span>{/if}</span></a>
</nav>
