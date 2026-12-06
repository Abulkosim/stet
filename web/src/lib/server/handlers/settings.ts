// Settings, written whole: the page sends the settings it wants and the revision it
// started from; a change made elsewhere in between is refused (409) with what is there now.
import type { RequestEvent } from '@sveltejs/kit';
import { gate, json } from '../guard.ts';
import { writeSettings, MAX_SETTINGS_BYTES } from '../data.ts';
import { fieldProblems } from '../../settings/model.ts';
import type { Settings } from '../../../../../shared/settings.ts';

export async function PUT(event: Pick<RequestEvent, 'request' | 'cookies'>): Promise<Response> {
	const g = await gate(event, MAX_SETTINGS_BYTES);
	if (!g.ok) return g.response;
	const b = g.body as { settings?: unknown; base?: unknown } | null;
	if (!b || typeof b !== 'object' || typeof b.base !== 'string') return json({ error: 'invalid', message: 'Stet could not read that change.', fields: {} }, 400);
	const w = await writeSettings(g.paths, b.settings as Settings, b.base);
	if (w.ok) return json({ settings: w.settings, revision: w.revision });
	if (w.status === 413) return json({ error: 'too-big', message: `Not saved: with this change the settings would be larger than Stet keeps (${MAX_SETTINGS_BYTES / 1024} KB). Take out some words or sources first.`, fields: {} }, 413);
	if (w.status === 409) return json({ error: 'changed', message: 'These settings were changed on another device. Here they are as they are now; make your change again.', current: { settings: w.current!.settings, revision: w.current!.revision } }, 409);
	return json({ error: 'invalid', message: 'Not saved. Something here does not fit; see the field.', fields: fieldProblems(w.problems) }, 400);
}
