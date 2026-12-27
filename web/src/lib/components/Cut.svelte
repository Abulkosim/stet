<script lang="ts">
	// What was cut: deleted matter, below the end of the edition, closed until asked for.
	// First the opener's item count, accounted for in short lines; then the items with their
	// reasons (a reason three or more share is said once, over its titles, with the
	// deletion sign on it; a reason shared by more than eight shows five, then "Show N
	// more"); then the routine releases as counts that add up.
	import type { Edition } from '$shared/edition.ts';
	import { onMount, tick } from 'svelte';
	import { plural, accountLines, groupTrims, SHOW_ALL_UP_TO, SHOW_FIRST } from '#lib/edition/format.ts';
	import Trim from './Trim.svelte';
	import DeleMark from './DeleMark.svelte';
	import Name from './Name.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';

	let { edition }: { edition: Edition } = $props();
	const c = $derived(edition.counts);
	const t = $derived(edition.trims.length);
	const sum = $derived(edition.noise.reduce((s, n) => s + n.count, 0));
	const capped = $derived(edition.noise.filter((n) => n.atLeast));
	// the opener's item count, accounted for: a number and its noun to a line
	const account = $derived(accountLines(c, t));
	// rows that share a reason with two or more others are listed under it, so the reason
	// is read once; the rest keep their own reason, in the order the edition gives
	const blocks = $derived(groupTrims(edition.trims));
	const ed = $derived({ number: edition.number, date: edition.date, timezone: edition.timezone });

	// Long groups shown whole, while this page lives. The rows behind the button are not in
	// the page the server sends: they are made when the reader asks for them.
	let whole = $state<Record<string, boolean>>({});
	const shown = (key: string, n: number) => whole[key] || n <= SHOW_ALL_UP_TO;
	async function showAll(e: MouseEvent, key: string) {
		const group = (e.currentTarget as HTMLElement).closest('.trim-group');
		whole[key] = true;
		await tick();
		// the button is gone: the reader goes on from the first row it showed. Nothing above
		// moves: the row's 44px target may overhang the screen's edge, so focus never scrolls,
		// and the page scrolls only when the row is wholly off screen (app-6, C)
		const row = group?.querySelectorAll<HTMLElement>('.trim-link')[SHOW_FIRST];
		if (!row) return;
		row.focus({ preventScroll: true });
		const r = row.getBoundingClientRect();
		if (r.bottom <= 0 || r.top >= innerHeight) row.scrollIntoView({ block: 'nearest' });
	}

	const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

	// A link to one cut item (#trim-<id>, from a sent link's place in Settings): the list is
	// opened, and the item's group shown whole if it is behind "Show more", then the item is
	// brought into view, marked for a moment, and given focus.
	async function seek() {
		const m = /^#trim-(.+)$/.exec(location.hash);
		if (!m) return;
		const id = decodeURIComponent(m[1]);
		const b = blocks.find((x) => x.trims.some((tr) => tr.id === id));
		if (!b) return;
		details.open = true;
		whole[b.key] = true;
		await tick();
		const el = document.getElementById(`trim-${id}`);
		if (!el) return;
		el.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
		el.classList.add('found');
		el.querySelector<HTMLElement>('.trim-link')?.focus({ preventScroll: true });
		setTimeout(() => el.classList.remove('found'), 2400);
	}
	onMount(() => {
		void seek();
		addEventListener('hashchange', seek);
		return () => removeEventListener('hashchange', seek);
	});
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
		<p class="cut-intro">{account.total} in all:</p>
		<ul class="account">
			{#each account.lines as line}<li>{line}</li>{/each}
		</ul>
		{#if t}
			<ol class="trims">
				{#each blocks as b (b.key)}
					{#if b.trims.length > 1}
						{const all = $derived(shown(b.key, b.trims.length))}
						<li class="trim-group">
							<h3 class="group-why"><DeleMark /><span>{b.why}</span> <span class="group-n">{b.trims.length}</span></h3>
							<ol>
								{#each all ? b.trims : b.trims.slice(0, SHOW_FIRST) as trim (trim.id)}<li id="trim-{trim.id}"><Trim {trim} edition={ed} reason={false} mark={false} /></li>{/each}
							</ol>
							{#if !all}<Button variant="bare" class="show-more" onclick={(e) => showAll(e, b.key)}>Show {b.trims.length - SHOW_FIRST}&nbsp;more</Button>{/if}
						</li>
					{:else}
						<li id="trim-{b.trims[0].id}"><Trim trim={b.trims[0]} edition={ed} /></li>
					{/if}
				{/each}
			</ol>
		{/if}
		{#if edition.noise.length}
			<h3 class="noise-h">Routine releases, counted</h3>
			<table class="noise">
				<tbody>
					{#each edition.noise as n}<tr><th scope="row"><Name text={n.label} /></th><td>{n.count.toLocaleString('en-GB')}</td></tr>{/each}
				</tbody>
				<tfoot><tr><th scope="row">{sum === c.routine ? 'Together' : 'All routine releases'}</th><td>{c.routine.toLocaleString('en-GB')}</td></tr></tfoot>
			</table>
			{#if capped.length}<p class="noise-note">{capped.map((n) => n.label).join(', ')}: the feed lists at most {capped.map((n) => n.count).join(', ')}, so there may have been more.</p>{/if}
		{/if}
	</div>
</details>
