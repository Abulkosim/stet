<script lang="ts">
	// A small drawn mark after a link that leaves Stet: an arrow out of the corner. Ink, not pencil.
	// `cut`: the copy a cut title shows after its ellipsis, hidden until the marks engine
	// finds the title cut off and sets it in place (see clamp in $lib/marks/dom.ts).
	let { cut = false }: { cut?: boolean } = $props();
</script>

<svg class={cut ? 'ext ext-cut' : 'ext'} viewBox="0 0 10 10" aria-hidden="true"><path d="M2.2 7.9 7.6 2.5M3.6 2.3h4.2v4.1" /></svg>
