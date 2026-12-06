<script lang="ts">
	// The owner key, entered once on a device. The server checks it, limits wrong tries per
	// address, and gives the device a session in a cookie the page cannot read; the key itself
	// is never kept on the device or shown again. What went wrong is said beside the field.
	// Without JavaScript (or before it has loaded) the form posts itself to the same address
	// the script uses, and the server answers with this page again: the key never goes into
	// an address, the history or a log.
	import '$lib/styles/forms.css';
	import { page } from '$app/state';
	import { failure, refusal, keyNotice, keyBack } from '$lib/said.ts';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Collapsible from '$lib/components/ui/collapsible/index.js';
	import { noteOwner } from '$lib/keyed.ts';

	let { id = 'owner-key', onkeyed }: { id?: string; onkeyed?: () => void } = $props();
	let key = $state('');
	let phase = $state<'idle' | 'checking' | 'wrong' | 'limited' | 'offline' | 'failed' | 'off'>('idle');
	let said = $state('');
	let input = $state<HTMLInputElement | null>(null);

	// what the server said after a post made without JavaScript (?key=wrong&left=3 and so
	// on): worked out from the address, so it is in the page the server renders (B4)
	const back = $derived(keyBack(page.url));
	const notice = $derived(keyNotice(page.url.searchParams));
	// until the form is used here, which says its own outcome
	let used = $state(false);
	const shown = $derived(used ? said : (notice ?? ''));

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		used = true;
		if (!key.trim()) {
			phase = 'wrong';
			said = 'Enter the key first.';
			input?.focus();
			return;
		}
		if (!navigator.onLine) {
			phase = 'offline';
			said = 'No connection. The key is checked by the server, so this needs one.';
			return;
		}
		phase = 'checking';
		said = 'Checking.';
		try {
			const res = await fetch('/api/owner', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ key }) });
			const body = (await res.json().catch(() => null)) as { ok?: unknown; error?: string; message?: string } | null;
			if (res.ok) {
				// a confirmed sign-in, on whatever page: the offline hint knows (app-7 11)
				if (body?.ok === true) noteOwner('ok');
				key = '';
				phase = 'idle';
				said = '';
				onkeyed?.();
				return;
			}
			phase = res.status === 429 ? 'limited' : res.status === 403 && body?.error === 'wrong-key' ? 'wrong' : res.status === 503 ? 'off' : 'failed';
			said = res.status === 403 && body?.error === 'wrong-key' ? (body.message ?? 'That key is not right.') : res.status === 429 ? (body?.message ?? 'Too many wrong keys. Try again later.') : refusal('Not taken', res.status, body, location.origin);
			if (phase === 'wrong') input?.select();
		} catch {
			phase = navigator.onLine ? 'failed' : 'offline';
			said = phase === 'offline' ? 'No connection. The key is checked by the server, so this needs one.' : failure('Not taken', true);
		}
	}
</script>

<form class="key" method="post" action="/api/owner" novalidate onsubmit={submit}>
	<input type="hidden" name="back" value={back} />
	<Label for={id}>Owner key</Label>
	<div class="send-row">
		<Input bind:ref={input} {id} name="key" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" bind:value={key} aria-invalid={used ? phase === 'wrong' || phase === 'limited' : !!page.url.searchParams.get('key')?.match(/^(wrong|limited)$/)} aria-describedby="{id}-said" />
		<Button type="submit" disabled={phase === 'checking'}>Use this key</Button>
	</div>
	<!-- the help sits with its field, right under it; what the key did is said under both (app-6, E) -->
	<Collapsible.Root class="key-where">
		<Collapsible.Trigger class="disclose"><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>Where to find the key</span></Collapsible.Trigger>
		<Collapsible.Content class="disclose-body">
			<p>It is the value of <code>STET_OWNER_KEY</code> in the environment of the server Stet runs on: whoever set Stet up chose it. Enter it once on each device you use. The key itself is not kept on the device.</p>
		</Collapsible.Content>
	</Collapsible.Root>
	<p class="field-said" id="{id}-said" role="status">{shown}</p>
</form>
