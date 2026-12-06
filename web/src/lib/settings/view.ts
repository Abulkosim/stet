// What Settings shows, put together from the data folder: the settings, the sources with
// their health, the last run, and the links the reader sent. Each file the pipeline
// writes may be missing or damaged; each says so in plain words, and the page still works.

import type { Catalog, RunStatus, Settings, SourceStatus } from '../../../../shared/settings.ts';
import type { LinkRow } from './model.ts';
import type { Owner } from '../owner.ts';

export type Health = 'ok' | 'failed' | 'flagged' | 'off' | 'new';

export interface SourceRow {
	id: string;
	name: string;
	type: string;
	org?: string;
	added: boolean;
	url?: string;
	/** the source as the last run saw it, if it did */
	seen?: SourceStatus;
}

export interface SourceGroup {
	key: string;
	name: string;
	rows: SourceRow[];
}

export interface SettingsView {
	owner: Owner;
	/** no data folder on this server: nothing can be read or written */
	noData: boolean;
	settings: Settings;
	revision: string;
	from: 'file' | 'defaults' | 'unreadable';
	settingsProblems: string[];
	/** where settings.json is, for a device with the key, when it could not be read */
	settingsFile?: string;
	/** this device sent its cookie, and the list of signed-in devices could not be read (impeccable app-7 a) */
	devicesUnknown?: boolean;
	catalog: { state: 'ok' | 'missing' | 'damaged'; generatedAt?: string; limits: string[]; problems?: string[] };
	groups: SourceGroup[];
	status: { state: 'ok' | 'missing' | 'damaged'; value?: RunStatus; problems?: string[] };
	links: { rows: LinkRow[]; state: 'ok' | 'missing' | 'damaged'; damagedLines: number };
	zones: { id: string; label: string }[];
	origin: string;
	now: string;
	/** the devices signed in with the owner key (shown to a signed-in device only) */
	devices?: { id: string; firstUsed: string; lastUsed: string; current: boolean }[];
	/** STET_OWNER_KEY is set but shorter than 24 characters: writes are off */
	keyTooShort?: boolean;
	/** another live Stet process writes to this data folder: this one only reads */
	readOnlyLock?: boolean;
	/** which Stet this is (not a secret); links kept on a device are bound to it */
	installation?: string | null;
}

const GROUPS: [string, string, string[]][] = [
	['feed', 'Blogs and news', ['feed', 'page']],
	['releases', 'Releases and changelogs', ['github-releases', 'repo-changelog', 'changelog', 'github']],
	['youtube', 'YouTube channels', ['youtube']],
	['links', 'Links', ['x-links', 'inbox']],
];

/** The sources in the order Settings lists them: by kind, then by name; added ones in their kind, marked. */
export function groupSources(sources: SourceStatus[] | null, settings: Settings): SourceGroup[] {
	const rows: SourceRow[] = [];
	const seen = new Map((sources ?? []).map((s) => [s.id, s]));
	for (const s of sources ?? []) {
		const added = settings.sourcesAdded.find((a) => a.id === s.id);
		// one the reader removed since the last run is gone from the list now
		if (s.added && !added) continue;
		rows.push({ id: s.id, name: added?.name ?? s.name, type: s.type, ...(s.org ? { org: s.org } : {}), added: !!added || s.added, ...(added ? { url: added.url } : {}), seen: s });
	}
	for (const a of settings.sourcesAdded) if (!seen.has(a.id)) rows.push({ id: a.id, name: a.name, type: a.type, added: true, url: a.url });
	const out: SourceGroup[] = GROUPS.map(([key, name]) => ({ key, name, rows: [] }));
	const other: SourceGroup = { key: 'other', name: 'Other', rows: [] };
	for (const r of rows) (out.find((g) => GROUPS.find(([k]) => k === g.key)![2].includes(r.type)) ?? other).rows.push(r);
	if (other.rows.length) out.push(other);
	for (const g of out) g.rows.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
	return out.filter((g) => g.rows.length);
}

/** The time zones the select offers, each with its offset now; the current one is always there. */
export function zoneList(current: string, now = new Date(), label: (z: string, n: Date) => string): { id: string; label: string }[] {
	let ids: string[] = [];
	try {
		ids = (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone');
	} catch {
		/* an old runtime: the current zone and UTC */
	}
	if (!ids.includes('UTC')) ids = ['UTC', ...ids];
	if (!ids.includes(current)) ids = [current, ...ids];
	return ids.map((id) => ({ id, label: label(id, now) }));
}

export type { Catalog };

/** Zones most readers look for, shown with the current one before anything is typed (N2). */
export const COMMON_ZONES = ['UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Kolkata', 'Asia/Tokyo', 'Australia/Sydney'];

/**
 * What the zone picker shows (N2): before anything is typed, the current zone and the common
 * ones; then the zones whose name holds what was typed ("york" finds New York; an underscore
 * and a space are the same), at most `limit` of them, the current one first when it matches.
 */
export function zoneMatches<Z extends { id: string; label: string }>(zones: Z[], current: string, query: string, limit = 50): Z[] {
	const q = query.trim().toLowerCase().replace(/_/g, ' ');
	if (!q) {
		const want = [current, ...COMMON_ZONES.filter((z) => z !== current)];
		return want.map((id) => zones.find((z) => z.id === id)).filter((z): z is Z => !!z);
	}
	const out: Z[] = [];
	const cur = zones.find((z) => z.id === current);
	const hit = (z: Z) => `${z.label} ${z.id}`.toLowerCase().replace(/_/g, ' ').includes(q);
	if (cur && hit(cur)) out.push(cur);
	for (const z of zones) {
		if (out.length >= limit) break;
		if (z !== cur && hit(z)) out.push(z);
	}
	return out;
}
