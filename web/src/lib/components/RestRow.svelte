<script lang="ts">
	// One row of the rest: its title as the link to the original (one tap away), then what
	// it is, who published it and when, its note ("Not transcribed" in plain sight), and,
	// when it is part of a story in the edition, a link to that story on Today. Save sits in
	// the margin, as on a cut item; on a wide screen it opens the notes column, with the
	// link to the story under it. On Saved the title is whole and the row says where it
	// came from. Titles and names are the sources' own words: set as text, never as HTML.
	import type { RestItem, RestKind } from '$shared/edition.ts';
	import type { SavedEdition } from '$lib/save/store.ts';
	import { rowMeta, restItem } from '$lib/rest/rest.ts';
	import { zoneOf, dayMonth, isVersionTitle } from '$lib/edition/format.ts';
	import { outbound } from '$lib/marks/attach.ts';
	import Outbound from './Outbound.svelte';
	import ExternalMark from './ExternalMark.svelte';
	import SaveControl from './SaveControl.svelte';
	import SaveError from './SaveError.svelte';
	import Name from './Name.svelte';
	import '$lib/styles/rest-row.css';

	let { item, kind, edition, from = false, inEdition = true }: { item: RestItem; kind: RestKind; edition: SavedEdition; from?: boolean; inEdition?: boolean } = $props();
	const meta = $derived(rowMeta(item, kind, zoneOf(edition), edition.date));
	const saveAs = $derived(restItem(item, kind, edition));
	let failed = $state(false);
	// a post that opens with a web address: the address is set as code, which may break
	// anywhere when it is wider than the column (a title with backticks of its own is left as it is)
	const title = $derived(item.title.includes('`') ? item.title : item.title.replace(/https?:\/\/\S+/g, (u) => `\`${u}\``));
</script>

<article class="trim rest-row" aria-label={item.title}>
	<p class="trim-head"><a class="trim-link" href={item.url}><span class="trim-title" {@attach outbound()}>{#if isVersionTitle(item.title)}<span class="tail"><code>{item.title}</code><ExternalMark /></span>{:else}<Outbound text={title} />{/if}<ExternalMark cut /></span></a></p>
	<div class="margin"><SaveControl item={saveAs} name={item.title} bind:failed /></div>
	<SaveError {failed} />
	<p class="trim-src rest-meta">{#if meta.what}<span>{meta.what}</span>{' '}{/if}<span><Name text={meta.who} /></span>{#if meta.when}{' '}<span class="nb">{meta.when}</span>{/if}{#if meta.count}{' '}<span class="nb">{meta.count}</span>{/if}{#if meta.note}{' '}<span class="rest-note">{meta.note}</span>{/if}{#if from}{' '}<span class="trim-from">From&nbsp;the&nbsp;rest&nbsp;of&nbsp;No.&nbsp;{edition.number}, {dayMonth(edition.date).replace(' ', ' ')}</span>{/if}</p>
	{#if item.storyId && inEdition && !from}<p class="rest-story"><a href="/#{item.storyId}">In today's edition</a></p>{/if}
</article>
