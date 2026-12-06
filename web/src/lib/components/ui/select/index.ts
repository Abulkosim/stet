import { Select as SelectPrimitive } from 'bits-ui';
import Trigger from './select-trigger.svelte';
import Content, { floatClass } from './select-content.svelte';
import Item, { itemClass, chosenMark } from './select-item.svelte';

const Root = SelectPrimitive.Root;

import LightTrigger from './select-trigger-light.svelte';
export { LightTrigger };
export { Root, Trigger, Content, Item, floatClass, itemClass, chosenMark, Root as Select, Trigger as SelectTrigger, Content as SelectContent, Item as SelectItem };
