<script lang="ts">
	import { AlertDialog as AlertDialogPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, ...restProps }: AlertDialogPrimitive.TitleProps = $props();
</script>

<AlertDialogPrimitive.Title bind:ref level={2} class={cn('tw:m-0 tw:font-serif tw:text-body tw:font-medium tw:text-ink', className)} {...restProps} />
