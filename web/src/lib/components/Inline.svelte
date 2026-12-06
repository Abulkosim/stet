<script lang="ts">
	// Text with inline code (between backticks).
	import { inline } from '$lib/edition/format.ts';
	import Runs from './Runs.svelte';
	let { text }: { text: string } = $props();
</script>

<Runs runs={inline(text)} />
