<script lang="ts">
	import { Command as CommandPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';
	import { itemClass, chosenMark } from '../select/index.js';

	let { ref = $bindable(null), class: className, children, chosen = false, ...restProps }: CommandPrimitive.ItemProps & { chosen?: boolean } = $props();
</script>

<CommandPrimitive.Item bind:ref data-slot="command-item" class={cn(itemClass, 'tw:data-selected:text-ink tw:data-selected:underline tw:data-selected:decoration-1 tw:data-selected:underline-offset-[0.25em]', className)} {...restProps}>
	{#if chosen}<span class={chosenMark} aria-hidden="true"></span>{/if}
	<span class={chosen ? 'tw:min-w-0 tw:text-ink tw:font-medium' : 'tw:min-w-0'}>{@render children?.()}</span>
</CommandPrimitive.Item>
