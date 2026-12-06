<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { navigating, page } from '$app/state';
	import Nav from '$lib/components/Nav.svelte';
	import { saved } from '$lib/save/saved.svelte.ts';
	let { children } = $props();
	onMount(() => {
		saved.start();
		// Offline, the service worker answers an in-app visit to Today with the copy this
		// device kept, and says so: the page then shows its offline notice (app.css).
		const sw = navigator.serviceWorker;
		const said = (e: MessageEvent) => {
			if (e.data?.stet === 'today') document.documentElement.toggleAttribute('data-offline', !!e.data.kept);
		};
		sw?.addEventListener('message', said);
		sw?.startMessages();
		// the connection is back: the "No connection" notice goes
		const back = () => document.documentElement.removeAttribute('data-offline');
		addEventListener('online', back);
		// the page is whole: the opener's pencil may draw once the browser is idle (see $lib/marks/dom.ts)
		(window as unknown as { __stetReady?: boolean }).__stetReady = true;
		dispatchEvent(new Event('stet:ready'));
		return () => {
			sw?.removeEventListener('message', said);
			removeEventListener('online', back);
		};
	});
	const current = $derived(page.url.pathname === '/' ? 'today' : page.url.pathname === '/saved' ? 'saved' : null);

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
	<Nav {current} where="foot" />
</div>
<p class="loading" role="status">{#if slow}<span>Loading {slow}</span>{/if}</p>
