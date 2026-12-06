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
	import '$lib/styles/forms.css';
	import '$lib/styles/settings.css';
	import { onMount, tick, untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import RunningHead from '$lib/components/RunningHead.svelte';
	import OwnerKey from '$lib/components/OwnerKey.svelte';
	import SendLink from '$lib/components/SendLink.svelte';
	import Problems from '$lib/components/Problems.svelte';
	import Name from '$lib/components/Name.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Checkbox } from '$lib/components/ui/checkbox/index.js';
	import { TimeField } from '$lib/components/ui/time-field/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import * as Popover from '$lib/components/ui/popover/index.js';
	import * as Command from '$lib/components/ui/command/index.js';
	import * as Collapsible from '$lib/components/ui/collapsible/index.js';
	import * as AlertDialog from '$lib/components/ui/alert-dialog/index.js';
	import { saved } from '$lib/save/saved.svelte.ts';
	import { offline as offlineState } from '$lib/offline.svelte.ts';
	import type { Settings, SourceStatus } from '$shared/settings.ts';
	import type { AddedType } from '$shared/settings.ts';
	import { addSource, diagnosis, healthWords, keywordsText, nextReady, removeSource, renameTopic, runWords, setDepth, setKeywords, setSourceOn, setTime, setTopicOn, setZone, type Change } from '$lib/settings/model.ts';
	import { SettingsQueue, type Edit, type PutResult } from '$lib/settings/queue.ts';
	import { groupSources } from '$lib/settings/view.ts';
	import { outbox } from '$lib/send.ts';
	import type { Kept } from '$lib/outbox.ts';
	import { dayMonthOf, plural, zonedTime } from '$lib/edition/format.ts';

	let { data } = $props();
	const view = $derived(data.view);

	// ------------------------------------------------------------------ what the page holds

	// The queue holds what the server last acknowledged and the changes on their way
	// (queue.ts); the page shows the one with the other applied.
	const queue = new SettingsQueue({ settings: untrack(() => data.view.settings), revision: untrack(() => data.view.revision) }, put, {
		ack: (e, before, now) => {
			receipt = { field: e.field, text: e.said(now), undo: undoOf(e, before) };
			announce = receipt.text;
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
			conflict = null;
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
	const lockedOut = $derived(!!view.keyTooShort || !!view.readOnlyLock);
	const canChange = $derived(owner === 'ok' && !view.noData && !offline && !lockedOut);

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
		if (res.status === 401) void invalidateAll();
		return { ok: false, gone: res.status === 401 || res.status === 503, fields: body.fields, text: body.message ?? 'Not changed. Try again.' };
	}

	/** A change to one field: said beside it when it does not fit, saved at once when it does. */
	function edit(field: string, apply: (s: Settings) => Change, said: (next: Settings) => string = () => 'Changed.'): boolean {
		// a control may report its change from inside one of its own effects; nothing read
		// here may make that effect run again. `apply` runs later, inside the derived view of
		// the settings: it must close over plain values, never over the page's state (an each
		// block's row is state), or that view would depend on itself.
		return untrack(() => editNow(field, apply, said));
	}
	function editNow(field: string, apply: (s: Settings) => Change, said: (next: Settings) => string): boolean {
		const e: Edit = { field, apply, said };
		const { [field]: _gone, ...rest } = errors;
		errors = rest;
		const c = queue.push(e);
		if (c.error !== undefined) {
			errors = { ...errors, [field]: c.error };
			receipt = null;
			announce = c.error;
			return false;
		}
		conflict = null;
		if (receipt?.field !== field) receipt = null;
		return true;
	}

	/** Taking a change back is a change too: the field as it was before, on top of what is there now. */
	function undoOf(e: Edit, before: Settings): Edit | undefined {
		const f = e.field;
		const back = (apply: (s: Settings) => Change): Edit => ({ field: f, apply, said: () => 'Undone.' });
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
		edit(u.field, u.apply, u.said);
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
	const looks = $derived(known ? groups.flatMap((g) => g.rows).flatMap((r) => (on(r.id) && r.seen ? [{ r, d: diagnosis({ ...r.seen, on: true }, zone) }] : [])).filter((x) => x.d) : []);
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
	// a zone is found by any part of its name, as typed: "york" finds New York and nothing else
	const zoneFilter = (value: string, search: string, keywords?: string[]) => (`${value} ${(keywords ?? []).join(' ')}`.toLowerCase().replace(/_/g, ' ').includes(search.trim().toLowerCase().replace(/_/g, ' ')) ? 1 : 0);
	const zoneNow = $derived(view.zones.find((z) => z.id === current.timezone)?.label ?? current.timezone);
	const DEPTHS = ['3', '4', '5', '6', '7', '8', '9'];

	// ------------------------------------------------------------------ the key and the devices

	// (a key entered without JavaScript comes back as ?key=ok)
	let keyTaken = $state(untrack(() => page.url.searchParams.get('key') === 'ok'));
	async function keyed() {
		await invalidateAll();
		void saved.sync();
		// the key section is gone: say so where it was, and put focus there (review 4, F12)
		keyTaken = true;
		announce = 'The key is taken. This device can change settings and send links.';
		await tick();
		document.getElementById('key-taken')?.focus();
	}
	let signingOut = $state(false);
	async function signOut(which: 'this' | 'all' | string) {
		signingOut = true;
		try {
			const q = which === 'this' ? '' : which === 'all' ? '?all=1' : `?device=${encodeURIComponent(which)}`;
			await fetch(`/api/owner${q}`, { method: 'DELETE', credentials: 'same-origin' });
		} finally {
			signingOut = false;
			await invalidateAll();
			void saved.sync();
		}
	}

	// ------------------------------------------------------------------ sending links

	// the address this page was reached at, as the reader's browser sees it
	// the address this page was reached at: the server's idea of it at first, then the
	// browser's own, which is the one a phone or a bookmark must use (review 4, F1, m)
	let origin = $state(untrack(() => data.view.origin));
	onMount(() => (origin = location.origin));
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
	let jumpTo = $state('');
</script>

<svelte:head>
	<title>Stet, settings</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#snippet said(field: string, extra = '')}
	<p class="field-said {extra}" id="{field}-said">{#if errors[field]}{errors[field]}{:else if receipt?.field === field}{receipt.text}{#if receipt.undo}{' '}<Button variant="quiet" class="said-undo" onclick={undo}>Undo</Button>{/if}{/if}</p>
{/snippet}

{#snippet source(r: (typeof groups)[number]['rows'][number], group: string)}
	{@const h = health(r)}
	<li class="source source--{h.state}" id="src-{r.id}">
		<div class="source-row">
			<Checkbox id="src-{r.id}-on" checked={on(r.id)} onCheckedChange={(v) => { const id = r.id; edit(`source-${id}`, (s) => setSourceOn(s, id, v), () => `Changed: ${v ? 'on' : 'off'}.`); }} disabled={!canChange} aria-invalid={!!errors[`source-${r.id}`]} aria-describedby="source-{r.id}-said" />
			<Label for="src-{r.id}-on" class="source-name"><Name text={r.name} /></Label>
			{#if r.added && current.sourcesAdded.some((a) => a.id === r.id)}
				<AlertDialog.Root>
					<AlertDialog.Trigger class="source-remove" disabled={!canChange}>Remove<span class="vh"> {r.name}</span></AlertDialog.Trigger>
					<AlertDialog.Content>
						<AlertDialog.Title>Remove {r.name}?</AlertDialog.Title>
						<AlertDialog.Description>The next edition stops reading it. You can add it again later.</AlertDialog.Description>
						<AlertDialog.Footer>
							<AlertDialog.Action onclick={() => remove(r.id, r.name, group)}>Remove</AlertDialog.Action>
							<AlertDialog.Cancel>Keep it</AlertDialog.Cancel>
						</AlertDialog.Footer>
					</AlertDialog.Content>
				</AlertDialog.Root>
			{/if}
		</div>
		<p class="source-h" id="source-{r.id}-said">{#if errors[`source-${r.id}`]}<span class="source-err">{errors[`source-${r.id}`]}</span>{:else if receipt?.field === `source-${r.id}`}{receipt.text}{#if receipt.undo}{' '}<Button variant="quiet" class="said-undo" onclick={undo}>Undo</Button>{/if}{:else}{#if r.added}Added by you.{h.text ? ' ' : ''}{/if}{h.text}{/if}</p>
	</li>
{/snippet}

<RunningHead current="settings" />
<main id="content" class="settings">
	<div class="settings-head">
		<h1>Settings</h1>
		{#if owner === 'none' && !view.noData && !lockedOut}
			<!-- the read-only state first, above everything (review 4, l) -->
			<p class="settings-sub settings-sub--lead">You can read settings on this device. Enter the owner key to make changes or send links.</p>
			<div class="set-key" id="key">
				<OwnerKey onkeyed={keyed} />
			</div>
		{:else}
			<p class="settings-sub">What the next edition reads, and when it is ready. Each change is saved as you make it.</p>
			{#if keyTaken && owner === 'ok'}<p class="notice notice--quiet" id="key-taken" tabindex="-1">The key is taken. This device can change settings and send links.</p>{/if}
		{/if}
		<!-- shown only when the service worker serves this page from the device (see service-worker.ts) -->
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
		{#if view.settingsProblems.length}
			<p class="notice">The settings file failed its checks, so these are the defaults. The next change you make replaces it.</p>
			<Problems problems={view.settingsProblems} file="settings.json" />
		{:else if view.from === 'defaults' && !view.noData && !changedOnce}
			<p class="notice notice--quiet">Nothing has been changed yet: these are the defaults.</p>
		{/if}
		{#if conflict}
			<div class="notice set-conflict" role="alert">
				<p>Not changed: these settings were changed on another device first. They are shown as they are now.</p>
				{#if conflict.diff.length}<ul>{#each conflict.diff as d, i (i)}<li>{d}</li>{/each}</ul>{/if}
				{#if conflict.waiting.length}
					<p>{conflict.waiting.length === 1 ? 'Your change was' : `Your ${conflict.waiting.length} changes were`} not made. <Button variant="quiet" class="said-undo" onclick={() => { const w = conflict!.waiting; conflict = null; queue.reapply(w); }}>Make {conflict.waiting.length === 1 ? 'it' : 'them'} again</Button></p>
				{/if}
			</div>
		{/if}
		<nav class="settings-toc" aria-label="On this page">
			<ul>
				{#each contents as [id, name] (id)}<li><a href="#{id}" aria-current={here === id ? 'location' : undefined}>{name}</a></li>{/each}
			</ul>
		</nav>
		<div class="settings-jump">
			<Select.Root type="single" bind:value={jumpTo} onValueChange={(v) => { if (v) jump(v); jumpTo = ''; }}>
				<Select.Trigger aria-label="Jump to a section" class="jump-trigger">Jump to</Select.Trigger>
				<Select.Content>
					{#each contents as [id, name] (id)}<Select.Item value={id} label={name} />{/each}
				</Select.Content>
			</Select.Root>
		</div>
	</div>

	<section class="set-section" id="edition" aria-labelledby="edition-h">
		<h2 id="edition-h" tabindex="-1">The edition</h2>
		<p class="set-now">Ready by {current.time}, {zoneNow.split(', ')[0]} time, with at most {current.depth} stories. The next should be ready on {nextReady(current, new Date(view.now))}.</p>
		<div class="field field--narrow">
			<span class="field-label" id="time-l">Ready by</span>
			<TimeField id="time" label="Ready by" value={current.time} describedby="time-said" invalid={!!errors.time} disabled={!canChange} onchange={(v) => edit('time', (s) => setTime(s, v), (n) => `Changed: ready by ${n.time}.`)} />
			{@render said('time')}
		</div>
		<div class="field">
			<Label for="timezone" id="timezone-l">Time zone</Label>
			<Popover.Root bind:open={zoneOpen}>
				<Popover.FieldTrigger id="timezone" disabled={!canChange} aria-describedby="timezone-said" aria-labelledby="timezone-l timezone" class="zone-trigger">{zoneNow}</Popover.FieldTrigger>
				<Popover.Content class="zone-pop">
					<Command.Root label="Time zones" filter={zoneFilter} disableInitialScroll>
						<Command.Input placeholder="Type a city or zone" aria-label="Find a time zone" />
						<Command.List>
							<Command.Empty>No zone by that name.</Command.Empty>
							{#each view.zones as z (z.id)}
								<Command.Item value={z.label} keywords={[z.id]} chosen={z.id === current.timezone} onSelect={() => { const id = z.id; zoneOpen = false; edit('timezone', (s) => setZone(s, id), () => 'Changed. Times are now in this zone.'); }}>{z.label}</Command.Item>
							{/each}
						</Command.List>
					</Command.Root>
				</Popover.Content>
			</Popover.Root>
			{@render said('timezone')}
		</div>
		<div class="field field--narrow">
			<Label for="depth" id="depth-l">Stories in an edition</Label>
			<Select.Root type="single" value={String(current.depth)} disabled={!canChange} onValueChange={(v) => edit('depth', (s) => setDepth(s, Number(v)), (n) => `Changed: at most ${n.depth} stories.`)}>
				<Select.Trigger id="depth" aria-labelledby="depth-l depth" aria-describedby="depth-help depth-said" class="depth-trigger">{current.depth}</Select.Trigger>
				<Select.Content>
					{#each DEPTHS as n (n)}<Select.Item value={n} label={n} />{/each}
				</Select.Content>
			</Select.Root>
			<p class="field-help" id="depth-help">The edition's depth: at most this many stories. A quiet day has fewer; Stet does not pad.</p>
			{@render said('depth')}
		</div>
		<p class="set-fact">
			{#if view.status.state === 'ok' && view.status.value}{runWords(view.status.value, zone)}
			{:else if view.status.state === 'damaged'}The record of the last run failed its checks, so how it went is not known.
			{:else}No run has been recorded yet.{/if}
		</p>
		{#if view.status.state === 'damaged' && view.status.problems}<Problems problems={view.status.problems} file="status.json" />{/if}
	</section>

	<section class="set-section" id="topics" aria-labelledby="topics-h">
		<h2 id="topics-h" tabindex="-1">Topics</h2>
		<p class="set-now">{onN.length} of {current.topics.length} topics on: {onN.map((t) => t.name).join(', ')}.</p>
		<p class="set-intro" id="topics-help">Stories are chosen for the topics that are on, one to five at a time. Each topic's words are what Stet looks for.</p>
		<ol class="topics">
			{#each current.topics as t, i (i)}
				<li class="topic" class:topic--off={!t.on}>
					<div class="topic-row">
						<Checkbox id="on-{i}" bind:checked={() => t.on, (v) => edit(`on-${i}`, (s) => setTopicOn(s, i, v), (n) => `Changed: ${n.topics[i].on ? 'on' : 'off'}.`)} disabled={!canChange} aria-invalid={!!errors[`on-${i}`]} aria-describedby="on-{i}-said topic-{i}-words" />
						<Label for="on-{i}" class="topic-name">{t.name}</Label>
					</div>
					<p class="topic-words" id="topic-{i}-words">{t.keywords.length ? t.keywords.join(', ') : 'No words yet.'}</p>
					{@render said(`on-${i}`, 'topic-said')}
					<Collapsible.Root class="topic-edit">
						<Collapsible.Trigger class="disclose" disabled={!canChange}><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>Edit<span class="vh"> {t.name}</span></span></Collapsible.Trigger>
						<Collapsible.Content class="topic-fields">
							<div class="field">
								<Label for="name-{i}">Name<span class="vh"> of the topic {t.name}</span></Label>
								<Input id="name-{i}" maxlength={40} value={t.name} disabled={!canChange} aria-invalid={!!errors[`name-${i}`]} aria-describedby="name-{i}-said" onchange={(e) => { const v = e.currentTarget.value; edit(`name-${i}`, (s) => renameTopic(s, i, v), () => 'Changed: the topic is renamed.'); }} />
								{@render said(`name-${i}`)}
							</div>
							<div class="field">
								<Label for="words-{i}">Words, separated by commas<span class="vh">, for {t.name}</span></Label>
								<Textarea id="words-{i}" rows={2} value={keywordsText(t.keywords)} disabled={!canChange} aria-invalid={!!errors[`words-${i}`]} aria-describedby="words-{i}-said" onchange={(e) => { const v = e.currentTarget.value; edit(`words-${i}`, (s) => setKeywords(s, i, v), (n) => `Changed: ${n.topics[i]?.name} looks for ${plural(n.topics[i]?.keywords.length ?? 0, 'word', 'words')}.`); }} />
								{@render said(`words-${i}`)}
							</div>
						</Collapsible.Content>
					</Collapsible.Root>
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
			{#if view.catalog.state === 'ok' && view.catalog.generatedAt}Health as of the last run, at <span class="nb">{zonedTime(view.catalog.generatedAt, zone)}</span> on <span class="nb">{dayMonthOf(view.catalog.generatedAt, zone)}.</span>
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

		<form class="set-add" novalidate onsubmit={add} aria-labelledby="add-h">
			<h3 id="add-h">Add a source</h3>
			<div class="field field--kind">
				<Label for="add-type" id="add-type-l">Kind of source</Label>
				<Select.Root type="single" bind:value={addType} disabled={!canChange}>
					<Select.Trigger id="add-type" aria-labelledby="add-type-l add-type">{KINDS.find((k) => k.value === addType)?.label}</Select.Trigger>
					<Select.Content>
						{#each KINDS as k (k.value)}<Select.Item value={k.value} label={k.label} />{/each}
					</Select.Content>
				</Select.Root>
			</div>
			<div class="field">
				<Label for="add-url">Address</Label>
				<Input id="add-url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" disabled={!canChange} bind:value={addUrl} aria-invalid={!!errors.url} aria-describedby="add-url-help url-said" oninput={() => errors.url && (errors = { ...errors, url: '' })} />
				<p class="field-help" id="add-url-help">{ADD_HELP[addType]}</p>
				{@render said('url')}
			</div>
			<div class="field">
				<Label for="add-name">Name <span class="field-opt">(optional)</span></Label>
				<Input id="add-name" maxlength={80} autocomplete="off" disabled={!canChange} bind:value={addName} aria-invalid={!!errors.name} aria-describedby="name-said" />
				{@render said('name')}
			</div>
			<Button type="submit" disabled={!canChange}>Add</Button>
		</form>

		<h3 class="vh">Sources on and off</h3>
		<!-- what became of a removed source is said here: its row is gone (review 4, k) -->
		<p class="field-said" id="removed-said">{#if receipt?.field.startsWith('removed-')}{receipt.text}{#if receipt.undo}{' '}<Button variant="quiet" class="said-undo" onclick={undo}>Undo</Button>{/if}{:else if Object.keys(errors).find((k) => k.startsWith('removed-'))}{errors[Object.keys(errors).find((k) => k.startsWith('removed-'))!]}{/if}</p>
		{#each groups as g (g.key)}
			{@const shown = g.rows.filter((r) => !plainAtLoad(r))}
			{@const rest = g.rows.filter((r) => plainAtLoad(r))}
			<h3 class="set-group-h" id="group-{g.key}" tabindex="-1">{g.name}<span class="vh">,</span><span class="set-n">{g.rows.length}</span></h3>
			{#if shown.length}
				<ul class="sources">
					{#each shown as r (r.id)}{@render source(r, g.key)}{/each}
				</ul>
			{/if}
			{#if rest.length}
				<Collapsible.Root class="sources-rest">
					<Collapsible.Trigger class="disclose sources-open"><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>{shown.length ? `The other ${rest.length}` : rest.length === 1 ? 'The one source' : `All ${rest.length}`}, read on the last run</span></Collapsible.Trigger>
					<Collapsible.Content forceMount class="sources-rest-body">
						<ul class="sources">
							{#each rest as r (r.id)}{@render source(r, g.key)}{/each}
						</ul>
					</Collapsible.Content>
				</Collapsible.Root>
			{/if}
		{/each}
	</section>

	<section class="set-section" id="links" aria-labelledby="links-h">
		<h2 id="links-h" tabindex="-1">Sending links</h2>
		<p class="set-now">Send a link for Stet to read on its next run.{#if sent.length}{' '}{plural(sent.length, 'link', 'links')} sent{waitingN ? `, ${waitingN} waiting` : ''}{failedN ? `, ${failedN} could not be read` : ''}.{/if}</p>
		<SendLink owner={view.noData || lockedOut ? 'off' : owner === 'unknown' ? 'none' : owner} id="settings-send" label="Send a link" />

		<div class="send-ways">
			<div class="send-way send-way--phone">
				<h3>From the share sheet on an iPhone or iPad</h3>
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
				<h3>From the share sheet on Android</h3>
				<p>In Chrome, add Stet to the home screen. Stet then appears in the share sheet: share a page to it.</p>
			</div>
			<Collapsible.Root class="send-way send-way--browser">
				<Collapsible.Trigger class="disclose send-way-open"><svg viewBox="0 0 12 12" aria-hidden="true"><path class="h" d="M1.5 6h9" /><path class="v" d="M6 1.5v9" /></svg><span>From a browser on a computer</span></Collapsible.Trigger>
				<Collapsible.Content forceMount class="send-way-body">
					<h3 class="send-way-h">From a browser on a computer</h3>
					<p>Drag this link to your bookmarks bar: <a class="bookmarklet" href={bookmarklet} draggable="true" onclick={(e) => e.preventDefault()}>Send to Stet</a>. On any page, choose it, and Stet asks you to confirm the page's link.</p>
				</Collapsible.Content>
			</Collapsible.Root>
		</div>

		{#if kept.length}
			<h3>Waiting to send from this device</h3>
			<ul class="sent">
				{#each kept as k (k.url)}
					<li class="sent-row">
						<a class="sent-url" href={k.url}><Name text={k.url.replace(/^https?:\/\/(www\.)?/, '')} /></a>
						<p class="sent-h">Kept <span class="nb">{dayMonthOf(k.at, zone)}</span> at <span class="nb">{zonedTime(k.at, zone)}.</span> It is sent when there is a connection and this device has the key.</p>
					</li>
				{/each}
			</ul>
		{/if}
		<h3>Links you sent</h3>
		{#if sent.length}
			<ul class="sent">
				{#each sent as l (l.url)}
					<li class="sent-row">
						<a class="sent-url" href={l.url}><Name text={l.url.replace(/^https?:\/\/(www\.)?/, '')} /></a>
						<p class="sent-h">{l.words} Sent <span class="nb">{dayMonthOf(l.addedAt, zone)}.</span></p>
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
			<p class="set-fact">This device has the owner key: it can change settings, send links, and keep Saved the same as your other devices.</p>
			{#if view.devices?.length}
				<h3>Devices with the key</h3>
				<ul class="devices">
					{#each [...view.devices].sort((a, b) => Number(b.current) - Number(a.current) || a.firstUsed.localeCompare(b.firstUsed)) as d (d.id)}
						<li class="device">
							<span>{d.current ? 'This device' : 'A device'}, first used <span class="nb">{dayMonthOf(d.firstUsed, zone)}</span> at {zonedTime(d.firstUsed, zone).split(' ')[0]}{#if !d.current}; last used <span class="nb">{dayMonthOf(d.lastUsed, zone)}</span>{/if}.</span>
							{#if !d.current}<Button variant="quiet" disabled={signingOut || offline} onclick={() => signOut(d.id)}>Sign out<span class="vh"> the device first used {dayMonthOf(d.firstUsed, zone)}</span></Button>{/if}
						</li>
					{/each}
				</ul>
			{/if}
			<div class="device-actions">
				<Button variant="quiet" disabled={signingOut || offline} onclick={() => signOut('this')}>Sign out this device</Button>
				<AlertDialog.Root>
					<AlertDialog.Trigger class="device-all" disabled={signingOut || offline}>Sign out all devices</AlertDialog.Trigger>
					<AlertDialog.Content>
						<AlertDialog.Title>Sign out every device?</AlertDialog.Title>
						<AlertDialog.Description>Each device, this one too, needs the owner key again before it can change settings, send links or keep Saved in step.</AlertDialog.Description>
						<AlertDialog.Footer>
							<AlertDialog.Action onclick={() => signOut('all')}>Sign out all</AlertDialog.Action>
							<AlertDialog.Cancel>Keep them</AlertDialog.Cancel>
						</AlertDialog.Footer>
					</AlertDialog.Content>
				</AlertDialog.Root>
			</div>
		{:else}
			<p class="set-fact">This device does not have the owner key. <a href="#key">Enter it</a> at the top of this page.</p>
		{/if}
	</section>
	<p class="vh" aria-live="polite">{announce}</p>
</main>
