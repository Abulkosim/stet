<script lang="ts">
	// Where a failed save is said, in the text column under what the reader tried to save.
	// The live region is always there, so the message is announced when it appears.
	let { failed }: { failed: boolean } = $props();
</script>

<p class="save-error" role="status">{failed ? 'Not saved. This browser would not let Stet keep it on the device; try again.' : ''}</p>
