<script lang="ts">
	import type { Edition, Story } from '$shared/edition.ts';
	import { splitWhy, evidenceLine, dayMonthOf } from '$lib/edition/format.ts';
	import { marks } from '$lib/marks/attach.ts';
	import DeltaLine from './DeltaLine.svelte';
	import Inline from './Inline.svelte';
	import SaveControl from './SaveControl.svelte';

	let { story, edition, lead = false }: { story: Story; edition: Edition; lead?: boolean } = $props();
	const why = $derived(splitWhy(story.why));
	const item = $derived({
		id: story.id,
		kind: 'story' as const,
		edition: { number: edition.number, date: edition.date },
		title: story.headline,
		delta: story.delta,
		source: story.primary.name,
		url: story.primary.url,
	});

	// Collapse eases out too: let the body fade before the section closes.
	function summaryClick(e: MouseEvent) {
		const details = (e.currentTarget as HTMLElement).parentElement as HTMLDetailsElement;
		if (!details.open || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		e.preventDefault();
		details.classList.add('closing');
		setTimeout(() => {
			details.classList.remove('closing');
			details.open = false;
		}, 150);
	}
</script>

<li class="story" class:story--lead={lead} id={story.id}>
	<article aria-labelledby="{story.id}-h">
		<h2 class="delta" id="{story.id}-h" data-marks {@attach marks({ key: story.id })}><svg class="marks" aria-hidden="true"></svg><DeltaLine delta={story.delta} /></h2>
		<div class="margin"><SaveControl {item} /></div>
		<p class="why"><Inline text={why.lead} />{#if why.rest}{' '}<span class="why-rest"><Inline text={why.rest} /></span>{/if}</p>
		<p class="byline">
			<span class="src"><a href={story.primary.url}>{story.primary.name}</a>{#if story.alsoIn.length}{' '}and {story.alsoIn.length} more{/if}</span>
			<span class="meta"><span>{story.topic}</span> <span>{evidenceLine(story.evidence)}</span></span>
		</p>
		<details class="more">
			<summary onclick={summaryClick}><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>Details and sources</span></summary>
			<div class="more-body">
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
					<li><a href={story.primary.url}>{story.primary.name}</a><span>primary source{#if story.primary.published}, {dayMonthOf(story.primary.published)}{/if}{#if story.evidence !== 'full'}; {evidenceLine(story.evidence).toLowerCase()}{/if}</span></li>
					{#each story.alsoIn as s}<li><a href={s.url}>{s.name}</a>{#if s.note}<span>{s.note}</span>{/if}</li>{/each}
					{#if story.discussion}<li><a href={story.discussion.url}>Hacker News</a><span>{story.discussion.points.toLocaleString('en-GB')} points, {story.discussion.comments.toLocaleString('en-GB')} comments</span></li>{/if}
				</ul>
			</div>
		</details>
	</article>
</li>
