<script lang="ts">
	import RunningHead from '$lib/components/RunningHead.svelte';
	import Today from '$lib/components/Today.svelte';
	import Problems from '$lib/components/Problems.svelte';
	import Caret from '$lib/components/Caret.svelte';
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
	<main class="state">
		<h1>The new edition did not pass its checks.</h1>
		<p>Stet shows an edition only when every check passes, and there is no earlier one on this server to show instead.</p>
		<Problems problems={view.problems} file={view.file} />
		<p>Fix the cause and run <code class="nb">pnpm edition</code> again.</p>
	</main>
{:else}
	<main class="state">
		<h1>No edition yet<Caret /></h1>
		<p>Stet makes one edition a day from your sources. The first appears here once the pipeline has run.</p>
		<p>To make it now, run <code class="nb">pnpm edition</code> on the server.</p>
	</main>
{/if}
