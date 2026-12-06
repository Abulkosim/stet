<script lang="ts">
	import { saved } from '$lib/save/saved.svelte.ts';
	let { current }: { current: 'today' | 'saved' | null } = $props();
	const n = $derived(saved.ready ? saved.items.length : 0);
</script>

<nav class="tabs" aria-label="Sections">
	<a href="/" aria-current={current === 'today' ? 'page' : undefined}><span class="tab">Today</span></a>
	<a href="/saved" aria-current={current === 'saved' ? 'page' : undefined}><span class="tab">Saved<span class="count" aria-hidden="true">{n || ''}</span>{#if n}<span class="vh">, {n}</span>{/if}</span></a>
</nav>
