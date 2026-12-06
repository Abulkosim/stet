<script lang="ts">
	// One row of The rest, read top to bottom in the full width of the column: the title,
	// the link to the original, whole (no row is cut short); for a release, the one line its
	// notes open with; when it is part of a story in today's edition, that story by its
	// headline; then one quiet line of what, who, when and how many, with Save at its end.
	// Titles, summaries and names are the sources' own words: set as text, never as HTML.
	// (Saved shows its rows with RestRow, as before.)
	import type { RestItem, RestKind } from '$shared/edition.ts';
	import type { SavedEdition } from '$lib/save/store.ts';
	import { rowMeta, restItem } from '$lib/rest/rest.ts';
	import { zoneOf, isVersionTitle } from '$lib/edition/format.ts';
	import Outbound from './Outbound.svelte';
	import ExternalMark from './ExternalMark.svelte';
	import SaveControl from './SaveControl.svelte';
	import SaveError from './SaveError.svelte';
	import Name from './Name.svelte';
	import '$lib/styles/rest-item.css';

	let { item, kind, edition, story }: { item: RestItem; kind: RestKind; edition: SavedEdition; story?: { id: string; headline: string } } = $props();
	const meta = $derived(rowMeta(item, kind, zoneOf(edition), edition.date));
	const saveAs = $derived(restItem(item, kind, edition));
	let failed = $state(false);
	// a post that opens with a web address: the address is set as code, which may break
	// anywhere when it is wider than the column (a title with backticks of its own is left as it is)
	const title = $derived(item.title.includes('`') ? item.title : item.title.replace(/https?:\/\/\S+/g, (u) => `\`${u}\``));
	const summary = $derived(item.summary?.trim() ?? '');
</script>

<article class="ri" aria-labelledby="ri-{item.id}">
	<h3 class="ri-title" id="ri-{item.id}"><a href={item.url}>{#if isVersionTitle(item.title)}<span class="tail"><code>{item.title}</code><ExternalMark /></span>{:else}<Outbound text={title} />{/if}</a></h3>
	{#if summary}<p class="ri-summary">{summary}</p>{/if}
	{#if story}<p class="ri-story"><a href="/#{story.id}">In today's edition: <span class="ri-story-h">{story.headline}</span></a></p>{/if}
	<div class="ri-foot">
		<p class="ri-meta">{#if meta.what}<span>{meta.what}</span>{' '}{/if}{#if meta.who}<span><Name text={meta.who} /></span>{' '}{/if}{#if meta.when}<span class="nb">{meta.when}</span>{' '}{/if}{#if meta.count}<span>{meta.count}</span>{' '}{/if}{#if meta.note}<span class="ri-note">{meta.note}</span>{/if}</p>
		<SaveControl item={saveAs} name={item.title} bind:failed />
	</div>
	<SaveError {failed} />
</article>
