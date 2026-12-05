<script lang="ts">
	import RunningHead from '$lib/components/RunningHead.svelte';
	import DeltaLine from '$lib/components/DeltaLine.svelte';
	import Inline from '$lib/components/Inline.svelte';
	import SaveControl from '$lib/components/SaveControl.svelte';
	import { saved } from '$lib/save/saved.svelte.ts';
	import type { SavedItem } from '$lib/save/store.ts';
	import { dayMonth, plural, isVersionTitle } from '$lib/edition/format.ts';
	import { marks } from '$lib/marks/attach.ts';
	import type { Delta } from '$shared/edition.ts';

	// Items unsaved on this page stay listed until the reader leaves, so a slip can be undone.
	let shown = $state<SavedItem[]>([]);
	let loaded = $state(false);
	$effect(() => {
		if (!saved.ready || loaded) return;
		shown = saved.items.slice();
		loaded = true;
	});
	$effect(() => {
		if (!loaded) return;
		const fresh = saved.items.filter((i) => !shown.some((s) => s.id === i.id));
		if (fresh.length) shown = [...fresh, ...shown];
	});
	const count = $derived(saved.items.length);
</script>

<svelte:head><title>Stet, saved</title></svelte:head>

<RunningHead current="saved" />
<main id="saved">
	<div class="saved-head">
		<h1>Saved</h1>
		{#if loaded && count}<p>{plural(count, 'item', 'items')}, newest first. Kept on this device.</p>{/if}
	</div>
	{#if loaded}
		{#if shown.length}
			<ol class="saved-list">
				{#each shown as it (it.id)}
					<li class="saved-item" class:saved-item--trim={it.kind === 'trim'}>
						{#if it.kind === 'story' && it.delta}
							<h2 class="delta" data-marks {@attach marks({ key: it.id })}><svg class="marks" aria-hidden="true"></svg><DeltaLine delta={it.delta as Delta} /></h2>
						{:else}
							<h2 class="trim-title"><a href={it.url}>{#if isVersionTitle(it.title)}<code>{it.title}</code>{:else}<Inline text={it.title} />{/if}</a></h2>
						{/if}
						<div class="margin"><SaveControl item={it} trim={it.kind === 'trim'} /></div>
						{#if it.kind === 'trim' && it.why}<p class="trim-why">Cut: {it.why}</p>{/if}
						<p class="saved-meta"><span><a href={it.url}>{it.source}</a></span> <span>No. {it.edition.number}, {dayMonth(it.edition.date)}</span></p>
					</li>
				{/each}
			</ol>
		{:else}
			<div class="saved-empty">
				<p class="lead">Nothing saved yet.</p>
				<div class="margin"><span class="stet-mark example" aria-hidden="true"><span class="stet-word">stet</span><svg viewBox="0 0 48 28"><path d="M40.6 6.4C34.8 1.9 12.6 1.6 6.3 8.1 1.9 12.7 5.1 22.6 20.4 23.6c12.8.8 22.4-2.9 22.2-10.1C42.4 8.3 35.7 4.6 27.4 4.4" /></svg></span></div>
				<p>Tap Save beside a story, or the mark beside anything that was cut, and it is kept here with this mark. Saved items stay on this device and read without a connection.</p>
			</div>
		{/if}
	{/if}
</main>
