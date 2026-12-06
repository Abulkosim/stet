<script lang="ts">
	// The end of the edition: the journalist's end sign, then one line that says how much
	// was cut and opens it. What was cut stays closed until the reader asks for it.
	import type { Edition } from '$shared/edition.ts';
	import { plural } from '$lib/edition/format.ts';
	import Cut from './Cut.svelte';

	let { edition }: { edition: Edition } = $props();
	const cut = $derived(edition.counts.cut);
	const hasList = $derived(edition.trims.length > 0 || edition.noise.length > 0);
</script>

<section class="end" aria-labelledby="end-h">
	<h2 class="vh" id="end-h">End of the edition</h2>
	<svg class="endmark" viewBox="0 0 128 52" aria-hidden="true">
		<path d="M9.5 27.6c6.6-.7 13.4-.9 21.2-1.2" />
		<path d="M45.2 15.1c3.3-5.2 13.5-5.8 14.8.4.9 4.6-3.6 7.7-9.4 8.7 6.1-.7 12.4 2.1 11.9 8.4-.6 7.4-12.9 9.9-18.4 3.8" />
		<path d="M84.3 11.2c-8.6-.9-13.6 7.6-13.6 15.8 0 7.9 4.3 14 10.6 13.9 7.2-.1 11.6-7.4 11.4-15.6-.2-8-4.6-14-10.8-13.3-1.5.2-2.6.8-3.4 1.6" />
		<path d="M100.4 26.1c5.9-.4 11.6-.4 18-.9" />
	</svg>
	<p class="end-line">That is the edition.</p>
	{#if !cut}<p class="end-cut">Nothing was cut.</p>{:else if !hasList}<p class="end-cut">{plural(cut, 'item was', 'items were')} cut to make it.</p>{/if}
</section>
{#if cut && hasList}<Cut {edition} />{/if}
