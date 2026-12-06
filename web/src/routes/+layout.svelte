<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { navigating, page } from '$app/state';
	import { invalidateAll } from '$app/navigation';
	import { offline, markKept, readStart } from '$lib/offline.svelte.ts';
	import Nav from '$lib/components/Nav.svelte';
	import { saved } from '$lib/save/saved.svelte.ts';
	import { sectionOf, SECTION_NAMES } from '$lib/sections.ts';
	let { children } = $props();
	// a full load the worker served from the device is marked so; read before the effect below
	if (typeof document !== 'undefined') readStart();
	// the offline notice follows the page on screen: its own route's word (E)
	$effect(() => {
		document.documentElement.toggleAttribute('data-offline', offline.snapshot);
	});
	onMount(() => {
		saved.start();
		// Offline, the service worker answers an in-app visit to a page it keeps (Today, The
		// rest, Settings) with the copy this device kept, and says so: the page then shows
		// its offline notice (app.css).
		const sw = navigator.serviceWorker;
		const said = (e: MessageEvent) => {
			if (e.data?.stet === 'kept' && typeof e.data.route === 'string') markKept(!!e.data.kept, typeof e.data.at === 'string' ? e.data.at : null, e.data.route);
		};
		sw?.addEventListener('message', said);
		sw?.startMessages();
		// the connection is back: a kept page asks for a fresh copy; it stays the dated
		// snapshot (and its notice stays) until that copy arrives (offline.svelte.ts)
		const back = () => {
			if (offline.snapshot) void invalidateAll();
		};
		addEventListener('online', back);
		// the page is whole: the opener's pencil may draw once the browser is idle (see $lib/marks/dom.ts)
		(window as unknown as { __stetReady?: boolean }).__stetReady = true;
		dispatchEvent(new Event('stet:ready'));
		return () => {
			sw?.removeEventListener('message', said);
			removeEventListener('online', back);
		};
	});
	const current = $derived(sectionOf(page.url.pathname));

	// A page that takes a moment to arrive says so; one that is quick says nothing.
	let slow = $state<string | null>(null);
	$effect(() => {
		const to = navigating.to?.url.pathname;
		if (!to) {
			slow = null;
			return;
		}
		const t = setTimeout(() => (slow = SECTION_NAMES[sectionOf(to) ?? ''] ?? 'the page'), 250);
		return () => clearTimeout(t);
	});
</script>

<div class="page">
	{@render children()}
	<Nav {current} where="foot" />
</div>
<p class="loading" role="status">{#if slow}<span>Loading {slow}</span>{/if}</p>
