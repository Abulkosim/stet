<script lang="ts">
	// The search field at the head of a list: one line, the rule under it, thickened on focus;
	// no box and no ring inside the list's own box (app-6, E).
	import '$lib/styles/forms.css';
	import { Command as CommandPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';
	import { fieldClass, searchClass } from '../input/index.js';

	let { ref = $bindable(null), value = $bindable(''), class: className, ...restProps }: CommandPrimitive.InputProps = $props();
</script>

<div class="list-search">
	<CommandPrimitive.Input bind:ref bind:value data-slot="command-input" class={cn(fieldClass, searchClass, className)} {...restProps} />
</div>
