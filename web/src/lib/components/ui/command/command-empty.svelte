<script lang="ts">
	import { Command as CommandPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, ...restProps }: CommandPrimitive.EmptyProps = $props();
</script>

<CommandPrimitive.Empty bind:ref data-slot="command-empty" class={cn('tw:px-3 tw:py-3 tw:text-label-large tw:text-ink-2', className)} {...restProps} />
