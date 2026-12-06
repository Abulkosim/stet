<script lang="ts">
	import RunningHead from '$lib/components/RunningHead.svelte';
	import Today from '$lib/components/Today.svelte';
	import Problems from '$lib/components/Problems.svelte';
	import { longDate } from '$lib/edition/format.ts';
	let { data } = $props();
	const view = $derived(data.view);
	const edition = $derived(view.state === 'ok' || view.state === 'stale' ? view.edition : view.state === 'invalid' ? view.fallback : null);
</script>

<svelte:head>
	<title>{edition ? `Stet, No. ${edition.number}, ${longDate(edition.date)}` : 'Stet'}</title>
	<meta name="description" content="Today's edition: what changed for people who build with AI, with the primary sources." />
</svelte:head>

<RunningHead date={edition?.date ?? null} current="today" />
{#if edition}
	<Today {edition} servedAt={view.servedAt} stale={view.state === 'stale'} broken={view.state === 'invalid' ? { problems: view.problems, file: view.file } : null} />
{:else if view.state === 'invalid'}
	<main id="content" class="state">
		<h1>Today's edition failed its checks.</h1>
		<p>Stet shows an edition only when every check passes, so this one is held back. There is no earlier edition here to show instead.</p>
		<p>What you saved is still here: <a href="/saved">Saved</a>.</p>
		<Problems problems={view.problems} file={view.file} />
	</main>
{:else}
	<main id="content" class="state">
		<h1>No edition yet.</h1>
		<p>Stet makes one edition a day from your sources. The first one has not been made yet; it will be here when it is.</p>
	</main>
{/if}
