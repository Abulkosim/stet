// shadcn-svelte's Collapsible is Bits UI's as it is: the trigger and the content take
// their look from where they are used.
import { Collapsible as CollapsiblePrimitive } from 'bits-ui';
import '$lib/utils.js';

const Root = CollapsiblePrimitive.Root;
const Trigger = CollapsiblePrimitive.Trigger;
const Content = CollapsiblePrimitive.Content;

export { Root, Trigger, Content, Root as Collapsible, Trigger as CollapsibleTrigger, Content as CollapsibleContent };
