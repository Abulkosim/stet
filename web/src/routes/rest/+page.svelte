<script lang="ts">
	/*
	 * The rest: the deeper layer of the edition, to browse after reading it.
	 *
	 * Who is here: the owner, in spare time after the edition, often on a phone, sometimes
	 * on a laptop, looking through what else came in: posts on X, videos, releases and
	 * repositories. They came to scan one kind at a time and either open the original or
	 * keep a row for later.
	 *
	 * The one thing to make easy: seeing at a glance what each row is, who published it and
	 * when, and reaching the original in one tap.
	 *
	 * 390: the running head (wordmark, the edition's date, Settings). The title and one line
	 * that says what this is; the contents, four links with their counts, 44px tall; the
	 * paste box. Then four sections in a fixed order, Threads, Videos, Changelogs,
	 * Repositories, each a heading with its count over a rule. A row is the cut item's
	 * shape: the title is the link to the original (three lines at most, the outbound mark
	 * kept), Save in the 52px margin, then one line in label type: what it is (in Threads,
	 * Post or Thread), who, when, how many, and its note, "Not transcribed" in second ink so
	 * it is read. A row that is part of a story ends with "In No. 1:" and the story's name,
	 * a link to it on Today. A section that lists fewer than it saw says how many more. The tab bar below.
	 *
	 * 1280: the reading column (640px) and the notes column (224px), as on Today. The title,
	 * the line and the contents in the column; the paste box in the notes column beside
	 * them. Rows keep title and line in the column; Save opens the notes column, and "In
	 * today's edition" sits under it as the editor's note. Section rules run across both.
	 *
	 * States: listed; a section empty (one plain line); more than listed; an edition made
	 * before the deeper layer; no edition yet; today's edition failed its checks (the last
	 * good one's rest, with a notice); an old edition; offline (the kept copy, with the
	 * notice); loading (the layout's line); not loaded (the error page, with Try again).
	 * Sending a link: sending, sent, already sent, not a public address (beside the field),
	 * no key on this device, writes off on the server, no connection.
	 */
	import '#lib/styles/forms.css';
	import '#lib/styles/rest.css';
	import RunningHead from '#lib/components/RunningHead.svelte';
	import RestItem from '#lib/components/RestItem.svelte';
	import SendLink from '#lib/components/SendLink.svelte';
	import Problems from '#lib/components/Problems.svelte';
	import { emptyLine, moreLine } from '#lib/rest/rest.ts';
	import { onMount } from 'svelte';
	import { offline } from '#lib/offline.svelte.ts';
	import { keyedHere, noteOwner } from '#lib/keyed.ts';
	import { dayMonth, dayMonthOf, longDate, windowHours, zonedTime, zoneOf } from '#lib/edition/format.ts';

	let { data } = $props();
	const ed = $derived(data.edition ? { number: data.edition.number, date: data.edition.date, timezone: data.edition.timezone } : null);
	const zone = $derived(zoneOf(data.edition));
	const hours = $derived(data.edition ? windowHours(data.edition.window) : 48);
	// a row that is part of a story names it, by its headline, when that story is in the edition shown
	const storyOf = (id: string | undefined) => (id ? data.edition?.stories.find((s) => s.id === id) : undefined);
	// a kept copy is fetched without the session: offline, the device's own note says whether it has the key (B)
	let keyed = $state(false);
	onMount(() => (keyed = keyedHere()));
	$effect(() => {
		if (!offline.snapshot) noteOwner(data.owner, data.servedAt);
	});
	const owner = $derived(offline.snapshot && data.owner !== 'off' ? (keyed ? 'ok' : 'none') : data.owner);
</script>

<svelte:head>
	<title>{data.edition ? `Stet, the rest of No. ${data.edition.number}, ${dayMonth(data.edition.date)}` : 'Stet, the rest'}</title>
	<meta name="description" content="Everything else Stet saw for the edition: posts, videos, releases and repositories, with the originals." />
</svelte:head>

<RunningHead date={data.edition?.date ?? null} current="rest" />
{#if !data.edition || !ed}
	<main id="content" class="state">
		{#if data.state === 'invalid'}
			<h1>Today's edition failed its checks.</h1>
			<p>Stet shows an edition only when every check passes, so this one and the rest of it are held back. There is no earlier edition here to show instead.</p>
			<p>What you saved is still here: <a href="/saved">Saved</a>.</p>
			{#if data.problems}<Problems {...data.problems} />{/if}
		{:else}
			<h1>No edition yet.</h1>
			<p>The rest lists what else an edition saw: posts, videos, releases and repositories. The first edition has not been made yet; it will be here when it is.</p>
		{/if}
	</main>
{:else}
	<main id="content" class="rest">
		<div class="rest-head">
			<h1>The rest</h1>
			<p class="rest-sub">{#if !data.sections}No.&nbsp;{ed.number}, {dayMonth(ed.date)}.{:else if data.sections.every((s) => !s.total)}Nothing else was seen for No.&nbsp;{ed.number}, {dayMonth(ed.date)}.{:else}More finds from No.&nbsp;{ed.number}.{/if}</p>
			{#if data.problems}
				<p class="notice">Today's edition failed its checks, so this is the rest of the last good one: <span class="nb">No. {ed.number}, {dayMonth(ed.date)}</span>.</p>
				<Problems {...data.problems} />
			{:else if data.state === 'stale'}
				<p class="notice">This is the rest of the edition of <span class="nb">{longDate(ed.date)}.</span> No newer one has been made since.</p>
			{/if}
			<!-- shown only when the service worker serves this page from the device (see service-worker/index.ts) -->
			<p class="notice notice--offline">No connection. Copy kept at <span class="nb">{zonedTime(data.servedAt, zone)}</span>{#if dayMonthOf(data.servedAt, zone) !== dayMonth(ed.date)}{' '}on <span class="nb">{dayMonthOf(data.servedAt, zone)}</span>{/if}.</p>
			{#if data.sections}
				<nav class="rest-toc" aria-label="Kinds">
					<ul>
						{#each data.sections as s (s.kind)}<li><a href="#{s.kind}"><span class="rest-toc-name">{s.name}</span><span class="vh">,</span><span class="rest-n">{s.total}</span></a></li>{/each}
					</ul>
				</nav>
			{/if}
			<!-- with the key, the send box, folded; without it, nothing here: Settings sets it up (E) -->
			{#if owner === 'ok'}<SendLink {owner} installation={data.installation} fold />{/if}
		</div>
		{#if !data.sections}
			<div class="rest-none">
				<p class="lead">This edition was made before The rest existed.</p>
				<p>From the next edition on, this page lists the posts, videos, releases and repositories each edition saw, beyond the stories it kept. Those are on <a href="/">Today</a>.</p>
			</div>
		{:else}
			{#each data.sections as s (s.kind)}
				<section class="rest-section" id={s.kind} aria-labelledby="{s.kind}-h">
					<h2 id="{s.kind}-h">{s.name}<span class="vh">,</span><span class="rest-n">{s.total}</span></h2>
					{#if s.items.length}
						<ol class="rest-list">
							{#each s.items as item (item.id)}
								<li><RestItem {item} kind={s.kind} edition={ed} story={storyOf(item.storyId)} /></li>
							{/each}
						</ol>
					{:else if !s.more}
						<p class="rest-empty">{emptyLine(s.kind, hours)}</p>
					{/if}
					{#if s.more}<p class="rest-more">{moreLine(s)}</p>{/if}
				</section>
			{/each}
		{/if}
	</main>
{/if}
