<script lang="ts">
	// The edition's time (app-6, A1): one text field, the library's Input, showing 07:00 in
	// tabular figures, with the numeric keyboard on a phone. It takes 0930, 9:30 or 09:30. A
	// change is made once, on Enter or on leaving the field, and only for a whole valid time;
	// anything else puts the saved time back and `onincomplete` says so beside the field (N4).
	// It is drawn as it is from the first paint: nothing loads later, nothing stands in. No
	// maxlength: a paste is judged whole, so "09:30pm" puts the saved time back (app-7 4).
	import '$lib/styles/forms.css';
	import { untrack } from 'svelte';
	import { Input } from '$lib/components/ui/input/index.js';
	import { settleTime } from '$lib/settings/time.ts';

	let { id, value, onchange, onincomplete, onvalid, labelledby, describedby, invalid = false, disabled = false }: { id: string; value: string; onchange: (hhmm: string) => void; onincomplete?: () => void; onvalid?: () => void; labelledby?: string; describedby?: string; invalid?: boolean; disabled?: boolean } = $props();
	let text = $state(untrack(() => value));
	// typed into since it was last settled: only then does leaving it change anything
	let dirty = $state(false);
	// the saved time, when it changes (Undo, another device), while nothing is being typed
	$effect(() => {
		const v = value;
		if (!untrack(() => dirty)) text = v;
	});
	function commit() {
		if (!dirty) return;
		dirty = false;
		const r = settleTime(text, value);
		text = r.send ?? value;
		if (r.restore) onincomplete?.();
		else onvalid?.();
		if (r.send) onchange(r.send);
	}
</script>

<Input
	{id}
	class="time-input"
	bind:value={text}
	inputmode="numeric"
	autocomplete="off"
	spellcheck="false"
	{disabled}
	aria-labelledby={labelledby}
	aria-describedby={describedby}
	aria-invalid={invalid}
	oninput={() => {
		dirty = true;
		// a whole time typed (the saved one too) ends "Not a time" at once (impeccable app-7 c)
		if (!settleTime(text, value).restore) onvalid?.();
	}}
	onblur={commit}
	onkeydown={(e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			commit();
		}
	}}
/>
