<script lang="ts">
	// The paste box: a link for the next edition. Checked here and on the server to be a
	// public web address, then appended to the inbox; Stet never fetches it from the app.
	// What happened is said in the line under the box, which is always there (no shift).
	import { isPublicHttpUrl } from '$shared/settings.ts';
	import type { Owner } from '$lib/owner.ts';

	let { owner, id = 'send' }: { owner: Owner; id?: string } = $props();
	let url = $state('');
	let phase = $state<'idle' | 'sending' | 'sent' | 'duplicate' | 'invalid' | 'offline' | 'no-key' | 'failed'>('idle');
	let input = $state<HTMLInputElement>();

	const said = $derived(
		phase === 'sending' ? 'Sending.'
		: phase === 'sent' ? 'Sent. It waits for the next edition.'
		: phase === 'duplicate' ? 'Already sent. What became of it is in Settings.'
		: phase === 'invalid' ? 'That is not a public web address. Give the whole link, starting with https://.'
		: phase === 'offline' ? 'No connection. Sending needs one; the link stays in the box.'
		: phase === 'no-key' ? 'This device does not have the owner key yet. Enter it in Settings, then send again.'
		: phase === 'failed' ? 'Not sent: Stet could not be reached. Try again.'
		: '',
	);

	async function send(e: SubmitEvent) {
		e.preventDefault();
		let text = url.trim();
		if (text && !/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
		if (!isPublicHttpUrl(text)) {
			phase = 'invalid';
			input?.focus();
			return;
		}
		if (!navigator.onLine) {
			phase = 'offline';
			return;
		}
		phase = 'sending';
		try {
			const res = await fetch('/api/inbox', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ url: text }) });
			const body = (await res.json().catch(() => ({}))) as { duplicate?: boolean; error?: string };
			if (res.ok) {
				phase = body.duplicate ? 'duplicate' : 'sent';
				url = '';
			} else phase = res.status === 400 ? 'invalid' : res.status === 401 ? 'no-key' : 'failed';
		} catch {
			phase = navigator.onLine ? 'failed' : 'offline';
		}
	}
</script>

<form class="send" novalidate onsubmit={send}>
	<label class="send-label" for="{id}-url">Send a link for the next edition</label>
	{#if owner === 'off'}
		<p class="send-off">Sending is off: this server has no owner key set.</p>
	{:else}
		<div class="send-row">
			<input bind:this={input} id="{id}-url" name="url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={url} aria-invalid={phase === 'invalid'} aria-describedby="{id}-said" oninput={() => phase === 'invalid' && (phase = 'idle')} />
			<button class="retry" type="submit" disabled={phase === 'sending'}>Send</button>
		</div>
		<p class="send-said" id="{id}-said" role="status">{#if said}{said}{:else if owner === 'none'}Sending needs the owner key, once on this device: <a href="/settings#key">Settings</a>.{/if}</p>
	{/if}
</form>
