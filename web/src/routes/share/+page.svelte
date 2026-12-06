<script lang="ts">
	/*
	 * Send to Stet: what the share sheet, a shortcut or the bookmarklet opens.
	 *
	 * Who is here: the owner, in the middle of reading something elsewhere, who wants it in
	 * the next edition and to get back to what they were reading. Or, now and then, someone
	 * who was sent here by another site, who must not be able to send anything unseen.
	 *
	 * The one thing to make easy: seeing exactly which link this is, and sending it with one
	 * tap, or knowing it was sent already.
	 *
	 * 390: the running head. The title, "Send to Stet". The link as text, whole, broken
	 * where it must be, with its site above it in label type. Then one button, "Send to
	 * Stet", and "Not now", back to Today. After sending, the line under the link says it
	 * was sent and waits for the next edition, with the way to Settings to see what became
	 * of it. Without the key on this device: the key field, then Send.
	 *
	 * 1280: the same, in the reading column; nothing in the notes column.
	 *
	 * States: sent already on opening (the device has the key and the reader opened it
	 * from a share sheet or a shortcut); a link to confirm; sending; sent; sent before;
	 * no key on this device (the key field); no key on the server (sending is off); not a
	 * public web address (what came, shown as text, and why it is not taken); nothing came;
	 * no connection.
	 */
	import '$lib/styles/forms.css';
	import RunningHead from '$lib/components/RunningHead.svelte';
	import OwnerKey from '$lib/components/OwnerKey.svelte';
	import Name from '$lib/components/Name.svelte';

	let { data } = $props();
	type Phase = 'confirm' | 'sending' | 'sent' | 'duplicate' | 'no-key' | 'offline' | 'failed' | 'invalid';
	let phase = $derived<Phase>(data.sent ?? 'confirm');
	const host = $derived(data.link ? new URL(data.link).hostname.replace(/^www\./, '') : '');

	async function send() {
		if (!data.link) return;
		if (!navigator.onLine) {
			phase = 'offline';
			return;
		}
		phase = 'sending';
		try {
			const res = await fetch('/api/inbox', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ url: data.link }) });
			const body = (await res.json().catch(() => ({}))) as { duplicate?: boolean };
			phase = res.ok ? (body.duplicate ? 'duplicate' : 'sent') : res.status === 401 ? 'no-key' : res.status === 400 ? 'invalid' : 'failed';
		} catch {
			phase = navigator.onLine ? 'failed' : 'offline';
		}
	}
	const said = $derived(
		phase === 'sent' ? 'Sent. It waits for the next edition.'
		: phase === 'duplicate' ? 'This link was sent before. It is read once.'
		: phase === 'sending' ? 'Sending.'
		: phase === 'offline' ? 'No connection. Sending needs one; try again when it is back.'
		: phase === 'failed' ? 'Not sent: Stet could not be reached. Try again.'
		: phase === 'invalid' ? 'Not sent: Stet does not take this address.'
		: phase === 'no-key' ? 'This device does not have the owner key yet. Enter it, then send.'
		: '',
	);
	const done = $derived(phase === 'sent' || phase === 'duplicate');
</script>

<svelte:head>
	<title>Stet, send a link</title>
	<meta name="robots" content="noindex" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>

<RunningHead current={null} />
<main id="content" class="state share">
	<h1>Send to Stet</h1>
	{#if !data.link}
		<p>{#if data.given}This is not a public web address, so Stet does not take it:{:else}Nothing came to send. Share a page to Stet, or use the bookmarklet from <a href="/settings#links">Settings</a>.{/if}</p>
		{#if data.given}<p class="share-given"><code>{data.given}</code></p>
		<p>Stet takes links that start with https:// or http:// and lead to a public site.</p>{/if}
		<p><a href="/">Back to Today</a></p>
	{:else}
		<p class="share-link"><span class="share-host">{host}</span><a class="share-url" href={data.link} rel="noreferrer"><Name text={data.link} /></a></p>
		{#if data.owner === 'off'}
			<p>Sending is off: this server has no owner key set.</p>
			<p><a href="/">Back to Today</a></p>
		{:else}
			<p class="share-said" role="status">{said}</p>
			{#if phase === 'no-key'}<OwnerKey id="share-key" onkeyed={send} />{/if}
			{#if done}
				<p class="share-next"><a href="/">Back to Today</a><a href="/settings#links">Links you sent</a></p>
			{:else if phase !== 'no-key'}
				<div class="share-do">
					<button class="retry" type="button" disabled={phase === 'sending'} onclick={send}>Send to Stet</button>
					<a class="share-not" href="/">Not now</a>
				</div>
			{/if}
		{/if}
	{/if}
</main>

<style>
	.share-link { display: grid; row-gap: 2px; }
	.share-host { font: 400 0.8125rem/1.4 var(--sans); color: var(--ink-3); }
	.share-url { display: inline-block; padding-block: 10px; margin-block: -6px; color: var(--ink); font-size: 1.0625rem; line-height: 1.5; overflow-wrap: anywhere; }
	.share-given { color: var(--ink); overflow-wrap: anywhere; }
	.share-said { min-height: 1.5em; color: var(--ink); }
	.share-do { display: flex; flex-wrap: wrap; align-items: center; column-gap: 20px; margin-top: 20px; }
	.share-not { display: inline-flex; align-items: center; min-height: 44px; font: 400 0.9375rem/1 var(--sans); color: var(--ink-2); }
	.share-next { display: flex; flex-wrap: wrap; column-gap: 20px; }
	.share-next > a { display: inline-flex; align-items: center; min-height: 44px; }
</style>
