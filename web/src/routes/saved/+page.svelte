<script lang="ts">
	// The reading list: everything the reader saved, whole, newest first. It reads without a
	// connection and after newer editions have replaced the one each item came from.
	import RunningHead from '#lib/components/RunningHead.svelte';
	import Story from '#lib/components/Story.svelte';
	import Trim from '#lib/components/Trim.svelte';
	import LegacyStory from '#lib/components/LegacyStory.svelte';
	import RestRow from '#lib/components/RestRow.svelte';
	import { untrack } from 'svelte';
	import { saved } from '#lib/save/saved.svelte.ts';
	import { checkedStory, checkedTrim, checkedRest } from '#lib/save/check.ts';
	import type { SavedItem } from '#lib/save/store.ts';
	import { plural } from '#lib/edition/format.ts';
	import type { Trim as TrimT } from '$shared/edition.ts';

	// Items unsaved on this page stay listed until the reader leaves, so a slip can be undone.
	let shown = $state.raw<SavedItem[]>([]);
	let loaded = $state(false);
	$effect(() => {
		if (!saved.ready || loaded) return;
		shown = saved.items.slice();
		loaded = true;
	});
	$effect(() => {
		if (!loaded) return;
		const items = saved.items;
		untrack(() => {
			// saved from another tab: on top; made whole by an upgrade: replaced in place
			const fresh = items.filter((i) => !shown.some((s) => s.id === i.id));
			const next = shown.map((s) => items.find((i) => i.id === s.id) ?? s);
			if (fresh.length || next.some((x, k) => x !== shown[k])) shown = [...fresh, ...next];
		});
	});
	const count = $derived(saved.items.length);
	const removed = $derived(shown.filter((s) => !saved.has(s.id)).length);

	// said once, quietly: where saves live, and any this version cannot read (kept, not shown)
	const whereWords = $derived(`Saves are kept on this device only.${saved.unknown ? ` ${plural(saved.unknown, 'more is', 'more are')} stored that this version of Stet cannot read; ${saved.unknown === 1 ? 'it is' : 'they are'} kept as ${saved.unknown === 1 ? 'it is' : 'they are'}.` : ''}`);
	/** A first-version trim, as a whole cut item for display. */
	const legacyTrim = (it: SavedItem): TrimT => ({ id: it.id, title: String(it.title ?? ''), source: String(it.source ?? ''), kind: 'post', url: String(it.url ?? ''), why: typeof it.why === 'string' ? it.why : '' });
</script>

<svelte:head><title>Stet, saved</title></svelte:head>

<RunningHead current="saved" />
<main id="content" class="saved">
	<div class="saved-head">
		<h1>Saved</h1>
		{#if loaded && shown.length}<p>{#if count}{plural(count, 'item', 'items')}, newest first{:else}Nothing is saved now{/if}{#if removed};{' '}{removed} removed since this page opened, listed until you leave it{/if}.</p>{/if}
	</div>
	{#if loaded}
		{#if shown.length}
			<ol class="saved-list">
				{#each shown as it (it.id)}
					{const story = $derived(it.kind === 'story' ? checkedStory(it.story) : null)}
					{const trim = $derived(it.kind === 'trim' ? checkedTrim(it.trim) : null)}
					{const rest = $derived(it.kind === 'rest' ? checkedRest(it.rest) : null)}
					<li class={['saved-item', { 'saved-item--off': !saved.has(it.id) }]}>
						{#if story}
							<Story {story} edition={it.edition} from />
						{:else if trim}
							<Trim {trim} edition={it.edition} from />
						{:else if rest}
							<RestRow item={rest.item} kind={rest.section} edition={it.edition} from />
						{:else if it.kind === 'trim' || it.kind === 'rest'}
							<Trim trim={legacyTrim(it)} edition={it.edition} from />
						{:else}
							<LegacyStory {it} damaged={!!it.story} />
						{/if}
					</li>
				{/each}
			</ol>
			<p class="saved-kept">{whereWords}</p>
		{:else}
			<div class="saved-empty">
				<p class="lead">Nothing saved yet.</p>
				<div class="margin"><span class="stet-mark example" aria-hidden="true"><span class="stet-word">stet</span><svg viewBox="0 0 48 28"><path d="M40.6 6.4C34.8 1.9 12.6 1.6 6.3 8.1 1.9 12.7 5.1 22.6 20.4 23.6c12.8.8 22.4-2.9 22.2-10.1C42.4 8.3 35.7 4.6 27.4 4.4" /></svg></span></div>
				<p>Tap Save beside a story, or beside anything that was cut, and it is kept here, whole, with this mark. Saved items read without a connection, after newer editions have come out.</p>
				<p class="saved-kept">{whereWords}</p>
			</div>
		{/if}
	{:else}
		<p class="saved-wait" role="status">Opening what you saved on this device.</p>
	{/if}
</main>
