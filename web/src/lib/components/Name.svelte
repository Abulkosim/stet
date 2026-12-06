<script lang="ts">
	// A source's name. Names like "anthropics/claude-agent-sdk-typescript" may break after
	// a slash, so a long one never overflows a narrow column or splits mid-word. A name
	// that links out of Stet ends in the outbound mark, joined to its last word so the
	// two never part, whatever the width. The break points and the mark would reach a screen
	// reader as stray spaces, so the link that holds a name is labelled with it as written.
	import ExternalMark from './ExternalMark.svelte';
	let { text, out = false }: { text: string; out?: boolean } = $props();
	// the last piece that has no break in it: after the last space, slash or hyphen
	const cut = $derived(out ? text.search(/[^\s/-]*$/) : text.length);
	const head = $derived(text.slice(0, cut));
	const tail = $derived(text.slice(cut));
	const pieces = (s: string) => s.split(/(?<=\/)/);
</script>

<span class="name">{#each pieces(head) as p, i}{#if i}<wbr />{/if}{p}{/each}{#if out}<span class="tail">{tail}<ExternalMark /></span>{/if}</span>
