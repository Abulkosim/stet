<script lang="ts">
	// The masthead as the first edit: the items seen are struck, the stories kept inserted.
	// The only marks that describe the editing rather than the news, and the only motion on
	// load: on a reader's first look at an edition the pencil draws them (see $lib/marks).
	import type { Edition } from '$shared/edition.ts';
	import type { Snippet } from 'svelte';
	import { plural, windowHours, zonedTime, zoneOf } from '$lib/edition/format.ts';
	import { marks } from '$lib/marks/attach.ts';

	let { edition, children }: { edition: Edition; children?: Snippet } = $props();
	const c = $derived(edition.counts);
	const hours = $derived(windowHours(edition.window));
	// every item seen was kept: there is no edit to show, so the opener says so plainly
	const whole = $derived(c.itemsSeen === c.kept);
	// its name as written, words apart (a space beside a hidden label is lost otherwise)
	const heard = $derived(
		`Edition No. ${edition.number}. From ${plural(c.sourcesRead, 'source', 'sources')}, ` +
			(whole ? `${plural(c.kept, 'story', 'stories')}. Nothing was cut.` : `was: ${plural(c.itemsSeen, 'item', 'items')} now: ${plural(c.kept, 'story', 'stories')}.`),
	);
</script>

<section class="opener" aria-labelledby="opener-h">
	<h1 class="tally" id="opener-h" aria-label={heard} data-marks="opener-{edition.number}" data-draw-on="{edition.number}/{edition.date}" {@attach marks()}><svg class="marks" aria-hidden="true"></svg><span class="vh">Edition No. {edition.number}.{' '}</span>From {plural(c.sourcesRead, 'source', 'sources')},<br />{#if whole}{' '}{plural(c.kept, 'story', 'stories')}. Nothing was cut.{:else}{' '}<del data-mark="strike" class="spaced"><span class="vh">was:{' '}</span>{plural(c.itemsSeen, 'item', 'items')}</del><br /> <ins data-mark="caret"><span class="vh">now:{' '}</span>{plural(c.kept, 'story', 'stories')}</ins>.{/if}</h1>
	<!-- the news cutoff; offline it is labelled plainly beside the time the copy was kept (Today.svelte) -->
	<p class="edition-line"><span>No. {edition.number}</span> <span><span class="online-only">News from the {plural(hours, 'hour', 'hours')} to{' '}</span><span class="offline-only">News up to{' '}</span><span class="nb">{zonedTime(edition.window.to, zoneOf(edition))}</span></span></p>
	{@render children?.()}
</section>
