<script lang="ts">
	import { longDate } from '$lib/edition/format.ts';
	import Nav from './Nav.svelte';
	let { date = null, current }: { date?: string | null; current: 'today' | 'saved' | null } = $props();
</script>

<a class="skip" href="#content">Skip to the {current === 'saved' ? 'saved list' : current === 'today' ? 'edition' : 'page'}</a>
<header class="runhead">
	<a class="wordmark" href="/" aria-label="Stet, today's edition"><span>Stet</span><svg class="wordmark-dots" viewBox="0 0 40 6" preserveAspectRatio="none" aria-hidden="true"><circle cx="3.2" cy="3" r="1.55" /><circle cx="11.6" cy="3.3" r="1.4" /><circle cx="20.3" cy="2.8" r="1.6" /><circle cx="28.6" cy="3.2" r="1.45" /><circle cx="36.9" cy="2.9" r="1.5" /></svg></a>
	{#if date}<p class="runhead-date"><time datetime={date}>{longDate(date)}</time></p>{/if}
	<Nav {current} where="head" />
</header>
