<script lang="ts">
	import { Command as CommandPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';
	import { itemClass } from '../select/index.js';

	let { ref = $bindable(null), class: className, children, chosen = false, ...restProps }: CommandPrimitive.ItemProps & { chosen?: boolean } = $props();
</script>

<CommandPrimitive.Item bind:ref data-slot="command-item" class={cn(itemClass, 'tw:data-selected:bg-ink/8', className)} {...restProps}>
	{#if chosen}<svg class="tw:absolute tw:left-3 tw:size-3.5 tw:text-ink" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7.4 5.6 10.4 11.5 3.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>{/if}
	<span class="tw:min-w-0">{@render children?.()}</span>
</CommandPrimitive.Item>
