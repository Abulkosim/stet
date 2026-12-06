<script lang="ts">
	let { problems, file }: { problems: string[]; file: string } = $props();
	const shown = $derived(problems.slice(0, 8));
</script>

<details class="problems">
	<summary>What failed</summary>
	<ul>
		{#each shown as p}<li><code>{p}</code></li>{/each}
	</ul>
	<p>{problems.length > shown.length ? `And ${problems.length - shown.length} more, in ` : 'In '}<code>{file}</code> in the data folder.</p>
</details>
