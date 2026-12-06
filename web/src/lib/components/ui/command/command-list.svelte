<script lang="ts">
	import { Command as CommandPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, ...restProps }: CommandPrimitive.ListProps = $props();
</script>

<CommandPrimitive.List bind:ref data-slot="command-list" class={cn('tw:min-h-0 tw:flex-1 tw:max-h-[min(18rem,50dvh)] tw:overflow-y-auto tw:overscroll-contain tw:py-1', className)} {...restProps} />
