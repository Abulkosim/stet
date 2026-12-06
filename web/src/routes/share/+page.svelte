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
	 * 390: the running head. "Send to Stet" in label type, then the page being sent as the
	 * heading: its title as the other app gave it (as text), or its site when there is none.
	 * Under it the site and the whole address, broken where they must be. Directly under
	 * that block, "Send for the next edition" and "Not now" (review 4, o). After sending,
	 * the line under the buttons says what happened, and focus moves to it. Without the key
	 * on this device: the link is kept on the device, and the key field follows.
	 *
	 * 1280: the same, in the reading column; nothing in the notes column.
	 *
	 * States: a link to confirm (opening the page never sends it); sending; sent; sent
	 * before; no key on this device (kept, the key field); sending off, with its true cause
	 * (no data folder, no key on the server, a key too short, another Stet writing); not a
	 * public web address (what came, shown as text, and why it is not taken); nothing came;
	 * no connection (kept on the device, sent later: review 4, F11). Offline the service
	 * worker answers with a kept copy of this page, so what came is read again here from
	 * the address the page was opened at.
	 */
	import '$lib/styles/forms.css';
	import { onMount, tick } from 'svelte';
	import { page } from '$app/state';
	import RunningHead from '$lib/components/RunningHead.svelte';
	import OwnerKey from '$lib/components/OwnerKey.svelte';
	import Name from '$lib/components/Name.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { linkFrom } from '$lib/share.ts';
	import { linkProblem } from '$lib/settings/model.ts';
	import { flushOutbox, sendLink } from '$lib/send.ts';

	let { data } = $props();
	// what came, read from the address this page was opened at (the same on the server)
	const came = $derived(linkFrom(page.url.searchParams));
	const link = $derived(came.url);
	const title = $derived.by(() => {
		const t = (page.url.searchParams.get('title') ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300);
		return t && t !== link ? t : null;
	});
	const host = $derived(link ? new URL(link).hostname.replace(/^www\./, '') : '');
	const why = $derived(!link && came.given ? linkProblem(came.given.trim()) : null);
	const off = $derived(
		data.noData ? 'Sending is off: this server has no data folder set, so nothing can be kept.'
		: data.keyTooShort ? 'Sending is off: the owner key set on this server is shorter than 24 characters, so it is not used.'
		: data.readOnly ? 'Sending is off for now: another copy of Stet is writing to its data folder.'
		: data.owner === 'off' ? 'Sending is off: this server has no owner key set.'
		: null,
	);

	type Phase = 'confirm' | 'sending' | 'sent' | 'duplicate' | 'kept' | 'no-key' | 'refused';
	let phase = $state<Phase>('confirm');
	let said = $state('');
	let saidEl = $state<HTMLElement | null>(null);

	async function send() {
		if (!link) return;
		phase = 'sending';
		said = 'Sending.';
		const r = await sendLink(link);
		said = r.said;
		phase = r.kind === 'kept' ? (r.why === 'no-key' ? 'no-key' : 'kept') : r.kind;
		await tick();
		// the outcome is where focus goes, so it is said and the next step is at hand
		saidEl?.focus();
	}
	async function keyed() {
		const r = await flushOutbox();
		phase = r && r.sent ? 'sent' : 'confirm';
		said = r && r.sent ? 'The key is taken, and the link is sent. It waits for the next edition.' : r?.refused[0]?.why ?? 'The key is taken.';
		await tick();
		saidEl?.focus();
	}
	onMount(() => {
		const back = () => {
			if (phase === 'kept') void flushOutbox().then((r) => r?.sent && ((phase = 'sent'), (said = 'The connection is back, and the link is sent.')));
		};
		addEventListener('online', back);
		return () => removeEventListener('online', back);
	});
	const done = $derived(phase === 'sent' || phase === 'duplicate' || phase === 'kept');
</script>

<svelte:head>
	<title>Stet, send a link</title>
	<meta name="robots" content="noindex" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>

<RunningHead current={null} />
<main id="content" class="state share">
	<p class="share-kicker">Send to Stet</p>
	{#if !link}
		<h1>{came.given ? 'Stet does not take this address.' : 'Nothing came to send.'}</h1>
		{#if came.given}
			<p class="share-given"><code>{came.given}</code></p>
			<p>{why ?? 'Stet takes one whole web address, starting with https:// or http://, on a public site.'}</p>
		{:else}
			<p>Share a page to Stet, or use the bookmarklet from <a href="/settings#links">Settings</a>.</p>
		{/if}
		<p><a href="/">Back to Today</a></p>
	{:else}
		<div class="share-page">
			<h1 class="share-title">{#if title}<Name text={title} />{:else}{host}{/if}</h1>
			<p class="share-host">{host}</p>
			<p class="share-url"><a href={link} rel="noreferrer"><Name text={link} /></a></p>
		</div>
		{#if off}
			<p class="share-said">{off}</p>
			<p><a href="/">Back to Today</a></p>
		{:else}
			{#if !done && phase !== 'no-key'}
				<div class="share-do">
					<Button disabled={phase === 'sending'} onclick={send}>Send for the next edition</Button>
					<Button variant="quiet" href="/" class="share-not">Not now</Button>
				</div>
			{/if}
			<p class="share-said" role="status" tabindex="-1" bind:this={saidEl}>{said}</p>
			{#if phase === 'no-key'}<OwnerKey id="share-key" onkeyed={keyed} />{/if}
			{#if done}
				<p class="share-next"><a href="/">Back to Today</a><a href="/settings#links">Links you sent</a></p>
			{/if}
		{/if}
	{/if}
</main>

<style>
	.share-kicker { font: 500 0.8125rem/1.4 var(--sans); color: var(--ink-3); }
	:is(.share) > .share-kicker:first-child { margin-top: 0; }
	.share-page { margin-top: 8px; }
	.share-title { overflow-wrap: anywhere; }
	.share-host { margin-top: 12px; font: 400 0.8125rem/1.4 var(--sans); color: var(--ink-3); overflow-wrap: anywhere; }
	.share-url { margin-top: 2px; font: 400 0.9375rem/1.5 var(--sans); overflow-wrap: anywhere; }
	.share-url > a { display: inline-block; padding-block: calc((44px - 1.5em) / 2); margin-block: calc((44px - 1.5em) / -2); color: var(--ink-2); }
	.share-given { color: var(--ink); overflow-wrap: anywhere; }
	.share-do { display: flex; flex-wrap: wrap; align-items: center; column-gap: 20px; row-gap: 8px; margin-top: 20px; }
	/* the outcome: always there, two lines kept, so nothing moves when it speaks */
	.share-said { min-height: 2.9em; margin-top: 12px; font: 400 0.9375rem/1.45 var(--sans); color: var(--ink); max-width: 34em; }
	.share-said:focus { outline: none; }
	.share-said:focus-visible { outline: 2px solid var(--ink); outline-offset: 3px; border-radius: 2px; }
	.share-next { display: flex; flex-wrap: wrap; column-gap: 20px; }
	.share-next > a { display: inline-flex; align-items: center; min-height: 44px; }
</style>
