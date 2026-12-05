<script lang="ts">
	// The masthead as the first edit: the items seen are struck, the stories kept inserted.
	// The only marks that describe the editing rather than the news, and the only motion on load.
	import type { Edition } from '$shared/edition.ts';
	import type { Snippet } from 'svelte';
	import { plural, windowLine } from '$lib/edition/format.ts';
	import { marks, firstLook } from '$lib/marks/attach.ts';

	let { edition, children }: { edition: Edition; children?: Snippet } = $props();
	const c = $derived(edition.counts);
</script>

<section class="opener" aria-labelledby="opener-h">
	<h1 class="tally" id="opener-h" data-marks {@attach marks({ key: `opener-${edition.number}`, animate: () => firstLook(edition) })}><svg class="marks" aria-hidden="true"></svg><span class="vh">Edition No. {edition.number}. </span>From {plural(c.sourcesRead, 'source', 'sources')},<br /> <del data-mark="strike"><span class="vh">was: </span>{plural(c.itemsSeen, 'item', 'items')}</del><br /> <ins data-mark="caret"><span class="vh">now: </span>{plural(c.kept, 'story', 'stories')}</ins>.</h1>
	<p class="edition-line"><span>No. {edition.number}</span> <span>{windowLine(edition.window)}</span></p>
	{@render children?.()}
</section>
