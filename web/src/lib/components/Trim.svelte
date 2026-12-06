<script lang="ts">
	// One item that was cut: its title (a link to the original), the reason, the source.
	// The dele beside it is the editor's mark, not a control; saving reads "Save". Rows
	// listed under a shared reason carry no dele of their own: the reason's heading has it.
	// The title is cut off at two lines in the edition, never on Saved (app.css); its link
	// reaches past the words to a 44px target (.trim-link).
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
	import DeleMark from './DeleMark.svelte';

	let { trim, edition, from = false, reason = true, mark = true }: { trim: Trim; edition: SavedEdition; from?: boolean; reason?: boolean; mark?: boolean } = $props();
	const item = $derived(trimItem(trim, edition));
	let failed = $state(false);
</script>

<article class="trim" aria-label="Cut: {plain(trim.title)}{reason ? '' : `, ${trim.why}`}">
	{#if mark}<DeleMark />{/if}
	<p class="trim-head"><a class="trim-link" href={trim.url}><span class="trim-title" {@attach outbound()}>{#if isVersionTitle(trim.title)}<span class="tail"><code>{trim.title}</code><ExternalMark /></span>{:else}<Outbound text={trim.title} />{/if}<ExternalMark cut /></span></a></p>
	<div class="margin"><SaveControl {item} name={plain(trim.title)} bind:failed /></div>
	<SaveError {failed} />
	{#if reason}<p class="trim-why">{trim.why}</p>{/if}
	<p class="trim-src"><Name text={trim.source} />{#if from}<span class="trim-from">Cut&nbsp;from&nbsp;No.&nbsp;{edition.number}, {dayMonth(edition.date).replace(' ', '\u00A0')}</span>{/if}</p>
</article>
