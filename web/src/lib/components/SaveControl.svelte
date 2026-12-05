<script lang="ts">
	// The reader's mark. Unsaved: "Save" (stories) or the dele (what was cut). Saved: a
	// circled "stet" in the margin, drawn in about 300ms when the reader makes it.
	import { saved } from '$lib/save/saved.svelte.ts';
	import type { SavedItem } from '$lib/save/store.ts';

	let { item, trim = false }: { item: Omit<SavedItem, 'savedAt'>; trim?: boolean } = $props();
	const on = $derived(saved.has(item.id));
	let just = $state(false);
	let failed = $state(false);

	async function toggle() {
		failed = false;
		try {
			just = await saved.toggle(item);
		} catch {
			failed = true;
		}
	}
</script>

<button
	class="save"
	class:save--trim={trim}
	class:just-saved={just}
	type="button"
	aria-pressed={on}
	aria-label="Save: {item.title.replace(/`/g, '')}"
	aria-describedby={failed ? `${item.id}-err` : undefined}
	data-save-id={item.id}
	onclick={toggle}
	onanimationend={() => (just = false)}
>
	{#if trim}<svg class="dele" viewBox="0 0 28 28" aria-hidden="true"><path d="M16.9 16.2C15.8 13.5 9.6 14.4 9.5 18.6C9.3 22.9 15.2 23.7 17.3 19.9C19.6 16.2 19.9 9.1 17.6 5.6C16.2 3.7 12.9 4.3 12.5 7.0" /></svg>{:else}<span class="save-word">Save</span>{/if}
	<span class="stet-mark" aria-hidden="true"><span class="stet-word">stet</span><svg viewBox="0 0 48 28"><path pathLength="1" d="M40.6 6.4C34.8 1.9 12.6 1.6 6.3 8.1 1.9 12.7 5.1 22.6 20.4 23.6c12.8.8 22.4-2.9 22.2-10.1C42.4 8.3 35.7 4.6 27.4 4.4" /></svg></span>
</button>
{#if failed}<span class="vh" id="{item.id}-err" role="status">Could not save on this device.</span>{/if}
