<script lang="ts">
	// One story: the delta line, why it matters, the editor's notes (where it came from and
	// how much of it was read), and the rest behind one disclosure that opens downward.
	import type { Story } from '$shared/edition.ts';
	import type { SavedEdition } from '#lib/save/store.ts';
	import { storyItem } from '#lib/save/store.ts';
	import { deltaText } from '$shared/edition.ts';
	import { splitWhy, evidenceLine, dayMonthOf, dayMonth, plural, plain, zoneOf, discussionOf } from '#lib/edition/format.ts';
	import { marks } from '#lib/marks/attach.ts';
	import DeltaLine from './DeltaLine.svelte';
	import { deltaParts, spoken } from '#lib/edition/delta.ts';
	import Inline from './Inline.svelte';
	import SaveControl from './SaveControl.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import SaveError from './SaveError.svelte';
	import Name from './Name.svelte';

	let {
		story,
		edition,
		lead = false,
		from = false,
	}: { story: Story; edition: SavedEdition; lead?: boolean; from?: boolean } = $props();
	const why = $derived(splitWhy(story.why));
	const zone = $derived(zoneOf(edition));
	const item = $derived(storyItem(story, edition));
	const name = $derived(plain(deltaText(story.delta)));
	// what a screen reader hears for the headline: the labels and both states, words apart
	const heard = $derived(spoken(deltaParts(story.delta)));
	// a saved story was checked when it was saved, by the validator of that day: read its
	// optional parts defensively
	const discussion = $derived(discussionOf(story.discussion));
	// the disclosure says how many sources it lists: the primary, the others, the discussion
	const sources = $derived(1 + story.alsoIn.length + (discussion ? 1 : 0));
	let failed = $state(false);
	let details: HTMLDetailsElement;

	const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

	/** The bottom of what the reader can see: above the fixed navigation on a phone. */
	function visibleBottom(): number {
		const nav = document.querySelector('.tabs--foot');
		const r = nav?.getBoundingClientRect();
		return r && getComputedStyle(nav!).position === 'fixed' ? r.top : innerHeight;
	}

	// The body opens below the control and nothing above it changes. When the control sits
	// low on the screen, the page scrolls just enough to show the start of what opened,
	// and never so far that the control itself leaves the screen.
	function reveal() {
		const body = details.querySelector<HTMLElement>('.more-body');
		const summary = details.querySelector('summary');
		if (!body || !summary) return;
		const b = body.getBoundingClientRect();
		const want = Math.min(b.height, 168);
		const short = b.top + want - (visibleBottom() - 8);
		if (short <= 0) return;
		const room = summary.getBoundingClientRect().top - 16;
		const by = Math.min(short, Math.max(0, room));
		if (by > 0) scrollBy({ top: by, behavior: reduced() ? 'instant' : 'smooth' });
	}

	function close(after?: () => void) {
		if (reduced()) {
			details.open = false;
			after?.();
			return;
		}
		details.classList.add('closing');
		setTimeout(() => {
			details.classList.remove('closing');
			details.open = false;
			after?.();
		}, 150);
	}

	// Collapse eases out too: let the body fade before the section closes.
	function summaryClick(e: MouseEvent) {
		if (!details.open) return;
		e.preventDefault();
		close();
	}

	function closeFromEnd() {
		close(() => {
			const s = details.querySelector('summary')!;
			s.focus({ preventScroll: true });
			s.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'instant' : 'smooth' });
		});
	}
</script>

<article class={['story', { 'story--lead': lead }]} id={story.id} aria-labelledby="{story.id}-h">
	<!-- named with the sentence as written: a space that ends a line before an insert, or
	     sits beside a hidden label, is dropped from the accessibility tree (review 3, R3) -->
	<h2 class="delta" id="{story.id}-h" aria-label={heard} data-marks={story.id} {@attach marks()}><svg class="marks" aria-hidden="true"></svg><DeltaLine delta={story.delta} /></h2>
	<div class="margin"><SaveControl {item} {name} bind:failed /></div>
	<SaveError {failed} />
	<p class="why"><Inline text={why.lead} /></p>
	<div class="notes">
		<p class="note-src"><a class="primary" href={story.primary.url} aria-label="{story.primary.name}, the primary source"><Name text={story.primary.name} out /></a></p>
		<p class="note"><span>{story.topic}</span> <span class="evidence">{evidenceLine(story.evidence)}</span></p>
		{#if from}<p class="note note-from">From&nbsp;No.&nbsp;{edition.number}, {dayMonth(edition.date).replace(' ', '\u00A0')}</p>{/if}
	</div>
	<details class="more" bind:this={details} ontoggle={() => details.open && reveal()}>
		<summary onclick={summaryClick}><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>{sources === 1 ? 'Details and source' : `Details and ${plural(sources, 'source', 'sources')}`}</span></summary>
		<div class="more-body">
			{#if why.rest}<p class="why-rest"><Inline text={why.rest} /></p>{/if}
			<h3>What changed</h3>
			<p><Inline text={story.whatChanged} /></p>
			{#if story.details.length}
				<ul class="facts">
					{#each story.details as d}<li><Inline text={d} /></li>{/each}
				</ul>
			{/if}
			{#if story.quote}
				<blockquote>
					<p>“<Inline text={story.quote.text} />”</p>
					<footer>{story.quote.source}</footer>
				</blockquote>
			{/if}
			<h3>Sources</h3>
			<ul class="sources">
				<li><a href={story.primary.url} aria-label={story.primary.name}><Name text={story.primary.name} out /></a><span>Primary source{#if story.primary.published}, {dayMonthOf(story.primary.published, zone)}{/if}. {evidenceLine(story.evidence)}.</span></li>
				{#each story.alsoIn as s}<li><a href={s.url} aria-label={s.name}><Name text={s.name} out /></a>{#if s.note}<span>{s.note}</span>{/if}</li>{/each}
				{#if discussion}<li><a href={discussion.url} aria-label="Hacker News"><Name text="Hacker News" out /></a><span>{discussion.line}</span></li>{/if}
			</ul>
			<Button variant="bare" class="more-close" onclick={closeFromEnd}><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 6h9" /></svg><span>Close details</span></Button>
		</div>
	</details>
</article>
