<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { navigating } from '$app/state';
	import { saved } from '$lib/save/saved.svelte.ts';
	let { children } = $props();
	onMount(() => {
		saved.start();
	});

	// A page that takes a moment to arrive says so; one that is quick says nothing.
	let slow = $state<string | null>(null);
	$effect(() => {
		const to = navigating.to?.url.pathname;
		if (!to) {
			slow = null;
			return;
		}
		const t = setTimeout(() => (slow = to === '/saved' ? 'Saved' : 'Today'), 250);
		return () => clearTimeout(t);
	});
</script>

<div class="page">
	{@render children()}
</div>
<p class="loading" role="status">{#if slow}<span>Loading {slow}</span>{/if}</p>
