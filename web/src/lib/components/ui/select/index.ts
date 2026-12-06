import { Select as SelectPrimitive } from 'bits-ui';
import Trigger from './select-trigger.svelte';
import Content, { floatClass } from './select-content.svelte';
import Item, { itemClass } from './select-item.svelte';

const Root = SelectPrimitive.Root;

export { Root, Trigger, Content, Item, floatClass, itemClass, Root as Select, Trigger as SelectTrigger, Content as SelectContent, Item as SelectItem };
