<script lang="ts">
	// A source's name. Names like "anthropics/claude-agent-sdk-typescript" may break after
	// a slash, so a long one never overflows a narrow column or splits mid-word.
	let { text }: { text: string } = $props();
	const parts = $derived(text.split(/(?<=\/)/));
</script>

<span class="name">{#each parts as p, i}{#if i}<wbr />{/if}{p}{/each}</span>
