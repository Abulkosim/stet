<script lang="ts">
	// The reader's mark. Unsaved: the word "Save", on stories and cut items alike. Saved: a
	// circled "stet" in the margin, drawn in about 300ms when the reader makes it.
	// The button is named from the sentence the reader sees, and says what it does in
	// either state: "Save: …", then "Saved. Remove: …"; on a wide screen, hovering or
	// focusing the circled stet says "Remove from Saved" beside it (app.css). A failure is
	// reported by the owner of the control, in the text column (see `failed`).
	import { saved } from '$lib/save/saved.svelte.ts';
	import type { SavedItem } from '$lib/save/store.ts';
	import { Button } from '$lib/components/ui/button/index.js';

	let {
		item,
		name,
		failed = $bindable(false),
	}: { item: Omit<SavedItem, 'savedAt'>; name: string; failed?: boolean } = $props();
	const on = $derived(saved.has(item.id));
	let just = $state(false);

	async function toggle() {
		failed = false;
		try {
			just = await saved.toggle(item);
		} catch {
			failed = true;
		}
	}
</script>

<Button
	variant="bare"
	class={['save', just && 'just-saved']}
	aria-pressed={on}
	aria-label={on ? `Saved. Remove: ${name}` : `Save: ${name}`}
	data-save-id={item.id}
	onclick={toggle}
	onanimationend={() => (just = false)}
>
	<span class="save-word" aria-hidden="true">Save</span>
	<span class="stet-mark" aria-hidden="true"><span class="stet-word">stet</span><svg viewBox="0 0 48 28"><path pathLength="1" d="M40.6 6.4C34.8 1.9 12.6 1.6 6.3 8.1 1.9 12.7 5.1 22.6 20.4 23.6c12.8.8 22.4-2.9 22.2-10.1C42.4 8.3 35.7 4.6 27.4 4.4" /></svg></span>
</Button>
