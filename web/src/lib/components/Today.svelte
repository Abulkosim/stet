<script lang="ts">
	// Today's edition: the opener, the stories, the end, what was cut.
	import type { Edition } from '$shared/edition.ts';
	import { longDate, utcTime, dayMonthOf } from '$lib/edition/format.ts';
	import Opener from './Opener.svelte';
	import Story from './Story.svelte';
	import End from './End.svelte';
	import Cut from './Cut.svelte';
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
</script>

<main id="today">
	<Opener {edition}>
		{#if broken}
			<p class="notice">The newest edition file failed its checks, so this is the last good one, from {longDate(edition.date)}.</p>
			<Problems {...broken} />
		{:else if stale}
			<p class="notice">This is the edition of {longDate(edition.date)}. No newer one has been made since.</p>
		{/if}
		<!-- shown only when the service worker serves this page from the device (see service-worker.ts) -->
		<p class="notice notice--offline">No connection. This is the copy saved on this device at {utcTime(servedAt)} on {dayMonthOf(servedAt)}.</p>
	</Opener>
	<ol class="stories">
		{#each edition.stories as story, i (story.id)}
			<Story {story} {edition} lead={i === 0} />
		{/each}
	</ol>
	<End cut={edition.counts.cut} />
	{#if edition.trims.length || edition.noise.length}<Cut {edition} />{/if}
</main>
