<script lang="ts">
	import { Button } from '$lib/components/ui/button/index.js';
	// A page that did not load, or no page there. Offline, the service worker answers a visit
	// to Today with the copy this device kept, so a Today that did not load is one with no
	// connection (or no answer) and no copy on the device yet.
	import { page } from '$app/state';
	import RunningHead from '$lib/components/RunningHead.svelte';
	import { sectionOf, SECTION_NAMES } from '$lib/sections.ts';
	const missing = $derived(page.status === 404);
	const section = $derived(sectionOf(page.url.pathname));
	const today = $derived(section === 'today');
	// Not reached (no connection, no answer, a gateway's 502 to 504) is not the same as a
	// failure on Stet's side (any other 5xx): each says its own cause (review 4, F15).
	const unreached = $derived([502, 503, 504].includes(page.status) || (typeof navigator !== 'undefined' && !navigator.onLine));
	let trying = $state(false);
	function retry() {
		trying = true;
		// a full load: with no connection, the service worker answers with the offline page
		location.assign(page.url.href);
	}
</script>

<svelte:head><title>Stet, {missing ? 'no such page' : 'not loaded'}</title></svelte:head>

<RunningHead current={sectionOf(page.url.pathname)} />
<main id="content" class="state">
	{#if missing}
		<h1>There is no page here.</h1>
		<p>The edition is on <a href="/">Today</a>, and what you kept is in <a href="/saved">Saved</a>.</p>
	{:else}
		<h1>{section ? `${SECTION_NAMES[section]} did not load.` : 'This page did not load.'}</h1>
		{#if !unreached}
		<p>Stet failed while putting this page together (error {page.status}). Try again; if it keeps failing, the server's log says why.</p>
		{:else}
		<p>{#if today}Stet could not be reached, and there is no copy of today's edition on this device yet. Check the connection and try again.{:else if section === 'rest'}Stet could not be reached, and there is no copy of the rest of today's edition on this device yet. Check the connection and try again.{:else if section === 'settings'}Stet could not be reached, and Settings has not been opened on this device before, so there is no copy to show. Check the connection and try again.{:else}Stet could not be reached. Check the connection and try again.{/if}</p>
		{/if}
		<p><Button variant="bare" class="retry" onclick={retry} disabled={trying}>{trying ? 'Trying again' : 'Try again'}</Button></p>
		<p>What you saved reads without a connection: <a href="/saved">Saved</a>.</p>
	{/if}
</main>
