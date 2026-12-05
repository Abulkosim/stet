<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { saved } from '$lib/save/saved.svelte.ts';
	let { children } = $props();
	onMount(() => {
		saved.start();
	});
</script>

<div class="page">
	{@render children()}
</div>
