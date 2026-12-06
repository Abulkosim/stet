<script lang="ts">
	// The owner key, entered once on a device. The server checks it, limits wrong tries per
	// address, and gives the device a token in a cookie the page cannot read; the key itself
	// is never kept on the device or shown again. What went wrong is said beside the field.
	let { id = 'owner-key', onkeyed }: { id?: string; onkeyed?: () => void } = $props();
	let key = $state('');
	let phase = $state<'idle' | 'checking' | 'wrong' | 'limited' | 'offline' | 'failed' | 'off'>('idle');
	let said = $state('');
	let input = $state<HTMLInputElement>();

	async function submit(e: SubmitEvent) {
		e.preventDefault();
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
			const body = (await res.json().catch(() => ({}))) as { message?: string };
			if (res.ok) {
				key = '';
				phase = 'idle';
				said = '';
				onkeyed?.();
				return;
			}
			phase = res.status === 429 ? 'limited' : res.status === 403 ? 'wrong' : res.status === 503 ? 'off' : 'failed';
			said = body.message ?? 'Stet could not check the key. Try again.';
			if (phase === 'wrong') input?.select();
		} catch {
			phase = navigator.onLine ? 'failed' : 'offline';
			said = phase === 'offline' ? 'No connection. The key is checked by the server, so this needs one.' : 'Stet could not be reached. Try again.';
		}
	}
</script>

<form class="key" novalidate onsubmit={submit}>
	<label class="field-label" for={id}>Owner key</label>
	<p class="field-help" id="{id}-help">The key set as <code>STET_OWNER_KEY</code> where Stet runs. Enter it once on each device you use; the device keeps a sign that it has it, not the key.</p>
	<div class="send-row">
		<input bind:this={input} {id} name="key" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" bind:value={key} aria-invalid={phase === 'wrong' || phase === 'limited'} aria-describedby="{id}-help {id}-said" />
		<button class="retry" type="submit" disabled={phase === 'checking'}>Use this key</button>
	</div>
	<p class="field-said" id="{id}-said" role="status">{said}</p>
</form>
