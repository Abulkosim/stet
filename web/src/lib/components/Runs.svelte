<script lang="ts">
	// Inline runs: plain words and code. No whitespace between tags, so the words keep
	// exactly the spaces the edition gives them.
	// Code with an inner hyphen ("llama-server") is set as a unit that moves to the next
	// line whole and breaks at its hyphen only if it cannot fit (app.css .unit). Such a unit
	// is a box, and a line could break after it, before the full stop that follows: so a
	// code run that ends in one is glued to the punctuation after it.
	import type { Inline } from '#lib/edition/format.ts';
	let { runs }: { runs: Inline[] } = $props();
	const PUNCT = /^[.,;:!?)\]’'"”]+/;
	const items = $derived.by(() => {
		const out: { r: Inline; glue: string }[] = [];
		let cut = 0;
		runs.forEach((r, i) => {
			const s = cut ? r.s.slice(cut) : r.s;
			cut = 0;
			const next = runs[i + 1];
			const glue = r.code && r.parts?.at(-1)?.unit && next && !next.code ? (next.s.match(PUNCT)?.[0] ?? '') : '';
			cut = glue.length;
			out.push({ r: s === r.s ? r : { ...r, s }, glue });
		});
		return out;
	});
</script>

{#snippet code(r: Inline)}<code class={{ nb: r.nb }}>{#if r.parts}{#each r.parts as p, i}{#if i}<wbr />{/if}{#if p.nb}<span class="flag">{p.s}</span>{:else if p.unit}<span class="unit">{p.s}</span>{:else}{p.s}{/if}{/each}{:else}{r.s}{/if}</code>{/snippet}
{#each items as { r, glue }}{#if r.code}{#if glue}<span class="glue">{@render code(r)}{glue}</span>{:else}{@render code(r)}{/if}{:else if r.s}{r.s}{/if}{/each}
