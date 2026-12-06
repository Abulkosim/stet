<script lang="ts">
	// The one "are you sure" of Settings, loaded only when a question is first asked (I, N3):
	// the page keeps no dialog per row. Closed without acting, focus goes back to what asked.
	import * as AlertDialog from '$lib/components/ui/alert-dialog/index.js';

	let { title, description, action, cancel, onaction, from, onclose }: { title: string; description: string; action: string; cancel: string; onaction: () => void; from: HTMLElement | null; onclose: () => void } = $props();
	let open = $state(true);
	let acted = false;
</script>

<AlertDialog.Root
	bind:open
	onOpenChangeComplete={(v) => {
		if (v) return;
		if (!acted) from?.focus();
		onclose();
	}}
>
	<AlertDialog.Content onCloseAutoFocus={(e) => e.preventDefault()}>
		<AlertDialog.Title>{title}</AlertDialog.Title>
		<AlertDialog.Description>{description}</AlertDialog.Description>
		<AlertDialog.Footer>
			<AlertDialog.Action onclick={() => { acted = true; open = false; onaction(); }}>{action}</AlertDialog.Action>
			<AlertDialog.Cancel>{cancel}</AlertDialog.Cancel>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
