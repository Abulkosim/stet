<script lang="ts">
	// One item that was cut: its title (a link to the original), the reason, the source.
	// The dele beside it is the editor's mark, not a control; saving reads "Save".
	import type { Trim } from '$shared/edition.ts';
	import type { SavedEdition } from '$lib/save/store.ts';
	import { trimItem } from '$lib/save/store.ts';
	import { isVersionTitle, plain, dayMonth } from '$lib/edition/format.ts';
	import Outbound from './Outbound.svelte';
	import { outbound } from '$lib/marks/attach.ts';
	import SaveControl from './SaveControl.svelte';
	import SaveError from './SaveError.svelte';
	import ExternalMark from './ExternalMark.svelte';
	import Name from './Name.svelte';

	let { trim, edition, from = false, reason = true }: { trim: Trim; edition: SavedEdition; from?: boolean; reason?: boolean } = $props();
	const item = $derived(trimItem(trim, edition));
	let failed = $state(false);
</script>

<article class="trim" aria-label="Cut: {plain(trim.title)}{reason ? '' : `, ${trim.why}`}">
	<svg class="dele-mark" viewBox="0 0 28 28" aria-hidden="true"><path d="M16.9 16.2C15.8 13.5 9.6 14.4 9.5 18.6C9.3 22.9 15.2 23.7 17.3 19.9C19.6 16.2 19.9 9.1 17.6 5.6C16.2 3.7 12.9 4.3 12.5 7.0" /></svg>
	<p class="trim-title" {@attach outbound()}><a href={trim.url}>{#if isVersionTitle(trim.title)}<span class="tail"><code>{trim.title}</code><ExternalMark /></span>{:else}<Outbound text={trim.title} />{/if}<ExternalMark cut /></a></p>
	<div class="margin"><SaveControl {item} name={plain(trim.title)} bind:failed /></div>
	<SaveError {failed} />
	{#if reason}<p class="trim-why">{trim.why}</p>{/if}
	<p class="trim-src"><Name text={trim.source} />{#if from}<span class="nb">Cut from No. {edition.number}, {dayMonth(edition.date)}</span>{/if}</p>
</article>
