<script lang="ts">
	// Today's edition: the opener, the stories, the end; what was cut below it, closed.
	import type { Edition } from '$shared/edition.ts';
	import { onMount } from 'svelte';
	import { longDate, dayMonth, dayMonthOf, zonedTime, zoneOf } from '#lib/edition/format.ts';
	import { saved } from '#lib/save/saved.svelte.ts';
	import Opener from './Opener.svelte';
	import Story from './Story.svelte';
	import End from './End.svelte';
	import Problems from './Problems.svelte';

	let {
		edition,
		servedAt,
		stale = false,
		broken = null,
	}: {
		edition: Edition;
		servedAt: string;
		stale?: boolean;
		broken?: { problems: string[]; file: string } | null;
	} = $props();
	const zone = $derived(zoneOf(edition));
	const ed = $derived({ number: edition.number, date: edition.date, timezone: edition.timezone });

	// items saved by the first version kept only their headline: make them whole from this edition
	onMount(() => {
		saved.upgrade(edition);
	});
</script>

<main id="content" class="today">
	<Opener {edition}>
		{#if broken}
			<p class="notice">Today's edition failed its checks, so this is the last good one: <span class="nb">No. {edition.number}, {dayMonth(edition.date)}</span>.</p>
			<Problems {...broken} />
		{:else if stale}
			<p class="notice">This is the edition of {longDate(edition.date)}. No newer one has been made since.</p>
		{/if}
		<!-- shown only when the service worker serves this page from the device (see service-worker/index.ts) -->
		<p class="notice notice--offline">No connection. Copy kept at <span class="nb">{zonedTime(servedAt, zone)}</span>{#if dayMonthOf(servedAt, zone) !== dayMonth(edition.date)}{' '}on <span class="nb">{dayMonthOf(servedAt, zone)}</span>{/if}.</p>
	</Opener>
	<ol class="stories">
		{#each edition.stories as story, i (story.id)}
			<li><Story {story} edition={ed} lead={i === 0} /></li>
		{/each}
	</ol>
	<End {edition} />
</main>
