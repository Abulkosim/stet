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
	onMount(() => {
		saved.start();
		// Offline, the service worker answers an in-app visit to a page it keeps (Today, The
		// rest, Settings) with the copy this device kept, and says so: the page then shows
		// its offline notice (app.css).
		const sw = navigator.serviceWorker;
		readStart();
		const said = (e: MessageEvent) => {
			if (e.data?.stet === 'kept') markKept(!!e.data.kept, typeof e.data.at === 'string' ? e.data.at : null);
		};
		sw?.addEventListener('message', said);
		sw?.startMessages();
		// the connection is back: Saved catches up, and a kept page asks for a fresh copy; it
		// stays the dated snapshot (and its notice stays) until that copy arrives (offline.svelte.ts)
		const back = () => {
			saved.sync();
			if (offline.snapshot) void invalidateAll();
		};
		addEventListener('online', back);
		const seen = () => document.visibilityState === 'visible' && saved.sync();
		document.addEventListener('visibilitychange', seen);
		// the page is whole: the opener's pencil may draw once the browser is idle (see $lib/marks/dom.ts)
		(window as unknown as { __stetReady?: boolean }).__stetReady = true;
		dispatchEvent(new Event('stet:ready'));
		return () => {
			sw?.removeEventListener('message', said);
			removeEventListener('online', back);
			document.removeEventListener('visibilitychange', seen);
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
