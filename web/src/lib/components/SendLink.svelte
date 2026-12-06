<script lang="ts">
	// The paste box: a link for the next edition. Checked here and on the server to be a
	// public web address, then appended to the inbox; Stet never fetches it from the app.
	// What happened is said in the line under the box, which is always there (no shift).
	// `fold`: on a narrow screen the box is only its name, "Send a link", which opens the
	// field in place; on a wide screen (and without JavaScript) it is always open. Folded on
	// a device without the key, it is one link to where the key is entered.
	import '$lib/styles/forms.css';
	import { onMount } from 'svelte';
	import { linkProblem } from '$lib/settings/model.ts';
	import { flushOutbox, sendLink } from '$lib/send.ts';
	import type { Owner } from '$lib/owner.ts';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Collapsible from '$lib/components/ui/collapsible/index.js';

	let { owner, installation = null, id = 'send', fold = false, label = 'Send a link for the next edition' }: { owner: Owner; installation?: string | null; id?: string; fold?: boolean; label?: string } = $props();
	let url = $state('');
	let phase = $state<'idle' | 'sending' | 'done' | 'invalid' | 'refused'>('idle');
	let said = $state('');
	let input = $state<HTMLInputElement | null>(null);
	let open = $state(false);

	// what was kept on this device while there was no connection goes when there is one
	onMount(() => {
		const go = async () => {
			const r = await flushOutbox(installation);
			if (r?.sent) said = r.sent === 1 ? 'The link kept on this device is sent.' : `The ${r.sent} links kept on this device are sent.`;
			else if (r?.refused.length) said = r.refused[0].why;
		};
		void go();
		addEventListener('online', go);
		return () => removeEventListener('online', go);
	});

	async function send(e: SubmitEvent) {
		e.preventDefault();
		let text = url.trim();
		if (text && !/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
		const why = linkProblem(text);
		if (why) {
			phase = 'invalid';
			said = why;
			input?.focus();
			return;
		}
		phase = 'sending';
		said = 'Sending.';
		const r = await sendLink(text, installation);
		said = r.said;
		if (r.kind === 'refused') {
			phase = r.field === 'url' ? 'invalid' : 'refused';
			input?.focus();
		} else {
			phase = 'done';
			url = '';
		}
	}
</script>

{#snippet box()}
	<form class="send" novalidate onsubmit={send}>
		<Label for="{id}-url" class="send-label">{label}</Label>
		{#if owner === 'off'}
			<p class="send-off">Sending is off: this server has no owner key set.</p>
		{:else}
			<div class="send-row">
				<Input bind:ref={input} id="{id}-url" name="url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={url} aria-invalid={phase === 'invalid'} aria-describedby="{id}-said" oninput={() => phase === 'invalid' && (phase = 'idle')} />
				<Button type="submit" disabled={phase === 'sending'}>Send</Button>
			</div>
			<p class="send-said" id="{id}-said" role="status">{#if phase !== 'idle' || said}{said}{:else if owner === 'none'}Sending needs the owner key, once on this device: <a href="/settings#key">Settings</a>.{/if}</p>
		{/if}
	</form>
{/snippet}

{#if fold && owner === 'none'}
	<!-- no key on this device: one link to where it is entered, not a form that cannot send (H) -->
	<p class="send-fold send-setup"><a href="/settings#key">Set up link sending</a></p>
{:else if fold}
	<Collapsible.Root bind:open class="send-fold">
		<Collapsible.Trigger class="disclose send-open"><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>Send a link</span></Collapsible.Trigger>
		<Collapsible.Content forceMount class="send-body">{@render box()}</Collapsible.Content>
	</Collapsible.Root>
{:else}
	{@render box()}
{/if}
