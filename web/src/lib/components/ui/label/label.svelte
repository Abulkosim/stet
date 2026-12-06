<script lang="ts">
	// A field's name, above it: Schibsted 500 at the label step, in ink.
	import { Label as LabelPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';

	let { ref = $bindable(null), class: className, ...restProps }: LabelPrimitive.RootProps = $props();
</script>

<LabelPrimitive.Root bind:ref data-slot="label" class={cn('tw:block tw:font-sans tw:text-label tw:font-medium tw:text-ink', className)} {...restProps} />
