<script lang="ts">
	// What was cut: deleted matter, below the end of the edition, closed until asked for.
	// The items with their reasons, then the routine releases as counts that add up.
	import type { Edition } from '$shared/edition.ts';
	import { plural } from '$lib/edition/format.ts';
	import Trim from './Trim.svelte';

	let { edition }: { edition: Edition } = $props();
	const c = $derived(edition.counts);
	const t = $derived(edition.trims.length);
	const sum = $derived(edition.noise.reduce((s, n) => s + n.count, 0));
	const capped = $derived(edition.noise.filter((n) => n.atLeast));
	const intro = $derived.by(() => {
		const a = t ? `${plural(t, 'item', 'items')} with the reason each was cut` : '';
		const b = c.routine ? `${plural(c.routine, 'routine release', 'routine releases')}, counted` : '';
		return [a, b].filter(Boolean).join(', and ') + '.';
	});
	const ed = $derived({ number: edition.number, date: edition.date, timezone: edition.timezone });

	const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
	let details: HTMLDetailsElement;
	function summaryClick(e: MouseEvent) {
		if (!details.open || reduced()) return;
		e.preventDefault();
		details.classList.add('closing');
		setTimeout(() => {
			details.classList.remove('closing');
			details.open = false;
		}, 150);
	}
</script>

<details class="cut" id="cut" bind:this={details}>
	<summary onclick={summaryClick}><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>{plural(c.cut, 'item was', 'items were')} cut to make it</span></summary>
	<div class="cut-body">
		<p class="cut-intro">{intro}</p>
		{#if t}
			<ol class="trims">
				{#each edition.trims as trim (trim.id)}<li><Trim {trim} edition={ed} /></li>{/each}
			</ol>
		{/if}
		{#if edition.noise.length}
			<h3 class="noise-h">Routine releases, counted</h3>
			<table class="noise">
				<tbody>
					{#each edition.noise as n}<tr><th scope="row">{n.label}</th><td>{n.count.toLocaleString('en-GB')}</td></tr>{/each}
				</tbody>
				<tfoot><tr><th scope="row">{sum === c.routine ? 'Together' : 'All routine releases'}</th><td>{c.routine.toLocaleString('en-GB')}</td></tr></tfoot>
			</table>
			{#if capped.length}<p class="noise-note">{capped.map((n) => n.label).join(', ')}: the feed lists at most {capped.map((n) => n.count).join(', ')}, so there may have been more.</p>{/if}
		{/if}
	</div>
</details>
