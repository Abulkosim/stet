<script lang="ts">
	/*
	 * Settings: what the next edition reads, and when it is ready.
	 *
	 * Who is here: the owner, now and then, rarely for long: to move the edition's time, to
	 * switch a topic or a source on or off, to add a blog or a channel, to see why a source
	 * failed, or to check what became of a link they sent. On a phone as often as a laptop.
	 *
	 * The one thing to make easy: making one change and knowing it took, and how to take it
	 * back. Each change is saved as it is made; the line at the foot of the screen says
	 * "Saved" with Undo, and a change that does not fit is said beside its field.
	 *
	 * 390: the running head, Settings marked as the page. The title and one line. Then,
	 * when this device does not have the owner key, the key field first. Then the sections,
	 * one under the other, each a heading over a rule: The edition (the time, the time
	 * zone, the number of stories; when the next one is ready; the last run), Topics (a
	 * checkbox, the name and the words for each), Sources (what needs a look first; adding
	 * one; each source with a checkbox and its health in words, by kind), Sending links
	 * (the paste box, the bookmarklet, the Apple Shortcut, Android's share sheet; the links
	 * sent and what became of them), What Stet cannot follow, and This device (the key).
	 * Native controls, 44px, labels above them. The status line sits over the tab bar.
	 *
	 * 1280: the reading column (640px) holds the controls; the notes column holds the
	 * contents of the page, kept in view, as the editor's notes are on Today. The status
	 * line sits at the foot of the screen, across the column.
	 *
	 * States: no key on the server (everything read-only, said once at the top); no key on
	 * this device (the key field first, the rest read-only); wrong key (beside the field,
	 * with the tries left); too many wrong keys (the wait, beside the field); ready to
	 * change; saving; saved, with Undo; undone; a change that does not fit (beside the
	 * field); changed on another device meanwhile (the newer settings, and a line saying
	 * so); not saved, no connection or no answer; offline (the last copy, read-only, said);
	 * settings.json damaged (the defaults, and what failed); no catalog yet (the configured
	 * sources, health unknown); catalog or run status damaged; no data folder on the server.
	 */
	import '#lib/styles/forms.css';
	import '#lib/styles/settings.css';
	import { onMount, tick, untrack } from 'svelte';
	import { refreshAll } from '$app/navigation';
	import { page } from '$app/state';
	import RunningHead from '#lib/components/RunningHead.svelte';
	import OwnerKey from '#lib/components/OwnerKey.svelte';
	import SendLink from '#lib/components/SendLink.svelte';
	import Problems from '#lib/components/Problems.svelte';
	import Name from '#lib/components/Name.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input, searchClass } from '#lib/components/ui/input/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { LightCheckbox } from '#lib/components/ui/checkbox/index.ts';
	import TimeInput from '#lib/components/TimeInput.svelte';
	import LightTrigger from '#lib/components/ui/select/select-trigger-light.svelte';
	import { refusal, failure } from '#lib/said.ts';
	import { offline as offlineState } from '#lib/offline.svelte.ts';
	import type { Settings, SourceStatus } from '$shared/settings.ts';
	import type { AddedType } from '$shared/settings.ts';
	import Inline from '#lib/components/Inline.svelte';
	import { shortAddress, addSource, diagnosis, healthWords, keywordsText, removeSource, renameTopic, zoneParts, editionSummary, runWords, setDepth, setKeywords, setSourceOn, setTime, setTopicOn, setZone, type Change } from '#lib/settings/model.ts';
	import { SettingsQueue, type Edit, type PutResult } from '#lib/settings/queue.ts';
	import { groupSources } from '#lib/settings/view.ts';
	import { outbox, flushOutbox } from '#lib/send.ts';
	import { keyedHere, noteOwner } from '#lib/keyed.ts';
	import type { Kept } from '#lib/outbox.ts';
	import { dayMonthOf, plural, zonedTime } from '#lib/edition/format.ts';

	let { data } = $props();
	const view = $derived(data.view);

	// ------------------------------------------------------------------ what the page holds

	// The queue holds what the server last acknowledged and the changes on their way
	// (queue.ts); the page shows the one with the other applied.
	const queue = new SettingsQueue({ settings: untrack(() => data.view.settings), revision: untrack(() => data.view.revision) }, put, {
		ack: (e, before, now) => {
			// "Saved. Undo" beside the field (its new value is in the field); the whole sentence is announced
			receipt = { field: e.field, text: e.isUndo ? 'Undone.' : e.field.startsWith('removed-') ? e.said(now) : 'Saved.', undo: e.isUndo ? undefined : undoOf(e, before) };
			announce = e.said(now);
			changedOnce = true;
		},
		error: (_e, text, field) => {
			errors = { ...errors, [field]: text };
			// a success line never outlives a later failure, nor its Undo (review 4, F5)
			receipt = null;
			announce = text;
		},
		conflict: (diff, waiting) => {
			conflict = { diff, waiting };
			receipt = null;
			announce = 'Not saved: these settings were changed on another device.';
		},
	});
	let version = $state(0);
	queue.onchange(() => version++);
	const current = $derived.by(() => {
		void version;
		return queue.view;
	});
	// new page data (a reload, the key entered): start again from it
	let seen = untrack(() => data.view);
	$effect(() => {
		if (data.view === seen) return;
		seen = data.view;
		untrack(() => {
			queue.reset({ settings: data.view.settings, revision: data.view.revision });
			errors = {};
			receipt = null;
			// what another device changed was said for the data before; the set-aside edits stay (queue.setAside)
			if (conflict) conflict = { diff: [], waiting: queue.setAside };
		});
	});
	const zone = $derived(current.timezone);
	const onN = $derived(current.topics.filter((t) => t.on));

	// A copy kept on this device (offline, or not yet reloaded since the connection came
	// back) is a dated snapshot: read-only, and its owner is not this device's (review 4,
	// finding 15). With no connection at all nothing can be changed either.
	let online = $state(true);
	onMount(() => {
		const look = () => (online = navigator.onLine);
		look();
		addEventListener('online', look);
		addEventListener('offline', look);
		return () => {
			removeEventListener('online', look);
			removeEventListener('offline', look);
		};
	});
	const offline = $derived(!online || offlineState.snapshot);
	const owner = $derived(offlineState.snapshot ? 'unknown' : view.owner);
	// offline, the device's own note says whether it has the key (B): never "Sending needs the owner key" to a device that has it
	let hasKeyHere = $state(false);
	onMount(() => (hasKeyHere = keyedHere()));
	$effect(() => {
		if (!offlineState.snapshot) noteOwner(view.owner, view.now);
	});
	const lockedOut = $derived(!!view.keyTooShort || !!view.readOnlyLock);
	// a settings file there that could not be read: nothing is written over it until the reader chooses to start again (D P1 1)
	const unreadable = $derived(view.from === 'unreadable');
	const canReset = $derived(owner === 'ok' && !view.noData && !offline && !lockedOut);
	const canChange = $derived(canReset && !unreadable);

	// ------------------------------------------------------------------ saving

	let errors = $state<Record<string, string>>({});
	type Receipt = { field: string; text: string; undo?: Edit };
	let receipt = $state<Receipt | null>(null);
	let conflict = $state<{ diff: string[]; waiting: Edit[] } | null>(null);
	let announce = $state('');
	// "these are the defaults" is true only until the first change is saved (review 4, F16)
	let changedOnce = $state(false);

	async function put(next: Settings, base: string): Promise<PutResult> {
		let res: Response;
		try {
			res = await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ settings: next, base }) });
		} catch {
			return { ok: false, gone: true, text: navigator.onLine ? 'Not changed: Stet could not be reached. Try again.' : 'Not changed: no connection.' };
		}
		const body = (await res.json().catch(() => ({}))) as { settings?: Settings; revision?: string; message?: string; fields?: Record<string, string>; current?: { settings: Settings; revision: string } };
		if (res.ok && body.settings && body.revision) return { ok: true, settings: body.settings, revision: body.revision };
		if (res.status === 409 && body.current) return { ok: false, conflict: body.current };
		if (res.status === 401) void refreshAll();
		return { ok: false, gone: res.status === 401 || res.status === 503, fields: body.fields, text: body.message ?? 'Not changed. Try again.' };
	}

	/** A change to one field: said beside it when it does not fit, saved at once when it does. */
	function edit(field: string, apply: (s: Settings) => Change, said: (next: Settings) => string = () => 'Changed.', isUndo = false): boolean {
		// a control may report its change from inside one of its own effects; nothing read
		// here may make that effect run again. `apply` runs later, inside the derived view of
		// the settings: it must close over plain values, never over the page's state (an each
		// block's row is state), or that view would depend on itself.
		return untrack(() => editNow(field, apply, said, isUndo));
	}
	function editNow(field: string, apply: (s: Settings) => Change, said: (next: Settings) => string, isUndo: boolean): boolean {
		const e: Edit = { field, apply, said, ...(isUndo ? { isUndo } : {}) };
		const { [field]: _gone, ...rest } = errors;
		errors = rest;
		const c = queue.push(e);
		if (c.error !== undefined) {
			errors = { ...errors, [field]: c.error };
			receipt = null;
			announce = c.error;
			return false;
		}
		if (receipt?.field !== field) receipt = null;
		return true;
	}

	/** Taking a change back is a change too: the field as it was before, on top of what is there now. */
	function undoOf(e: Edit, before: Settings): Edit | undefined {
		const f = e.field;
		const back = (apply: (s: Settings) => Change): Edit => ({ field: f, apply, said: () => 'Undone.', isUndo: true });
		if (f === 'time') return back((s) => setTime(s, before.time));
		if (f === 'timezone') return back((s) => setZone(s, before.timezone));
		if (f === 'depth') return back((s) => setDepth(s, before.depth));
		let m = /^(on|name|words)-(\d+)$/.exec(f);
		if (m) {
			const i = Number(m[2]);
			const t = before.topics[i];
			if (!t) return undefined;
			if (m[1] === 'on') return back((s) => setTopicOn(s, i, t.on));
			if (m[1] === 'name') return back((s) => renameTopic(s, i, t.name));
			return back((s) => setKeywords(s, i, keywordsText(t.keywords)));
		}
		m = /^(?:source|removed)-(.+)$/.exec(f);
		if (m) {
			const id = m[1];
			const had = before.sourcesAdded.find((a) => a.id === id);
			const wasOn = !before.sourcesOff.includes(id);
			return back((s) => {
				const has = s.sourcesAdded.some((a) => a.id === id);
				if (had && !has) return { settings: { ...s, sourcesAdded: [...s.sourcesAdded, had] } };
				if (!had && has) return removeSource(s, id);
				return setSourceOn(s, id, wasOn);
			});
		}
		return undefined;
	}

	function undo() {
		const u = receipt?.undo;
		if (!u) return;
		receipt = null;
		edit(u.field, u.apply, u.said, true);
		void focusField(u.field);
	}
	/** Focus on the control a field's change was made with, once the page shows it (N5). */
	async function focusField(field: string) {
		await tick();
		await new Promise((r) => requestAnimationFrame(r));
		const m = /^(?:source|removed)-(.+)$/.exec(field);
		const el = m ? document.getElementById(`src-${m[1]}-on`)
			: field === 'time' ? document.getElementById('time')
			: document.getElementById(field === 'url' ? 'add-url' : field);
		(el ?? document.getElementById('removed-said'))?.focus();
	}

	// ------------------------------------------------------------------ sources

	const on = (id: string) => !current.sourcesOff.includes(id);
	// the list is made from what the last run saw and the settings as they are now, so an
	// added, removed, switched on or off source shows at once (review 4, finding 19)
	const known = $derived(view.catalog.state === 'ok');
	const sources = $derived<SourceStatus[]>(
		view.groups.flatMap((g) => g.rows).map((r) => r.seen ?? { id: r.id, name: r.name, type: r.type, kind: 'blog', on: true, added: r.added, itemsInWindow: 0, ...(r.org ? { org: r.org } : {}) }),
	);
	const groups = $derived(groupSources(sources, current));
	type Row = (typeof groups)[number]['rows'][number];
	const health = (row: Row) => {
		if (!on(row.id)) return { state: 'off' as const, text: 'Off. The next edition leaves it out.' };
		if (!known) return { state: 'new' as const, text: row.added ? 'The next run reads it.' : '' };
		if (!row.seen || (row.added && !view.settings.sourcesAdded.some((a) => a.id === row.id))) return { state: 'new' as const, text: 'The next run reads it.' };
		return healthWords({ ...row.seen, on: true }, zone);
	};
	// Only the exceptions are listed at once: off, added, failing, flagged or new, as the
	// page loaded. The rest, read well on the last run, wait behind one disclosure per kind.
	// What a row is decided from the page as it loaded, so a row never jumps away while it
	// is being changed.
	const plainAtLoad = (r: Row) =>
		known && !!r.seen && !view.settings.sourcesOff.includes(r.id) && !view.settings.sourcesAdded.some((a) => a.id === r.id) && healthWords({ ...r.seen, on: true }, zone).state === 'ok';

	/** Removes an added source, then puts focus on the row after it, or the kind's heading (review 4, F3, F12). */
	async function remove(id: string, name: string, group: string) {
		// the next row the reader can see, in the page's order (some rows sit in a closed fold)
		const rows = [...document.querySelectorAll<HTMLElement>('li.source')].filter((li) => li.id === `src-${id}` || li.getClientRects().length);
		const at = rows.findIndex((li) => li.id === `src-${id}`);
		const next = (rows[at + 1] ?? rows[at - 1])?.id.slice(4);
		if (!edit(`removed-${id}`, (s) => removeSource(s, id), () => `Removed ${name}.`)) return;
		announce = `Removed ${name}.`;
		// the row goes with its dialog; wait until the dialog has let go of focus, then
		// place it on the next row (or the group, or the section) that can be seen
		await tick();
		await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
		const shown = (el: HTMLElement | null) => (el && el.getClientRects().length ? el : null);
		(shown(next ? document.getElementById(`src-${next}-on`) : null) ?? shown(document.getElementById(`group-${group}`)) ?? document.getElementById('sources-h'))?.focus();
	}
	const looks = $derived(known ? groups.flatMap((g) => g.rows).flatMap((r) => (on(r.id) && r.seen ? [{ r, d: diagnosis({ ...r.seen, on: true }, zone, new Date(view.now)) }] : [])).filter((x) => x.d) : []);
	const failing = $derived(looks.filter((x) => x.d!.kind === 'failing'));
	const quiet = $derived(looks.filter((x) => x.d!.kind === 'quiet'));
	const total = $derived(groups.reduce((n, g) => n + g.rows.length, 0));
	const offCount = $derived(groups.flatMap((g) => g.rows).filter((r) => !on(r.id)).length);

	let addType = $state<AddedType>('feed');
	let addUrl = $state('');
	let addName = $state('');
	function add(e: SubmitEvent) {
		e.preventDefault();
		const c = addSource(current, { type: addType, url: addUrl, name: addName });
		if (c.error !== undefined) {
			const f = c.field === 'name' ? 'name' : 'url';
			errors = { ...errors, [f]: c.error };
			receipt = null;
			announce = c.error;
			document.getElementById(f === 'name' ? 'add-name' : 'add-url')?.focus();
			return;
		}
		const added = c.settings.sourcesAdded.at(-1)!;
		const { url: _u, name: _n, ...rest } = errors;
		errors = rest;
		if (edit(`source-${added.id}`, (s) => (s.sourcesAdded.some((a) => a.id === added.id) ? { settings: s } : { settings: { ...s, sourcesAdded: [...s.sourcesAdded, added] } }), () => `Added ${added.name}. The next run reads it.`)) {
			addUrl = '';
			addName = '';
		}
	}
	const KINDS: { value: AddedType; label: string }[] = [
		{ value: 'feed', label: 'A blog or feed' },
		{ value: 'github', label: 'A GitHub repository' },
		{ value: 'youtube', label: 'A YouTube channel' },
	];
	const ADD_HELP: Record<AddedType, string> = {
		feed: 'The address of an RSS or Atom feed, or of a blog that has one.',
		github: 'A repository, as github.com/owner/repository. Stet follows its releases.',
		youtube: 'A channel, as youtube.com/@name or youtube.com/channel/UC… Videos are listed, not transcribed.',
	};

	// ------------------------------------------------------------------ the edition

	let zoneOpen = $state(false);
	// the zone list's code comes when the page is idle, or when the picker is first opened (I)
	let ZoneList = $state<typeof import('#lib/components/ZoneList.svelte').default | null>(null);
	// what was typed before the list came, kept; and whether the reader was still in the field then (A2)
	let zoneSearch = $state('');
	let zoneFocus = $state(false);
	let zonesLoading: Promise<void> | null = null;
	const loadZones = () =>
		void (zonesLoading ??= import('#lib/components/ZoneList.svelte').then((m) => {
			zoneFocus = document.activeElement?.id === 'zone-find';
			ZoneList = m.default;
		}));
	onMount(() => {
		// a page that cannot change the zone never fetches the list (A3)
		if (!canChange) return;
		const idle = (window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
		if (idle) idle(loadZones, { timeout: 3000 });
		else setTimeout(loadZones, 1500);
	});
	async function openZones() {
		zoneOpen = true;
		zoneSearch = '';
		if (!ZoneList) loadZones();
		await tick();
		// the search field is there at once, the list's or the page's own while the list is on its way
		const panel = document.getElementById('zone-panel');
		document.getElementById('zone-find')?.focus({ preventScroll: true });
		panel?.scrollIntoView({ block: 'nearest' });
	}
	function closeZones(refocus: boolean) {
		zoneOpen = false;
		if (refocus) document.getElementById('timezone')?.focus();
	}
	// a press anywhere else closes the list, leaving focus where it went
	$effect(() => {
		if (!zoneOpen) return;
		const away = (e: PointerEvent) => {
			const t = e.target as Node;
			if (!document.getElementById('zone-panel')?.contains(t) && !document.getElementById('timezone')?.contains(t)) closeZones(false);
		};
		document.addEventListener('pointerdown', away, true);
		return () => document.removeEventListener('pointerdown', away, true);
	});
	const zoneNow = $derived(view.zones.find((z) => z.id === current.timezone)?.label ?? current.timezone);
	const DEPTHS = ['3', '4', '5', '6', '7', '8', '9'];

	// ------------------------------------------------------------------ the key and the devices

	// (a key entered without JavaScript comes back as ?key=ok)
	let keyTaken = $state(untrack(() => page.url.searchParams.get('key') === 'ok'));
	let resetSaid = $state('');
	/** "Start again from the defaults" (D P1 1): the old file is kept beside the new one. */
	async function startAgain() {
		resetSaid = 'Starting again.';
		try {
			const res = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ reset: 'defaults', base: view.revision }) });
			const b = (await res.json().catch(() => null)) as { keptAs?: string; message?: string } | null;
			if (res.status === 200 && b?.keptAs) {
				await refreshAll();
				announce = `Started again from the defaults. The file that could not be read is kept as ${b.keptAs}.`;
				resetSaid = '';
				await tick();
				document.getElementById('edition-h')?.focus();
				return;
			}
			resetSaid = refusal('Not changed', res.status, b, location.origin);
		} catch {
			resetSaid = failure('Not changed', navigator.onLine);
		}
	}
	async function keyed() {
		await refreshAll();
		// the key section is gone: say so where it was, and put focus there (review 4, F12)
		keyTaken = true;
		announce = 'The key is taken. This device can change settings and send links.';
		await tick();
		document.getElementById('key-taken')?.focus();
	}
	// this device first, then the others by when they were last used; five of them in view
	const devicesOrdered = $derived([...(view.devices ?? [])].sort((a, b) => Number(b.current) - Number(a.current) || b.lastUsed.localeCompare(a.lastUsed) || a.firstUsed.localeCompare(b.firstUsed)));
	const devicesShown = $derived(devicesOrdered.slice(0, devicesOrdered[0]?.current ? 6 : 5));
	const devicesMore = $derived(devicesOrdered.slice(devicesShown.length));
	let signingOut = $state(false);
	/** Signs a device out, and says how it went; focus goes where the reader can go on (N5). */
	async function signOut(which: 'this' | 'all' | 'others' | string) {
		signingOut = true;
		// the device row after this one, or the heading, for focus once the row is gone
		const rows = [...document.querySelectorAll<HTMLElement>('li.device[data-device]')];
		const at = rows.findIndex((r) => r.dataset.device === which);
		const next = at >= 0 ? (rows[at + 1] ?? rows[at - 1])?.dataset.device : undefined;
		let ok = false;
		try {
			const q = which === 'this' ? '' : which === 'all' ? '?all=1' : which === 'others' ? '?others=1' : `?device=${encodeURIComponent(which)}`;
			const res = await fetch(`/api/owner${q}`, { method: 'DELETE', credentials: 'same-origin' });
			// a sign-out is done only when Stet itself says so, in its own JSON (B2, D P1 2): a
			// tunnel's 200 sign-in page is not; anything else is said, and the device stays signed in
			const body = /^application\/json\b/i.test(res.headers.get('content-type') ?? '') ? ((await res.clone().json().catch(() => null)) as { ok?: unknown } | null) : null;
			ok = res.status === 200 && body?.ok === true;
			announce = ok ? (which === 'this' ? 'This device is signed out.' : which === 'all' ? 'Every device is signed out, this one too.' : which === 'others' ? 'Every other device is signed out. This one keeps the key.' : 'That device is signed out.') : res.ok ? 'Could not sign out: the answer did not come from Stet, so nothing is known to have changed. Try again.' : refusal('Not signed out', res.status, await res.json().catch(() => null), location.origin);
		} catch {
			announce = failure('Not signed out', navigator.onLine);
		} finally {
			signingOut = false;
			await refreshAll();
			await tick();
			// a confirmed sign-out of this device: the offline hint goes too (app-7 11)
			if (ok && (which === 'this' || which === 'all')) noteOwner('none');
			const to = !ok ? null
				: which === 'this' || which === 'all' ? document.querySelector<HTMLElement>('#owner-key')
				: next ? document.querySelector<HTMLElement>(`li.device[data-device="${next}"] button`) : null;
			(to ?? document.getElementById('device-h'))?.focus();
		}
	}

	// ------------------------------------------------------------------ sending links

	// the address a phone or a bookmark must use: the allowed origin this page was answered
	// at (STET_ORIGIN, or a loopback name with none set), as the server matched it (N16, B1)
	const origin = $derived(view.origin);
	const bookmarklet = $derived(`javascript:void(location.href=${JSON.stringify(`${origin}/share?url=`)}+encodeURIComponent(location.href))`);
	let copied = $state('');
	async function copy() {
		try {
			await navigator.clipboard.writeText(`${origin}/share?url=`);
			copied = 'Copied.';
		} catch {
			copied = 'Could not copy here: select the address and copy it.';
		}
	}
	const sent = $derived(view.links.rows);
	// links kept on this device while there was no connection or no key (review 4, F11)
	let kept = $state<Kept[]>([]);
	onMount(() => {
		const look = () => (kept = outbox()?.list() ?? []);
		look();
		const t = setInterval(look, 4000);
		addEventListener('storage', look);
		return () => {
			clearInterval(t);
			removeEventListener('storage', look);
		};
	});
	let keptSaid = $state('');
	// a link kept for another Stet, or before this one was known: sent here only when the reader says so (D)
	// each receipt says what happened to that entry, as storage and the server said it (P2 6)
	async function sendHere(k: Kept) {
		const box = outbox();
		if (!box || !view.installation) return;
		if (!box.bind(k.url, k.installation, view.installation)) {
			kept = box.list();
			keptSaid = 'Not changed: this device could not note it (its storage is full or off). The link is still kept as it was.';
			return;
		}
		const r = await flushOutbox(view.installation);
		kept = box.list();
		const d = r?.done.find((x) => x.url === k.url && x.installation === view.installation);
		keptSaid = r?.stale ? 'Not sent: another Stet answers at this address now. Reload the page.'
			: !d ? 'It is sent when there is a connection and this device has the key.'
			: d.outcome === 'sent' ? (d.removed ? 'Sent. It waits for the next edition.' : 'Sent. This device could not take it off its list, so it may show here until it can.')
			: (d.why ?? 'Not sent.');
	}
	function forget(k: Kept) {
		const box = outbox();
		const gone = !!box?.drop(k.url, k.installation);
		kept = box?.list() ?? [];
		keptSaid = gone ? 'Removed from this device.' : 'Not removed: this device could not change its list (its storage is full or off).';
	}
	const waitingN = $derived(sent.filter((l) => l.status === 'waiting').length);
	const failedN = $derived(sent.filter((l) => l.status === 'failed').length);

	// ------------------------------------------------------------------ the page's sections

	const contents = [
		['edition', 'The edition'],
		['topics', 'Topics'],
		['sources', 'Sources'],
		['links', 'Sending links'],
		['limits', 'What Stet cannot follow'],
		['device', 'This device'],
	] as const;
	// the section in view, marked in the contents on a wide screen
	let here = $state<string>('edition');
	onMount(() => {
		const io = new IntersectionObserver(
			(entries) => {
				const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
				if (top) here = top.target.id;
			},
			{ rootMargin: '0px 0px -70% 0px' },
		);
		for (const [id] of contents) {
			const el = document.getElementById(id);
			if (el) io.observe(el);
		}
		return () => io.disconnect();
	});
	function jump(id: string) {
		const el = document.getElementById(`${id}-h`);
		if (!el) return;
		el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
		el.focus({ preventScroll: true });
		history.replaceState(history.state, '', `#${id}`);
	}
	// "are you sure": one dialog, its code loaded when first asked (I)
	type Ask = { title: string; description: string; action: string; cancel: string; run: () => void; from: HTMLElement | null };
	let ask = $state<Ask | null>(null);
	let Confirm = $state<typeof import('#lib/components/Confirm.svelte').default | null>(null);
	async function confirmFirst(e: MouseEvent, a: Omit<Ask, 'from'>) {
		const from = e.currentTarget as HTMLElement;
		Confirm ??= (await import('#lib/components/Confirm.svelte')).default;
		ask = { ...a, from };
	}
	// The selects are first drawn as plain fields (N3); each real one takes its place in an
	// idle moment of its own, or as soon as its field is reached. A visible control is never
	// dead (app-6, A2): a press on the plain field is remembered, and the real one mounts open;
	// focus goes to the real one only if the reader is still on its plain field, never from
	// another field the reader moved to meanwhile.
	let up = $state<Record<string, boolean>>({});
	let want = $state<Record<string, boolean>>({});
	const SELECT_ID: Record<string, string> = { depth: 'depth', kind: 'add-type' };
	let ValueSelect = $state<typeof import('#lib/components/ValueSelect.svelte').default | null>(null);
	const waking: Record<string, Promise<void>> = {};
	// reaching a plain field only fetches the code: the swap waits for a press, or for idle
	const preloadSelect = () => void import('#lib/components/ValueSelect.svelte').then((m) => (ValueSelect ??= m.default));
	function wake(k: string, o: { press?: boolean } = {}): Promise<void> {
		if (o.press) want[k] = true;
		if (up[k]) return Promise.resolve();
		return (waking[k] ??= (async () => {
			ValueSelect ??= (await import('#lib/components/ValueSelect.svelte')).default;
			const from = document.getElementById(SELECT_ID[k]);
			const at = document.activeElement;
			// still there: focused on it, or (a browser that does not focus a pressed button) pressed and focused nowhere else
			const still = !!from && (at === from || (!!want[k] && (!at || at === document.body)));
			if (!still) want[k] = false;
			up[k] = true;
			await tick();
			// opened, the list takes focus itself; otherwise focus follows the reader to the real field
			if (still && !want[k]) document.getElementById(SELECT_ID[k])?.focus();
		})());
	}
	onMount(() => {
		// read-only, there is no select to swap in: its code is not fetched (impeccable app-7 e)
		if (!canChange) return;
		const idle = (f: () => void) => ((window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback ?? ((g: () => void) => setTimeout(g, 50)))(f, { timeout: 3000 });
		const order = ['depth', 'kind'];
		let i = 0;
		const next = () => {
			if (i >= order.length) return;
			void wake(order[i++]);
			idle(next);
		};
		idle(next);
	});
	// which folds are open: a closed one's rows are not made (N3)
	let opened = $state<Record<string, boolean>>({});
</script>

<!-- a fold's trigger: the one Button, with aria-expanded; no state machine per fold (N3) -->
{#snippet opener(key: string, cls: string, label: string)}
	<Button variant="bare" class={['disclose', cls]} aria-expanded={!!opened[key]} aria-controls="fold-{key}" data-state={opened[key] ? 'open' : 'closed'} onclick={() => (opened[key] = !opened[key])}><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>{label}</span></Button>
{/snippet}

{#snippet device(d: NonNullable<typeof view.devices>[number])}
	{const n = $derived(devicesOrdered.indexOf(d))}
	<li class="device" data-device={d.id}>
		<span>{d.current ? 'This device' : 'A device'}, first used <span class="nb">{dayMonthOf(d.firstUsed, zone)}</span> at {zonedTime(d.firstUsed, zone).split(' ')[0]}{#if !d.current}; last used <span class="nb">{dayMonthOf(d.lastUsed, zone)}</span>{/if}.</span>
		{#if !d.current}<Button variant="quiet" disabled={signingOut || offline} onclick={() => signOut(d.id)}>Sign out<span class="vh"> device {n + 1} of {devicesOrdered.length}, first used {dayMonthOf(d.firstUsed, zone)} at {zonedTime(d.firstUsed, zone)}</span></Button>{' '}{/if}
	</li>
{/snippet}

{#snippet zoneName(label: string)}{#each zoneParts(label) as p, i (i)}{#if i}<wbr />{/if}{p}{/each}{/snippet}

<svelte:head>
	<title>Stet, settings</title>
	<meta name="robots" content="noindex" />
	<!-- A3: the first date formatted in a zone loads that zone's data, about 70 ms on a slow phone.
	     Done here in a task of its own while the code is still on its way, it is no longer part of
	     the one long task that brings the page to life. The page's own text needs none of it. -->
	{@html `<script>setTimeout(function(){try{new Intl.DateTimeFormat("en-US",{timeZone:${JSON.stringify(view.settings.timezone).replace(/</g, '\\u003c')},year:"numeric",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23",timeZoneName:"short"}).formatToParts(0);new Intl.NumberFormat("en-GB").format(1)}catch(e){}})</` + `script>`}
</svelte:head>

{#snippet said(field: string, extra = '')}
	<p class="field-said {extra}" id="{field}-said">{#if errors[field]}{errors[field]}{:else if receipt?.field === field}{receipt.text}{#if receipt.undo}{' '}<Button variant="quiet" class="said-undo" onclick={undo}>Undo</Button>{/if}{/if}</p>
{/snippet}

{#snippet source(r: (typeof groups)[number]['rows'][number], group: string)}
	{const h = $derived(health(r))}
	<li class="source source--{h.state}" id="src-{r.id}">
		<div class="source-row">
			{#if canChange}
				<LightCheckbox id="src-{r.id}-on" checked={on(r.id)} onCheckedChange={(v) => { const id = r.id; edit(`source-${id}`, (s) => setSourceOn(s, id, v), () => `Changed: ${v ? 'on' : 'off'}.`); }} aria-invalid={!!errors[`source-${r.id}`]} aria-describedby="source-{r.id}-said" />
				<!-- a plain label: it names and presses the light checkbox, with nothing to set up per row (N3) -->
				<label for="src-{r.id}-on" class="source-name"><Name text={r.name} /></label>
			{:else}
				<!-- read-only: the value as text, not a control that cannot be used (H) -->
				<span class="source-name"><Name text={r.name} />{#if !on(r.id)}<span class="ro-off">, off</span>{/if}</span>
			{/if}
			{#if r.added && current.sourcesAdded.some((a) => a.id === r.id)}
				<Button variant="bare" class="source-remove" aria-haspopup="dialog" disabled={!canChange} onclick={(e) => confirmFirst(e, { title: `Remove ${r.name}?`, description: 'The next edition stops reading it. You can add it again later.', action: 'Remove', cancel: 'Keep it', run: () => remove(r.id, r.name, group) })}>Remove<span class="vh"> {r.name}</span></Button>
			{/if}
		</div>
		<p class="source-h" id="source-{r.id}-said">{#if errors[`source-${r.id}`]}<span class="source-err">{errors[`source-${r.id}`]}</span>{:else if receipt?.field === `source-${r.id}`}{receipt.text}{#if receipt.undo}{' '}<Button variant="quiet" class="said-undo" onclick={undo}>Undo</Button>{/if}{:else}{#if r.added}Added by you.{h.text ? ' ' : ''}{/if}{h.text}{/if}</p>
	</li>
{/snippet}

<RunningHead current="settings" />
<main id="content" class={['settings', { 'settings--ro': !canChange }]}>
	<div class="settings-head">
		<h1>Settings</h1>
		{#if owner === 'none' && !view.noData && !lockedOut}
			<!-- the read-only state first, above everything (review 4, l) -->
			{#if view.devicesUnknown}
				<!-- the list of devices could not be read: whether this one has the key is not known (impeccable app-7 a) -->
				<p class="settings-sub settings-sub--lead">You can read settings on this device. Stet could not read its list of signed-in devices, so whether this device has the owner key is not known. Try again in a moment; if it goes on, Stet's log says why.</p>
			{:else}
				<p class="settings-sub settings-sub--lead">You can read settings on this device. Enter the owner key to make changes or send links.</p>
			{/if}
			<div class="set-key" id="key">
				<OwnerKey onkeyed={keyed} />
			</div>
		{:else}
			<p class="settings-sub">What the next edition reads, and when it is ready.{#if canChange}{' '}Each change is saved as you make it.{/if}</p>
			{#if keyTaken && owner === 'ok'}<p class="notice notice--quiet" id="key-taken" tabindex="-1">The key is taken. This device can change settings and send links.</p>{/if}
		{/if}
		<!-- shown only when the service worker serves this page from the device (see service-worker/index.ts) -->
		<p class="notice notice--offline">{online ? 'This is the copy kept on this device' : 'No connection. This is the copy kept on this device'}: the settings as they were at <span class="nb">{zonedTime(offlineState.at ?? view.now, zone)}</span> on <span class="nb">{dayMonthOf(offlineState.at ?? view.now, zone)}.</span> {online ? 'Reload to change them.' : 'Changing them needs a connection.'}</p>
		{#if view.noData}
			<p class="notice">This server has no data folder set, so these are the defaults and nothing can be changed. Set <code>STET_DATA_DIR</code> where Stet runs.</p>
		{:else if view.keyTooShort}
			<p class="notice">Changes are off: the owner key set on this server is shorter than 24 characters, so it is not used. Set a longer <code>STET_OWNER_KEY</code> where Stet runs and start it again.</p>
		{:else if owner === 'off'}
			<p class="notice">Changes are off: this server has no owner key set. Set <code>STET_OWNER_KEY</code> where Stet runs and start it again; until then these settings can be read, not changed.</p>
		{:else if view.readOnlyLock}
			<p class="notice">Changes are off for now: another copy of Stet is writing to this data folder. Stop it, or start this one again once it has stopped.</p>
		{/if}
		{#if unreadable}
			<div class="notice set-unreadable" id="unreadable">
				<!-- only what the app knows: the pipeline reads the file on its own terms (app-7 6) -->
				<p>Stet's app could not read this file: <code>{view.settingsFile ?? 'reader/settings.json'}</code>{view.settingsFile ? '' : ' in the data folder'}. Changes are off here, so nothing is written over it. The settings below are the defaults, shown for reference.</p>
				<Problems problems={view.settingsProblems} file="settings.json" />
				{#if canReset}
					<p><Button variant="quiet" class="said-undo" aria-haspopup="dialog" onclick={(e) => confirmFirst(e, { title: 'Start again from the defaults?', description: 'Stet keeps the file it could not read beside the new one, named settings.unreadable- and the time, then saves these defaults in its place.', action: 'Start again', cancel: 'Keep the file', run: startAgain })}>Start again from the defaults</Button></p>
				{/if}
				<p class="field-said" role="status">{resetSaid}</p>
			</div>
		{:else if view.from === 'defaults' && !view.noData && !changedOnce}
			<p class="notice notice--quiet">Nothing has been changed yet: these are the defaults.</p>
		{/if}
		{#if conflict}
			<div class="notice set-conflict" role="alert">
				<p>Not changed: these settings were changed on another device first. They are shown as they are now.</p>
				{#if conflict.diff.length}<ul>{#each conflict.diff as d, i (i)}<li>{d}</li>{/each}</ul>{/if}
				{#if conflict.waiting.length}
					<p>{conflict.waiting.length === 1 ? 'Your change was' : `Your ${conflict.waiting.length} changes were`} not made. <Button variant="quiet" class="said-undo" onclick={() => { conflict = null; queue.reapply(); }}>Make {conflict.waiting.length === 1 ? 'it' : 'them'} again</Button> <Button variant="quiet" class="said-undo" onclick={() => { conflict = null; queue.dismiss(); }}>Leave {conflict.waiting.length === 1 ? 'it' : 'them'}</Button></p>
				{/if}
			</div>
		{/if}
		<nav class="settings-toc" aria-label="On this page">
			<ul>
				{#each contents as [id, name] (id)}<li><a href="#{id}" aria-current={here === id ? 'location' : undefined}><span class="toc-name">{name}</span></a></li>{/each}
			</ul>
		</nav>
		<!-- "Jump to" is navigation: words and a chevron that open the sections as links (H, N3) -->
		<nav class="settings-jump" aria-label="Jump to a section">
			<Button variant="bare" class="jump-trigger" aria-expanded={!!opened.jump} aria-controls="fold-jump" data-state={opened.jump ? 'open' : 'closed'} onclick={() => (opened.jump = !opened.jump)}>Jump to<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4.5 6 8.5 10 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg></Button>
			<ul class="jump-list" id="fold-jump" hidden={!opened.jump}>
				{#each contents as [id, name] (id)}<li><a href="#{id}" onclick={(e) => { e.preventDefault(); opened.jump = false; jump(id); }}>{name}</a></li>{/each}
			</ul>
		</nav>
	</div>

	<section class="set-section" id="edition" aria-labelledby="edition-h">
		<h2 id="edition-h" tabindex="-1">The edition</h2>
		<p class="set-now">{editionSummary(current, new Date(view.now))}</p>
		{#if canChange}
		<div class="field field--narrow">
			<span class="field-label" id="time-l">Ready by</span>
			<TimeInput id="time" labelledby="time-l" value={current.time} describedby="time-said" invalid={!!errors.time} disabled={!canChange} onchange={(v) => edit('time', (s) => setTime(s, v), (n) => `Changed: ready by ${n.time}.`)} onincomplete={() => { const t = `Not a time: it is back to ${current.time}, unchanged. Type it as 09:30 or 0930.`; errors = { ...errors, time: t }; receipt = null; announce = t; }} onvalid={() => { if (errors.time) { const { time: _gone, ...rest } = errors; errors = rest; } }} />
			{@render said('time')}
		</div>
		<div class="field">
			<Label for="timezone" id="timezone-l">Time zone</Label>
			<!-- the list opens in the page, under the field: no floating layer to set up, so it
			     opens at once (N2); Escape or a choice closes it and focus goes back to the field -->
			<LightTrigger id="timezone" aria-describedby="timezone-said" aria-labelledby="timezone-l timezone" class="zone-trigger" expanded={zoneOpen} controls="zone-panel" onopen={() => (zoneOpen ? closeZones(true) : openZones())}><span aria-hidden="true">{@render zoneName(zoneNow)}</span>{' '}<span class="vh">{zoneNow}</span></LightTrigger>
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="zone-panel" id="zone-panel" hidden={!zoneOpen} onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); closeZones(true); } }}>
				{#if zoneOpen}
					{#if ZoneList}
						<ZoneList zones={view.zones} current={current.timezone} bind:search={zoneSearch} focus={zoneFocus} onpick={(id) => { closeZones(true); edit('timezone', (s) => setZone(s, id), () => 'Changed. Times are now in this zone.'); }} />
					{:else}
						<!-- the field at once; what is typed is kept and filters the list when it comes (A2) -->
						<div class="list-search"><Input id="zone-find" class={searchClass} placeholder="Type a city or zone" aria-label="Find a time zone" autocomplete="off" bind:value={zoneSearch} /></div>
						<p class="zone-wait">Getting the zones.</p>
					{/if}
				{/if}
			</div>
			{@render said('timezone')}
		</div>
		<div class="field field--narrow">
			<Label for="depth" id="depth-l">Stories in an edition</Label>
			{#if !up.depth || !ValueSelect}
				<LightTrigger id="depth" aria-labelledby="depth-l depth" aria-describedby="depth-help depth-said" class="depth-trigger" onwake={preloadSelect} onpress={() => void wake('depth', { press: true })} oncancel={() => (want.depth = false)}>{current.depth}</LightTrigger>
			{:else}
			<ValueSelect id="depth" labelledby="depth-l depth" describedby="depth-help depth-said" class="depth-trigger" value={String(current.depth)} shown={String(current.depth)} items={DEPTHS.map((n) => ({ value: n, label: n }))} open={!!want.depth} onchange={(v) => edit('depth', (s) => setDepth(s, Number(v)), (n) => `Changed: at most ${n.depth} stories.`)} />
			{/if}
			<p class="field-help" id="depth-help">Quiet days may have fewer stories.</p>
			{@render said('depth')}
		</div>
		{:else}
			<!-- read-only: the values as labelled text (H) -->
			<dl class="set-values">
				<div><dt>Ready by</dt><dd>{current.time}</dd></div>
				<div><dt>Time zone</dt><dd>{@render zoneName(zoneNow)}</dd></div>
				<div><dt>Stories in an edition</dt><dd>At most {current.depth}</dd></div>
			</dl>
		{/if}
		<p class="set-fact">
			{#if view.status.state === 'ok' && view.status.value}{runWords(view.status.value, zone)}
			{:else if view.status.state === 'damaged'}The record of the last run failed its checks, so how it went is not known.
			{:else}No run has been recorded yet.{/if}
		</p>
		{#if view.status.state === 'damaged' && view.status.problems}<Problems problems={view.status.problems} file="status.json" />{/if}
	</section>

	<section class="set-section" id="topics" aria-labelledby="topics-h">
		<h2 id="topics-h" tabindex="-1">Topics</h2>
		<p class="set-now">{onN.length} of {current.topics.length} topics on.</p>
		<p class="set-intro" id="topics-help">Stories are chosen for the topics that are on, one to five at a time. Each topic's words are what Stet looks for.</p>
		<ol class="topics">
			{#each current.topics as t, i (i)}
				<li class={['topic', { 'topic--off': !t.on }]}>
					<div class="topic-row">
						{#if canChange}
							<LightCheckbox id="on-{i}" checked={t.on} onCheckedChange={(v) => edit(`on-${i}`, (s) => setTopicOn(s, i, v), (n) => `Changed: ${n.topics[i].on ? 'on' : 'off'}.`)} aria-invalid={!!errors[`on-${i}`]} aria-describedby="on-{i}-said topic-{i}-words" />
							<label for="on-{i}" class="topic-name">{t.name}</label>
						{:else}
							<span class="topic-name">{t.name}{#if !t.on}<span class="ro-off">, off</span>{/if}</span>
						{/if}
						{#if canChange}<Button variant="bare" class="topic-open" aria-expanded={!!opened[`topic-${i}`]} aria-controls="fold-topic-{i}" data-state={opened[`topic-${i}`] ? 'open' : 'closed'} onclick={() => (opened[`topic-${i}`] = !opened[`topic-${i}`])}>Edit<span class="vh"> {t.name}</span></Button>{/if}
					</div>
					<p class="topic-words" id="topic-{i}-words">{t.keywords.length ? t.keywords.join(', ') : 'No words yet.'}</p>
					{@render said(`on-${i}`, 'topic-said')}
						<div class="topic-fields" id="fold-topic-{i}" hidden={!opened[`topic-${i}`]}>
							{#if opened[`topic-${i}`]}
							<div class="field">
								<Label for="name-{i}">Name<span class="vh"> of the topic {t.name}</span></Label>
								<Input id="name-{i}" maxlength={28} value={t.name} disabled={!canChange} aria-invalid={!!errors[`name-${i}`]} aria-describedby="name-{i}-said" onchange={(e) => { const v = e.currentTarget.value; edit(`name-${i}`, (s) => renameTopic(s, i, v), () => 'Changed: the topic is renamed.'); }} />
								{@render said(`name-${i}`)}
							</div>
							<div class="field">
								<Label for="words-{i}">Words, separated by commas<span class="vh">, for {t.name}</span></Label>
								<Textarea id="words-{i}" rows={2} value={keywordsText(t.keywords)} disabled={!canChange} aria-invalid={!!errors[`words-${i}`]} aria-describedby="words-{i}-said" onchange={(e) => { const v = e.currentTarget.value; edit(`words-${i}`, (s) => setKeywords(s, i, v), (n) => `Changed: ${n.topics[i]?.name} looks for ${plural(n.topics[i]?.keywords.length ?? 0, 'word', 'words')}.`); }} />
								{@render said(`words-${i}`)}
							</div>
							{/if}
						</div>
				</li>
			{/each}
		</ol>
	</section>

	<section class="set-section" id="sources" aria-labelledby="sources-h">
		<h2 id="sources-h" tabindex="-1">Sources</h2>
		<p class="set-now">
			{plural(total, 'source', 'sources')}{offCount ? `, ${offCount} off` : ''}.{#if known}{' '}{failing.length ? `${failing.length} failing` : 'None failing'}{quiet.length ? `, ${quiet.length} publishing less often` : ''}.{/if}
		</p>
		<p class="set-intro">
			{#if view.catalog.state === 'ok' && view.catalog.generatedAt}Last checked <span class="nb">{dayMonthOf(view.catalog.generatedAt, zone)}</span> at <span class="nb">{zonedTime(view.catalog.generatedAt, zone)}.</span>
			{:else if view.catalog.state === 'damaged'}The list of sources from the last run failed its checks, so how each one did is not known.
			{:else}No run has listed the sources yet, so how each one does is not known.{/if}
		</p>
		{#if view.catalog.state === 'damaged' && view.catalog.problems}<Problems problems={view.catalog.problems} file="catalog.json" />{/if}
		{#if failing.length}
			<div class="set-look">
				<h3>Failing</h3>
				<ul>
					{#each failing as { r, d } (r.id)}<li><a href="#src-{r.id}"><Name text={r.name} /></a><span class="set-look-d"><span class="vh">: </span>{d!.line}<span class="set-look-last">{d!.last}</span></span></li>{/each}
				</ul>
			</div>
		{/if}
		{#if quiet.length}
			<div class="set-look set-look--quiet">
				<h3>Publishing less often</h3>
				<ul>
					{#each quiet as { r, d } (r.id)}<li><a href="#src-{r.id}"><Name text={r.name} /></a><span class="set-look-d"><span class="vh">: </span>{d!.line}<span class="set-look-last">{d!.last}</span></span></li>{/each}
				</ul>
			</div>
		{/if}

		{#if canChange}
		<form class="set-add" novalidate onsubmit={add} aria-labelledby="add-h">
			<h3 id="add-h">Add a source</h3>
			<div class="field field--kind">
				<Label for="add-type" id="add-type-l">Kind of source</Label>
				{#if !up.kind || !ValueSelect}
					<LightTrigger id="add-type" aria-labelledby="add-type-l add-type" onwake={preloadSelect} onpress={() => void wake('kind', { press: true })} oncancel={() => (want.kind = false)}>{KINDS.find((k) => k.value === addType)?.label}</LightTrigger>
				{:else}
				<ValueSelect id="add-type" labelledby="add-type-l add-type" value={addType} shown={KINDS.find((k) => k.value === addType)?.label ?? ''} items={KINDS} open={!!want.kind} onchange={(v) => (addType = v as AddedType)} />
				{/if}
			</div>
			<div class="field">
				<Label for="add-url">Address</Label>
				<Input id="add-url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" disabled={!canChange} bind:value={addUrl} aria-invalid={!!errors.url} aria-describedby="add-url-help url-said" oninput={() => errors.url && (errors = { ...errors, url: '' })} />
				<!-- the hint and what went wrong share one place, two lines kept: nothing under it moves when it speaks (F14) -->
				<div class="field-slot">
					<p class={['field-help', { 'field-slot-gone': !!errors.url || receipt?.field === 'url' }]} id="add-url-help">{ADD_HELP[addType]}</p>
					{@render said('url')}
				</div>
			</div>
			<div class="field">
				<Label for="add-name">Name <span class="field-opt">(optional)</span></Label>
				<Input id="add-name" maxlength={80} autocomplete="off" disabled={!canChange} bind:value={addName} aria-invalid={!!errors.name} aria-describedby="name-said" />
				{@render said('name')}
			</div>
			<Button type="submit" disabled={!canChange}>Add</Button>
		</form>
		{/if}

		<h3 class="vh">Sources on and off</h3>
		<!-- what became of a removed source is said here: its row is gone (review 4, k) -->
		<p class="field-said" id="removed-said" tabindex="-1">{#if receipt?.field.startsWith('removed-')}{receipt.text}{#if receipt.undo}{' '}<Button variant="quiet" class="said-undo" onclick={undo}>Undo</Button>{/if}{:else if Object.keys(errors).find((k) => k.startsWith('removed-'))}{errors[Object.keys(errors).find((k) => k.startsWith('removed-'))!]}{/if}</p>
		{#each groups as g (g.key)}
			{const shown = $derived(g.rows.filter((r) => !plainAtLoad(r)))}
			{const rest = $derived(g.rows.filter((r) => plainAtLoad(r)))}
			<h3 class="set-group-h" id="group-{g.key}" tabindex="-1">{g.name}<span class="vh">,</span><span class="set-n">{g.rows.length}</span></h3>
			{#if shown.length}
				<ul class="sources">
					{#each shown as r (r.id)}{@render source(r, g.key)}{/each}
				</ul>
			{/if}
			{#if rest.length}
				<div class="sources-rest">
					{@render opener(g.key, 'sources-open', `${shown.length ? `The other ${rest.length}` : rest.length === 1 ? 'The one source' : `All ${rest.length}`}, read on the last run`)}
					<div class="sources-rest-body" id="fold-{g.key}" data-state={opened[g.key] ? 'open' : 'closed'} hidden={!opened[g.key]}>
						<!-- the rows of a closed fold are made when it opens (N3); without JavaScript, their names -->
						{#if opened[g.key]}
							<ul class="sources">
								{#each rest as r (r.id)}{@render source(r, g.key)}{/each}
							</ul>
						{:else}
							<noscript><ul class="sources sources--names">{#each rest as r (r.id)}<li class="source"><span class="source-name"><Name text={r.name} /></span></li>{/each}</ul></noscript>
						{/if}
					</div>
				</div>
			{/if}
		{/each}
	</section>

	<section class="set-section" id="links" aria-labelledby="links-h">
		<h2 id="links-h" tabindex="-1">Sending links</h2>
		<p class="set-now">Send a link for Stet to read on its next run.{#if sent.length}{' '}{plural(sent.length, 'link', 'links')} sent{waitingN ? `, ${waitingN} waiting` : ''}{failedN ? `, ${failedN} could not be read` : ''}.{/if}</p>
		<SendLink owner={view.noData || lockedOut ? 'off' : owner === 'unknown' ? (hasKeyHere ? 'ok' : 'none') : owner} installation={view.installation ?? null} id="settings-send" label="Send a link" />

		{#if kept.length}
			<h3>Waiting to send from this device</h3>
			<ul class="sent">
				{#each kept as k (`${k.installation} ${k.url}`)}
					<li class="sent-row">
						<a class="sent-url" href={k.url}>{shortAddress(k.url)}</a>
						{#if k.installation && k.installation === view.installation}
							<p class="sent-h">Kept <span class="nb">{dayMonthOf(k.at, zone)}</span> at <span class="nb">{zonedTime(k.at, zone)}.</span> It is sent when there is a connection and this device has the key.</p>
						{:else}
							<p class="sent-h">Kept <span class="nb">{dayMonthOf(k.at, zone)}</span> {k.installation ? 'for another Stet that answered at this address' : 'before this device knew which Stet it was for'}, so it is sent here only if you say so.</p>
							<p class="sent-ask"><Button variant="quiet" onclick={() => sendHere(k)}>Send it here</Button><Button variant="quiet" onclick={() => forget(k)}>Remove</Button></p>
						{/if}
					</li>
				{/each}
			</ul>
			<p class="field-said" role="status">{keptSaid}</p>
		{/if}
		<h3>Links you sent</h3>
		{#if sent.length}
			<ul class="sent">
				{#each sent as l (l.url)}
					<li class="sent-row">
						<!-- named by its page's title when known, else its host and a short path; the whole address is the link (E) -->
						<a class="sent-url" href={l.url}>{#if l.title}<Inline text={l.title} />{:else}{shortAddress(l.url)}{/if}</a>
						<p class="sent-h"><span class="sent-state" data-status={l.status}>{l.words}</span> Sent <span class="nb">{dayMonthOf(l.addedAt, zone)}.</span></p>
						{#if l.note}<p class="sent-note">Your note: {l.note}</p>{/if}
						{#if l.place}<p class="sent-place"><a href={l.place.href}>{l.place.text}</a></p>{/if}
					</li>
				{/each}
			</ul>
			{#if view.links.state === 'missing'}<p class="set-fact">No run has read the links yet.</p>{:else if view.links.state === 'damaged'}<p class="set-fact">What became of each link is not known: the run's record of them failed its checks.</p>{/if}
		{:else}
			<p class="set-fact">None yet.</p>
		{/if}
		{#if view.links.damagedLines}<p class="set-fact">{plural(view.links.damagedLines, 'line', 'lines')} in the list of sent links could not be read and {view.links.damagedLines === 1 ? 'is' : 'are'} left out.</p>{/if}

		<h3>Sending from another app</h3>
		<div class="send-ways">
			<div class="send-way">
				{@render opener('iphone', 'send-way-open', 'From an iPhone or iPad')}
				<div class="send-way-body" id="fold-iphone" data-state={opened['iphone'] ? 'open' : 'closed'} hidden={!opened['iphone']}>
					<ol class="steps">
						<li>In Shortcuts, make a new shortcut. In its details, switch on Show in Share Sheet, and let it take URLs.</li>
						<li>Add the action URL Encode, with the Shortcut Input.</li>
						<li>Add the action Text, and type the address below followed by the encoded text.</li>
						<li>Add the action Open URLs, with that text.</li>
						<li>Name it Send to Stet. Share any page to it; the first time, enter the owner key on the page that opens, in Safari.</li>
					</ol>
					<div class="send-address">
						<code id="share-address">{origin}/share?url=</code>
						<Button variant="quiet" onclick={copy} aria-describedby="copy-said">Copy<span class="vh"> the address</span></Button>
					</div>
					<p class="field-said" id="copy-said" role="status">{copied}</p>
				</div>
			</div>
			<div class="send-way">
				{@render opener('android', 'send-way-open', 'From Android')}
				<div class="send-way-body" id="fold-android" data-state={opened['android'] ? 'open' : 'closed'} hidden={!opened['android']}>
					<p>In Chrome, add Stet to the home screen. Stet then appears in the share sheet: share a page to it.</p>
				</div>
			</div>
			<div class="send-way">
				{@render opener('computer', 'send-way-open', 'From a browser on a computer')}
				<div class="send-way-body" id="fold-computer" data-state={opened['computer'] ? 'open' : 'closed'} hidden={!opened['computer']}>
					<p>Drag this link to your bookmarks bar: <a class="bookmarklet" href={bookmarklet} draggable="true" onclick={(e) => e.preventDefault()}>Send to Stet</a>. On any page, choose it, and Stet asks you to confirm the page's link.</p>
				</div>
			</div>
		</div>
	</section>

	<section class="set-section" id="limits" aria-labelledby="limits-h">
		<h2 id="limits-h" tabindex="-1">What Stet cannot follow</h2>
		{#if view.catalog.limits.length}
			<ul class="limits">
				{#each view.catalog.limits as l, i (i)}<li>{l}</li>{/each}
			</ul>
		{:else}
			<p class="set-fact">The next run says what it cannot follow, and why. It is listed here then.</p>
		{/if}
	</section>

	<section class="set-section" id="device" aria-labelledby="device-h">
		<h2 id="device-h" tabindex="-1">This device</h2>
		{#if view.noData}
			<p class="set-fact">Nothing can be changed on this server.</p>
		{:else if view.keyTooShort || owner === 'off'}
			<p class="set-fact">Changes are off on this server, on every device.</p>
		{:else if owner === 'unknown'}
			<p class="set-fact">Whether this device has the owner key is known once the page loads again with a connection.</p>
		{:else if owner === 'ok'}
			<p class="set-fact">This device has the owner key: it can change settings and send links.</p>
			{#if view.devices?.length}
				<h3>Devices with the key</h3>
				<!-- this device and the five used most recently; the others under a fold (app-6, E) -->
				<ul class="devices">
					{#each devicesShown as d (d.id)}{@render device(d)}{/each}
				</ul>
				{#if devicesMore.length}
					<div class="devices-more">
						{@render opener('devices', 'devices-open', `${plural(devicesMore.length, 'other device', 'other devices')}, used less recently`)}
						<ul class="devices" id="fold-devices" hidden={!opened.devices}>
							{#if opened.devices}{#each devicesMore as d (d.id)}{@render device(d)}{/each}{/if}
						</ul>
					</div>
				{/if}
			{/if}
			<div class="device-actions">
				<Button variant="quiet" disabled={signingOut || offline} onclick={() => signOut('this')}>Sign out this device</Button>
				{#if devicesOrdered.length > 1}<Button variant="bare" class="device-all" aria-haspopup="dialog" disabled={signingOut || offline} onclick={(e) => confirmFirst(e, { title: 'Sign out all other devices?', description: 'Every device but this one needs the owner key again before it can change settings or send links.', action: 'Sign out the others', cancel: 'Keep them', run: () => signOut('others') })}>Sign out all other devices</Button>{/if}
			</div>
		{:else}
			{#if view.devicesUnknown}<p class="set-fact">Whether this device has the owner key is not known: Stet could not read its list of signed-in devices.</p>
			{:else}<p class="set-fact">This device does not have the owner key. <a href="#key">Enter it</a> at the top of this page.</p>{/if}
		{/if}
	</section>
	<p class="vh" aria-live="polite">{announce}</p>
	{#if Confirm && ask}<Confirm title={ask.title} description={ask.description} action={ask.action} cancel={ask.cancel} onaction={ask.run} from={ask.from} onclose={() => (ask = null)} />{/if}
</main>
