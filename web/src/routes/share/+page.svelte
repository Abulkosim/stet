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
	import { onMount, tick, untrack } from 'svelte';
	import { page } from '$app/state';
	import RunningHead from '$lib/components/RunningHead.svelte';
	import OwnerKey from '$lib/components/OwnerKey.svelte';
	import Name from '$lib/components/Name.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Collapsible from '$lib/components/ui/collapsible/index.js';
	import { formFields, linkFrom, titleFrom } from '$lib/share.ts';
	import { linkProblem } from '$lib/settings/model.ts';
	import { flushOutbox, ownResult, sendLink } from '$lib/send.ts';
	import { noteOwner } from '$lib/keyed.ts';

	let { data } = $props();
	// what came, read from the address this page was opened at (the same on the server)
	const came = $derived(linkFrom(page.url.searchParams));
	const link = $derived(came.url);
	// plain text, tags out (share.ts), the same as the server made it
	const title = $derived.by(() => {
		const t = titleFrom(page.url.searchParams);
		return t && t !== link ? t : null;
	});
	// the title only when the whole form, encoded, fits what the inbox reads (app-7 8)
	const fields = $derived(formFields(link ?? '', title, data.installation ?? null));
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
	// a Send made without JavaScript comes back with what happened (N15), said the same way
	const CAME: Record<string, [Phase, string]> = {
		sent: ['sent', 'Sent. It waits for the next edition.'],
		duplicate: ['duplicate', 'Sent before. It is read once; what became of it is in Settings.'],
		'no-key': ['no-key', 'This device does not have the owner key yet. Enter it below, then send again.'],
		'read-only': ['refused', 'Not sent: another Stet is writing to this data folder, so this one only reads.'],
		'unsafe-folder': ['refused', "Not sent: the data folder's reader/ is a link or belongs to another user, so Stet does not write there."],
		'writes-off': ['refused', 'Not sent: this server has no owner key set.'],
		'key-too-short': ['refused', 'Not sent: the owner key set on this server is shorter than 24 characters, so it is not used.'],
		'no-data': ['refused', 'Not sent: this server has no data folder set.'],
		full: ['refused', "Not sent: Stet's list of sent links is full."],
		'cross-origin': ['refused', 'Not sent: Stet takes changes only from its own address.'],
		'not-public-web-address': ['refused', 'Not sent: that is not a public web address.'],
		'private-address': ['refused', 'Not sent: addresses on a private network are not read.'],
		'too-long': ['refused', 'Not sent: that link is longer than 2,000 characters.'],
		'too-big': ['refused', 'Not sent: that is more than Stet takes at once.'],
		'other-installation': ['refused', 'Not sent: this page was opened for another Stet than the one at this address now. Open the link again from where you shared it.'],
		failed: ['refused', 'Not sent: Stet failed on its side. Try again.'],
	};
	// the key form, posted without JavaScript, comes back here: a wrong key keeps the field and says why (P2 10)
	const KEY_CAME: Partial<Record<string, [Phase, string]>> = {
		ok: ['confirm', 'The key is taken. Send the link now.'],
		wrong: ['no-key', ''],
		limited: ['no-key', ''],
		bad: ['no-key', ''],
	};
	// a sign-in made without JavaScript came back confirmed: the offline hint knows (app-7 11)
	onMount(() => {
		if (data.keyCame === 'ok') noteOwner('ok');
	});
	const came0 = untrack(() => (data.sent ? CAME[data.sent] : data.keyCame ? KEY_CAME[data.keyCame] : undefined));
	let phase = $state<Phase>(came0?.[0] ?? 'confirm');
	let said = $state(came0?.[1] ?? '');
	let saidEl = $state<HTMLElement | null>(null);

	async function send() {
		if (!link) return;
		phase = 'sending';
		said = 'Sending.';
		const r = await sendLink(link, data.installation);
		said = r.said;
		phase = r.kind === 'kept' ? (r.why === 'no-key' ? 'no-key' : 'kept') : r.kind;
		await tick();
		// the outcome is where focus goes, so it is said and the next step is at hand
		saidEl?.focus();
	}
	async function keyed() {
		// what became of this page's own link, not the batch's total (app-7 7)
		const own = ownResult(await flushOutbox(data.installation), link ?? "", data.installation);
		phase = own === 'sent' ? 'sent' : own ? 'refused' : 'confirm';
		said = own === 'sent' ? 'The key is taken, and the link is sent. It waits for the next edition.' : own ? own.refused : 'The key is taken.';
		await tick();
		saidEl?.focus();
	}
	onMount(() => {
		const back = () => {
			if (phase === 'kept') void flushOutbox(data.installation).then((r) => ownResult(r, link ?? "", data.installation) === "sent" && ((phase = 'sent'), (said = 'The connection is back, and the link is sent.')));
		};
		addEventListener('online', back);
		return () => removeEventListener('online', back);
	});
	const done = $derived(phase === 'sent' || phase === 'duplicate' || phase === 'kept');
</script>

<svelte:head>
	<title>Stet, send a link</title>
	<meta name="robots" content="noindex" />
	<!-- the link being sent is in this page's address: it goes to no other site. Same-origin,
	     not no-referrer, so Send's plain form post carries this site's Origin (N15) -->
	<meta name="referrer" content="same-origin" />
</svelte:head>

<RunningHead current={null} />
<main id="content" class="state share">
	<p class="share-kicker">Send to Stet</p>
	{#if !link}
		<!-- a refusal that came back without its link still says why (app-7 8) -->
		<h1>{came.given ? 'Stet does not take this address.' : came0 && data.sent ? 'Not sent.' : 'Nothing came to send.'}</h1>
		{#if !came.given && came0 && data.sent}
			<p class="share-said" role="status">{came0[1]}</p>
		{:else if came.given}
			<p class="share-given"><code>{came.given}</code></p>
			<p>{why ?? 'Stet takes one whole web address, starting with https:// or http://, on a public site.'}</p>
		{:else}
			<p>Share a page to Stet, or use the bookmarklet from <a href="/settings#links">Settings</a>.</p>
		{/if}
		<p><a href="/">Back to Today</a></p>
	{:else}
		<div class="share-page">
			<h1 class="share-title">{#if title}<Name text={title} />{:else}{host}{/if}</h1>
			<!-- one line for the host (the title is the host when there is none), the whole address one tap away (H, F18) -->
			<Collapsible.Root class="share-addr">
				<p class="share-host">{#if title}<span class="share-host-name">{host}</span>{/if}<Collapsible.Trigger class="disclose share-addr-open"><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>Full address</span></Collapsible.Trigger></p>
				<Collapsible.Content forceMount class="share-addr-body">
					<p class="share-url"><a href={link} rel="noreferrer"><Name text={link} /></a></p>
				</Collapsible.Content>
			</Collapsible.Root>
		</div>
		{#if off}
			<p class="share-said">{off}</p>
			<p><a href="/">Back to Today</a></p>
		{:else}
			{#if !done && phase !== 'no-key'}
				<div class="share-do">
					<!-- a form, so Send works before the script has loaded or without it (N15) -->
					<form method="post" action="/api/inbox" onsubmit={(e) => { e.preventDefault(); void send(); }}>
						<!-- the title only when the whole form, encoded, fits what the inbox reads (app-7 8) -->
						<input type="hidden" name="url" value={fields.url} />
						{#if fields.title}<input type="hidden" name="title" value={fields.title} />{/if}
						{#if fields.installation}<input type="hidden" name="installation" value={fields.installation} />{/if}
						<Button type="submit" disabled={phase === 'sending'}>Send for the next edition</Button>
					</form>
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
	.share-host { display: flex; flex-wrap: wrap; align-items: center; column-gap: 16px; margin-top: 8px; font: 400 0.8125rem/1.4 var(--sans); color: var(--ink-3); overflow-wrap: anywhere; }
	.share-host-name { color: var(--ink-2); }
	.share-url { margin-top: 0; padding-left: 20px; font: 400 0.9375rem/1.5 var(--sans); overflow-wrap: anywhere; }
	:global(.share-addr-body[data-state='closed']) { display: none; }
	:global(:root:not([data-js]) .share-addr-body) { display: block; }
	:global(:root:not([data-js]) .share-addr-open) { display: none; }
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
