<script lang="ts">
	import { Command as CommandPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';

	let { ref = $bindable(null), value = $bindable(''), class: className, ...restProps }: CommandPrimitive.RootProps = $props();
</script>

<CommandPrimitive.Root bind:ref bind:value data-slot="command" class={cn('tw:flex tw:flex-col tw:overflow-hidden tw:min-h-0', className)} {...restProps} />
