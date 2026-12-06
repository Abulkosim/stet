<script lang="ts">
	// Served by the service worker when there is no connection and the page asked for is not
	// on the device. With no edition kept, it says so. With one kept, the service worker marks
	// the page (<html data-elsewhere>) and it says only that this page is not available
	// offline, and leads to Today, which is (app.css shows the one that is true), and to The
	// rest when the worker kept it too (<html data-rest>; review 4, F19).
	import RunningHead from '$lib/components/RunningHead.svelte';
</script>

<svelte:head><title>Stet, offline</title></svelte:head>

<RunningHead current={null} />
<main id="content" class="state">
	<div class="when-nothing-kept">
		<h1>No connection, and no edition on this device yet.</h1>
		<p>Stet keeps the latest edition on this device each time it loads one, and reads it offline from then on. This device has not loaded one yet; connect once and it will.</p>
		<p>What you saved is here without a connection: <a href="/saved">Saved</a>.</p>
	</div>
	<div class="when-elsewhere">
		<h1>This page is not available offline.</h1>
		<p>There is no connection, and this page is not kept on this device. Today's edition is: <a href="/">Today</a>.<span class="when-rest"> So is the rest of it: <a href="/rest">The rest</a>.</span> So is what you saved: <a href="/saved">Saved</a>.</p>
	</div>
</main>

<style>
	:global(html:not([data-rest])) .when-rest { display: none; }
</style>
