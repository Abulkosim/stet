<script lang="ts">
	// A story saved by the first version of Stet, which kept only the headline. It stays
	// until its own edition is open again and makes it whole (see saved.upgrade).
	import type { Delta } from '$shared/edition.ts';
	import type { SavedItem } from '$lib/save/store.ts';
	import { dayMonth, plain, isVersionTitle } from '$lib/edition/format.ts';
	import { marks } from '$lib/marks/attach.ts';
	import DeltaLine from './DeltaLine.svelte';
	import Inline from './Inline.svelte';
	import SaveControl from './SaveControl.svelte';
	import SaveError from './SaveError.svelte';
	import ExternalMark from './ExternalMark.svelte';
	import Name from './Name.svelte';

	let { it }: { it: SavedItem } = $props();
	let failed = $state(false);
</script>

<article class="story story--legacy" aria-labelledby="{it.id}-h">
	{#if it.delta}
		<h2 class="delta" id="{it.id}-h" data-marks={it.id} {@attach marks()}><svg class="marks" aria-hidden="true"></svg><DeltaLine delta={it.delta as Delta} /></h2>
	{:else}
		<h2 class="delta" id="{it.id}-h">{#if isVersionTitle(it.title)}<code>{it.title}</code>{:else}<Inline text={it.title} />{/if}</h2>
	{/if}
	<div class="margin"><SaveControl item={it} name={plain(it.title)} bind:failed /></div>
	<SaveError {failed} />
	<p class="why">Saved before Stet kept whole stories, so only the headline is here. The full text is at the source.</p>
	<div class="notes">
		<p class="note-src"><a class="primary" href={it.url}><Name text={it.source} /><ExternalMark /></a></p>
		<p class="note nb">From No. {it.edition.number}, {dayMonth(it.edition.date)}</p>
	</div>
</article>
