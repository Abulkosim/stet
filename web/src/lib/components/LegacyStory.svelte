<script lang="ts">
	// A story saved by the first version of Stet, which kept only the headline. It stays
	// until its own edition is open again and makes it whole (see saved.upgrade).
	import type { Delta } from '$shared/edition.ts';
	import type { SavedItem } from '$lib/save/store.ts';
	import { dayMonth, plain, isVersionTitle } from '$lib/edition/format.ts';
	import { marks } from '$lib/marks/attach.ts';
	import DeltaLine from './DeltaLine.svelte';
	import { deltaParts, spoken } from '$lib/edition/delta.ts';
	import Inline from './Inline.svelte';
	import SaveControl from './SaveControl.svelte';
	import SaveError from './SaveError.svelte';
	import Name from './Name.svelte';

	let { it, damaged = false }: { it: SavedItem; damaged?: boolean } = $props();
	let failed = $state(false);
	// the first version kept the delta as it was then: show it only if it is whole
	const delta = $derived.by(() => {
		const d = it.delta as Delta | undefined;
		const ok = !!d && ['changed', 'added', 'removed', 'stands'].includes(d.kind) && Array.isArray(d.segments) && d.segments.length > 0 && d.segments.every((g) => ['text', 'del', 'ins', 'keep'].includes(g?.t) && typeof g.s === 'string');
		return ok ? d : null;
	});
	const title = $derived(typeof it.title === 'string' ? it.title : '');
</script>

<article class="story story--legacy" aria-labelledby="{it.id}-h">
	{#if delta}
		<h2 class="delta" id="{it.id}-h" aria-label={spoken(deltaParts(delta))} data-marks={it.id} {@attach marks()}><svg class="marks" aria-hidden="true"></svg><DeltaLine {delta} /></h2>
	{:else}
		<h2 class="delta" id="{it.id}-h">{#if isVersionTitle(title)}<code>{title}</code>{:else}<Inline text={title} />{/if}</h2>
	{/if}
	<div class="margin"><SaveControl item={it} name={plain(title)} bind:failed /></div>
	<SaveError {failed} />
	<p class="why">{#if damaged}The copy on this device could not be read back whole, so only the headline is here. The full text is at the source.{:else}Saved before Stet kept whole stories, so only the headline is here. The full text is at the source.{/if}</p>
	<div class="notes">
		<p class="note-src"><a class="primary" href={it.url} aria-label={it.source}><Name text={it.source} out /></a></p>
		<p class="note note-from">From&nbsp;No.&nbsp;{it.edition.number}, {dayMonth(it.edition.date).replace(' ', '\u00A0')}</p>
	</div>
</article>
