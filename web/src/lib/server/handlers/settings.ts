// Settings, written whole: the page sends the settings it wants and the revision it
// started from; a change made elsewhere in between is refused (409) with what is there now.
import type { RequestEvent } from '@sveltejs/kit';
import { gate, json } from '../guard.ts';
import { writeSettings, resetSettings, MAX_SETTINGS_BYTES } from '../data.ts';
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
	if (w.status === 423) return json({ error: 'unreadable', message: 'Not saved: the settings file could not be read, so nothing is written over it. Start again from the defaults first (the old file is kept), or mend the file.', fields: {} }, 423);
	if (w.status === 409) return json({ error: 'changed', message: 'These settings were changed on another device. Here they are as they are now; make your change again.', current: { settings: w.current!.settings, revision: w.current!.revision } }, 409);
	return json({ error: 'invalid', message: 'Not saved. Something here does not fit; see the field.', fields: fieldProblems(w.problems) }, 400);
}

/**
 * "Start again from the defaults" (D P1 1): only for a settings file that could not be read,
 * only from the revision the page showed. The old file is kept beside the new one.
 */
export async function POST(event: Pick<RequestEvent, 'request' | 'cookies'>): Promise<Response> {
	const g = await gate(event, 4096);
	if (!g.ok) return g.response;
	const b = g.body as { reset?: unknown; base?: unknown } | null;
	if (!b || typeof b !== 'object' || b.reset !== 'defaults' || typeof b.base !== 'string') return json({ error: 'invalid', message: 'Stet could not read that request.', fields: {} }, 400);
	let r: Awaited<ReturnType<typeof resetSettings>>;
	try {
		r = await resetSettings(g.paths, b.base);
	} catch {
		// the old file was put back under settings.json (app-7 1)
		return json({ error: 'failed', message: 'Nothing was replaced: the defaults could not be written. The old file is still in place.' }, 500);
	}
	if (r.ok) return json({ settings: r.settings, revision: r.revision, keptAs: r.keptAs });
	if (r.status === 500) return json({ error: 'defaults', message: `Nothing was changed: the defaults in config/ do not pass Stet's checks (${r.problems.join('; ')}). Mend config/ first.` }, 500);
	if (r.problems.includes('repaired')) return json({ error: 'changed', message: 'The file changed; nothing was replaced. Reload to see it as it is now.', current: r.current ? { settings: r.current.settings, revision: r.current.revision } : undefined }, 409);
	return json({ error: 'changed', message: 'Nothing was changed: the settings file is not as it was when this page was loaded. Reload to see it as it is now.', current: r.current ? { settings: r.current.settings, revision: r.current.revision } : undefined }, 409);
}
