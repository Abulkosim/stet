<script lang="ts">
	// Served by the service worker when there is no connection and no edition on the device.
	import RunningHead from '$lib/components/RunningHead.svelte';
</script>

<svelte:head><title>Stet, offline</title></svelte:head>

<RunningHead current="today" />
<main id="content" class="state">
	<h1>No connection, and no edition on this device yet.</h1>
	<p>Stet keeps the latest edition on this device each time it loads one, and reads it offline from then on. This device has not loaded one yet; connect once and it will.</p>
	<p>What you saved is here without a connection: <a href="/saved">Saved</a>.</p>
</main>
