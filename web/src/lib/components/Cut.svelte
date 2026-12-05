<script lang="ts">
	import type { Edition } from '$shared/edition.ts';
	import { plural, isVersionTitle } from '$lib/edition/format.ts';
	import Inline from './Inline.svelte';
	import SaveControl from './SaveControl.svelte';

	let { edition }: { edition: Edition } = $props();
	const intro = $derived.by(() => {
		const t = edition.trims.length;
		const r = edition.counts.routine;
		const a = t ? `${plural(t, 'item', 'items')} with the reason each was cut` : '';
		const b = r ? `${plural(r, 'routine release', 'routine releases')}, counted` : '';
		return [a, b].filter(Boolean).join(', then ') + '.';
	});
</script>

<section class="cut" aria-labelledby="cut-h">
	<h2 id="cut-h">What was cut</h2>
	<p class="cut-intro">{intro}{#if edition.trims.length}{' '}Tap the mark beside any of them to save it.{/if}</p>
	{#if edition.trims.length}
		<ol class="trims">
			{#each edition.trims as t (t.id)}
				<li class="trim">
					<p class="trim-title"><a href={t.url}>{#if isVersionTitle(t.title)}<code>{t.title}</code>{:else}<Inline text={t.title} />{/if}</a></p>
					<div class="margin"><SaveControl trim item={{ id: t.id, kind: 'trim', edition: { number: edition.number, date: edition.date }, title: t.title, why: t.why, source: t.source, url: t.url }} /></div>
					<p class="trim-why">{t.why}</p>
					<p class="trim-src">{t.source}</p>
				</li>
			{/each}
		</ol>
	{/if}
	{#if edition.noise.length}
		<h3 class="noise-h">Routine releases, by count</h3>
		<table class="noise">
			<tbody>
				{#each edition.noise as n}<tr><th scope="row">{n.label}</th><td>{n.count.toLocaleString('en-GB')}{#if n.atLeast}+<span class="vh"> or more</span>{/if}</td></tr>{/each}
			</tbody>
			<tfoot><tr><th scope="row">All routine releases</th><td>{edition.counts.routine.toLocaleString('en-GB')}</td></tr></tfoot>
		</table>
	{/if}
</section>
