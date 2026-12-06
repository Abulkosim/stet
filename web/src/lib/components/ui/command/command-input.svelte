<script lang="ts">
	// The search field at the head of a list: the quiet field, without its own ring, ruled off.
	import { Command as CommandPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';
	import { fieldClass } from '../input/index.js';

	let { ref = $bindable(null), value = $bindable(''), class: className, ...restProps }: CommandPrimitive.InputProps = $props();
</script>

<div class="tw:p-2 tw:border-b tw:border-solid tw:border-rule">
	<CommandPrimitive.Input bind:ref bind:value data-slot="command-input" class={cn(fieldClass, className)} {...restProps} />
</div>
