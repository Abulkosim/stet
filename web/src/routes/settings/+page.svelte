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
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import RunningHead from '$lib/components/RunningHead.svelte';
	import OwnerKey from '$lib/components/OwnerKey.svelte';
	import SendLink from '$lib/components/SendLink.svelte';
	import Problems from '$lib/components/Problems.svelte';
	import Name from '$lib/components/Name.svelte';
	import { saved } from '$lib/save/saved.svelte.ts';
	import type { Settings } from '$shared/settings.ts';
	import type { AddedType } from '$shared/settings.ts';
	import { addSource, healthWords, keywordsText, nextReady, removeSource, renameTopic, runWords, setDepth, setKeywords, setSourceOn, setTime, setTopicOn, setZone, type Change } from '$lib/settings/model.ts';
	import { dayMonthOf, plural, zonedTime } from '$lib/edition/format.ts';

	let { data } = $props();
	const view = $derived(data.view);

	// what the page holds now, and the file's revision it was read at
	// (new page data, after the key is entered or a reload, starts them again)
	let current = $derived<Settings>(structuredClone(data.view.settings));
	let revision = $derived(data.view.revision);
	const zone = $derived(current.timezone);

	let offline = $state(false);
	onMount(() => {
		const html = document.documentElement;
		const look = () => (offline = !navigator.onLine || html.hasAttribute('data-offline'));
		look();
		const mo = new MutationObserver(look);
		mo.observe(html, { attributes: true, attributeFilter: ['data-offline'] });
		addEventListener('online', look);
		addEventListener('offline', look);
		return () => {
			mo.disconnect();
			removeEventListener('online', look);
			removeEventListener('offline', look);
		};
	});
	const canChange = $derived(view.owner === 'ok' && !view.noData && !offline);

	// ------------------------------------------------------------------ saving

	let errors = $state<Record<string, string>>({});
	type Said = { text: string; undo?: Settings };
	let status = $state<Said | null>(null);
	let queue: Promise<unknown> = Promise.resolve();

	async function put(next: Settings): Promise<{ ok: true } | { ok: false; fields?: Record<string, string>; text: string; changed?: boolean }> {
		let res: Response;
		try {
			res = await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ settings: next, base: revision }) });
		} catch {
			return { ok: false, text: navigator.onLine ? 'Not saved: Stet could not be reached. Try again.' : 'Not saved: no connection.' };
		}
		const body = (await res.json().catch(() => ({}))) as { settings?: Settings; revision?: string; message?: string; fields?: Record<string, string>; current?: { settings: Settings; revision: string } };
		if (res.ok && body.settings && body.revision) {
			current = body.settings;
			revision = body.revision;
			return { ok: true };
		}
		if (res.status === 409 && body.current) {
			// changed elsewhere first: the page takes what is there now, and the reader makes the change again
			current = body.current.settings;
			revision = body.current.revision;
			return { ok: false, changed: true, text: body.message ?? 'Not saved: these settings were changed elsewhere.' };
		}
		if (res.status === 401) void invalidateAll();
		return { ok: false, fields: body.fields, text: body.message ?? 'Not saved. Try again.' };
	}

	/** Makes a change: said beside its field when it does not fit, saved at once when it does. */
	function change(c: Change, field: string, said: string | ((next: Settings) => string)) {
		if (c.error !== undefined) {
			errors = { ...errors, [c.field ?? field]: c.error };
			return;
		}
		const { [field]: _gone, ...rest } = errors;
		errors = rest;
		const before = $state.snapshot(current) as Settings;
		const next = c.settings;
		// the same settings again (a control that reports a change twice): nothing to save
		if (JSON.stringify(next) === JSON.stringify(before)) return;
		current = next;
		status = { text: 'Saving.' };
		queue = queue.then(async () => {
			const r = await put(next);
			if (r.ok) status = { text: typeof said === 'function' ? said(next) : said, undo: before };
			else {
				if (!r.changed) current = before;
				if (r.fields && Object.keys(r.fields).length) errors = { ...errors, ...Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [k === 'form' ? field : k, v])) };
				status = { text: r.text };
			}
		});
	}

	function undo() {
		const back = status?.undo;
		if (!back) return;
		status = { text: 'Saving.' };
		queue = queue.then(async () => {
			const r = await put(back);
			status = { text: r.ok ? 'Undone.' : r.text };
			if (r.ok) errors = {};
		});
	}

	// ------------------------------------------------------------------ sources

	const on = (id: string) => !current.sourcesOff.includes(id);
	// with no list from the last run, how each source did is not known: said once, above the list
	const known = $derived(view.catalog.state === 'ok');
	const health = (row: (typeof view.groups)[number]['rows'][number]) => {
		if (!on(row.id)) return { state: 'off' as const, text: 'Off. The next edition leaves it out.' };
		if (!known) return { state: 'new' as const, text: '' };
		if (!row.seen) return { state: 'new' as const, text: 'Added. The next run reads it.' };
		return healthWords({ ...row.seen, on: true }, zone);
	};
	const needsLook = $derived(known ? view.groups.flatMap((g) => g.rows).filter((r) => on(r.id) && r.seen && ['failed', 'flagged'].includes(healthWords(r.seen, zone).state)) : []);
	const total = $derived(view.groups.reduce((n, g) => n + g.rows.length, 0));
	const offCount = $derived(view.groups.flatMap((g) => g.rows).filter((r) => !on(r.id)).length);

	let addType = $state<AddedType>('feed');
	let addUrl = $state('');
	let addName = $state('');
	function add(e: SubmitEvent) {
		e.preventDefault();
		const c = addSource(current, { type: addType, url: addUrl, name: addName });
		if (c.error === undefined) {
			const name = c.settings.sourcesAdded.at(-1)!.name;
			change(c, 'url', `Added ${name}. The next run reads it.`);
			addUrl = '';
			addName = '';
		} else change(c, c.field ?? 'url', '');
	}
	const ADD_HELP: Record<AddedType, string> = {
		feed: 'The address of an RSS or Atom feed, or of a blog that has one.',
		github: 'A repository, as github.com/owner/repository. Stet follows its releases.',
		youtube: 'A channel, as youtube.com/@name or youtube.com/channel/UC… Videos are listed, not transcribed.',
	};

	// ------------------------------------------------------------------ the key

	async function keyed() {
		await invalidateAll();
		void saved.sync();
	}
	let forgetting = $state(false);
	async function forget() {
		forgetting = true;
		try {
			await fetch('/api/owner', { method: 'DELETE', credentials: 'same-origin' });
		} finally {
			forgetting = false;
			await invalidateAll();
			void saved.sync();
		}
	}

	const bookmarklet = $derived(`javascript:void(location.href=${JSON.stringify(`${view.origin}/share?url=`)}+encodeURIComponent(location.href))`);
	const contents = [
		['edition', 'The edition'],
		['topics', 'Topics'],
		['sources', 'Sources'],
		['links', 'Sending links'],
		['limits', 'What Stet cannot follow'],
		['device', 'This device'],
	] as const;
</script>

<svelte:head>
	<title>Stet, settings</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<RunningHead current="settings" />
<main id="content" class="settings">
	<div class="settings-head">
		<h1>Settings</h1>
		<p class="settings-sub">What the next edition reads, and when it is ready. Each change is saved as you make it.</p>
		<!-- shown only when the service worker serves this page from the device (see service-worker.ts) -->
		<p class="notice notice--offline">No connection. These are the settings as they were at <span class="nb">{zonedTime(view.now, zone)}</span> on <span class="nb">{dayMonthOf(view.now, zone)}.</span> Changing them needs a connection.</p>
		{#if view.noData}
			<p class="notice">This server has no data folder set, so these are the defaults and nothing can be changed. Set <code>STET_DATA_DIR</code> where Stet runs.</p>
		{:else if view.owner === 'off'}
			<p class="notice">Changes are off: this server has no owner key set. Set <code>STET_OWNER_KEY</code> where Stet runs and start it again; until then these settings can be read, not changed.</p>
		{/if}
		{#if view.settingsProblems.length}
			<p class="notice">The settings file failed its checks, so these are the defaults. The next change you save replaces it.</p>
			<Problems problems={view.settingsProblems} file="settings.json" />
		{:else if view.from === 'defaults' && !view.noData}
			<p class="notice notice--quiet">Nothing has been changed yet: these are the defaults.</p>
		{/if}
		<nav class="settings-toc" aria-label="On this page">
			<ul>
				{#each contents as [id, name] (id)}<li><a href="#{id}">{name}</a></li>{/each}
			</ul>
		</nav>
	</div>

	{#if view.owner === 'none' && !view.noData}
		<section class="set-section set-key" id="key" aria-labelledby="key-h">
			<h2 id="key-h">The owner key</h2>
			<p class="set-intro">This device does not have the owner key yet. Until it does, these settings can be read, not changed, and links cannot be sent.</p>
			<OwnerKey onkeyed={keyed} />
		</section>
	{/if}

	<fieldset class="set-section" id="edition" disabled={!canChange}>
		<legend><h2>The edition</h2></legend>
		<div class="field">
			<label class="field-label" for="time">Ready by</label>
			<input id="time" type="time" value={current.time} aria-invalid={!!errors.time} aria-describedby="time-said" onchange={(e) => change(setTime(current, e.currentTarget.value), 'time', `Saved. The next edition is ready by ${e.currentTarget.value}.`)} />
			<p class="field-said" id="time-said">{errors.time ?? ''}</p>
		</div>
		<div class="field">
			<label class="field-label" for="timezone">Time zone</label>
			<select id="timezone" aria-invalid={!!errors.timezone} aria-describedby="timezone-said" onchange={(e) => change(setZone(current, e.currentTarget.value), 'timezone', 'Saved. Times are now in this zone.')}>
				{#each view.zones as z (z.id)}<option value={z.id} selected={z.id === current.timezone}>{z.label}</option>{/each}
			</select>
			<p class="field-said" id="timezone-said">{errors.timezone ?? ''}</p>
		</div>
		<div class="field">
			<label class="field-label" for="depth">Stories in an edition</label>
			<select id="depth" aria-invalid={!!errors.depth} aria-describedby="depth-help depth-said" onchange={(e) => change(setDepth(current, Number(e.currentTarget.value)), 'depth', `Saved. The next edition has at most ${e.currentTarget.value} stories.`)}>
				{#each [3, 4, 5, 6, 7, 8, 9] as n (n)}<option value={n} selected={n === current.depth}>{n}</option>{/each}
			</select>
			<p class="field-help" id="depth-help">At most this many. A quiet day has fewer; Stet does not pad.</p>
			<p class="field-said" id="depth-said">{errors.depth ?? ''}</p>
		</div>
		<p class="set-fact">The next edition should be ready on {nextReady(current, new Date(view.now))}.</p>
		<p class="set-fact">
			{#if view.status.state === 'ok' && view.status.value}{runWords(view.status.value, zone)}
			{:else if view.status.state === 'damaged'}The record of the last run failed its checks, so how it went is not known.
			{:else}No run has been recorded yet.{/if}
		</p>
		{#if view.status.state === 'damaged' && view.status.problems}<Problems problems={view.status.problems} file="status.json" />{/if}
	</fieldset>

	<fieldset class="set-section" id="topics" disabled={!canChange} aria-describedby="topics-help topics-said">
		<legend><h2>Topics</h2></legend>
		<p class="set-intro" id="topics-help">Stories are chosen for the topics that are on, one to five at a time. The words are what Stet looks for; separate them with commas.</p>
		<p class="field-said" id="topics-said">{errors.topics ?? ''}</p>
		<ol class="topics">
			{#each current.topics as t, i (i)}
				<li class="topic">
					<label class="check">
						<input type="checkbox" checked={t.on} aria-describedby="topic-{i}-said" onchange={(e) => { const was = e.currentTarget.checked; change(setTopicOn(current, i, was), `topic-${i}`, `Saved. ${t.name} is ${was ? 'on' : 'off'}.`); e.currentTarget.checked = current.topics[i].on; }} />
						<svg class="box" viewBox="0 0 18 18" aria-hidden="true"><rect x="0.75" y="0.75" width="16.5" height="16.5" rx="1" /><path class="tick" d="M4.2 9.4 7.6 12.8 13.9 5.2" /></svg>
						<span class="check-label">On<span class="vh">: {t.name}</span></span>
					</label>
					<div class="field topic-name">
						<label class="field-label" for="topic-{i}">Name</label>
						<input id="topic-{i}" type="text" maxlength="40" value={t.name} aria-invalid={!!errors[`topic-${i}`]} aria-describedby="topic-{i}-said" onchange={(e) => change(renameTopic(current, i, e.currentTarget.value), `topic-${i}`, 'Saved. The topic is renamed.')} />
						<p class="field-said" id="topic-{i}-said">{errors[`topic-${i}`] ?? ''}</p>
					</div>
					<div class="field topic-words">
						<label class="field-label" for="words-{i}">Words<span class="vh"> for {t.name}</span></label>
						<textarea id="words-{i}" rows="2" value={keywordsText(t.keywords)} aria-invalid={!!errors[`words-${i}`]} aria-describedby="words-{i}-said" onchange={(e) => change(setKeywords(current, i, e.currentTarget.value), `words-${i}`, (next) => `Saved. ${t.name} looks for ${plural(next.topics[i]?.keywords.length ?? 0, 'word', 'words')}.`)}></textarea>
						<p class="field-said" id="words-{i}-said">{errors[`words-${i}`] ?? ''}</p>
					</div>
				</li>
			{/each}
		</ol>
	</fieldset>

	<section class="set-section" id="sources" aria-labelledby="sources-h">
		<h2 id="sources-h">Sources</h2>
		<p class="set-intro">
			{plural(total, 'source', 'sources')}{offCount ? `, ${offCount} off.` : '.'}
			{#if view.catalog.state === 'ok' && view.catalog.generatedAt}Health as of the last run, at <span class="nb">{zonedTime(view.catalog.generatedAt, zone)}</span> on <span class="nb">{dayMonthOf(view.catalog.generatedAt, zone)}.</span>
			{:else if view.catalog.state === 'damaged'}The list of sources from the last run failed its checks, so how each one did is not known.
			{:else}No run has listed the sources yet, so how each one does is not known.{/if}
		</p>
		{#if view.catalog.state === 'damaged' && view.catalog.problems}<Problems problems={view.catalog.problems} file="catalog.json" />{/if}
		{#if needsLook.length}
			<div class="set-look">
				<h3>Needs a look</h3>
				<ul>
					{#each needsLook as r (r.id)}<li><a href="#src-{r.id}"><Name text={r.name} /></a>: {healthWords(r.seen!, zone).text}</li>{/each}
				</ul>
			</div>
		{/if}

		<form class="set-add" novalidate onsubmit={add}>
			<fieldset disabled={!canChange}>
				<legend><h3>Add a source</h3></legend>
				<div class="field">
					<label class="field-label" for="add-type">Kind</label>
					<select id="add-type" bind:value={addType}>
						<option value="feed">A blog or feed</option>
						<option value="github">A GitHub repository</option>
						<option value="youtube">A YouTube channel</option>
					</select>
				</div>
				<div class="field">
					<label class="field-label" for="add-url">Address</label>
					<input id="add-url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={addUrl} aria-invalid={!!errors.url} aria-describedby="add-url-help add-url-said" oninput={() => errors.url && (errors = { ...errors, url: '' })} />
					<p class="field-help" id="add-url-help">{ADD_HELP[addType]}</p>
					<p class="field-said" id="add-url-said">{errors.url ?? ''}</p>
				</div>
				<div class="field">
					<label class="field-label" for="add-name">Name <span class="field-opt">(optional)</span></label>
					<input id="add-name" type="text" maxlength="80" autocomplete="off" bind:value={addName} aria-invalid={!!errors.name} aria-describedby="add-name-said" />
					<p class="field-said" id="add-name-said">{errors.name ?? ''}</p>
				</div>
				<button class="retry" type="submit">Add</button>
			</fieldset>
		</form>

		<fieldset class="set-groups" disabled={!canChange}>
			<legend class="vh">Sources on and off</legend>
			{#each view.groups as g (g.key)}
				<h3 class="set-group-h">{g.name}<span class="vh">,</span><span class="set-n">{g.rows.length}</span></h3>
				<ul class="sources">
					{#each g.rows as r (r.id)}
						{@const h = health(r)}
						<li class="source source--{h.state}" id="src-{r.id}">
							<label class="check">
								<input type="checkbox" checked={on(r.id)} aria-describedby={r.added || health(r).text ? `src-${r.id}-h` : undefined} onchange={(e) => { const want = e.currentTarget.checked; change(setSourceOn(current, r.id, want), `source-${r.id}`, `Saved. ${r.name} is ${want ? 'on' : 'off'}.`); }} />
								<svg class="box" viewBox="0 0 18 18" aria-hidden="true"><rect x="0.75" y="0.75" width="16.5" height="16.5" rx="1" /><path class="tick" d="M4.2 9.4 7.6 12.8 13.9 5.2" /></svg>
								<span class="check-label"><Name text={r.name} /></span>
							</label>
							{#if r.added || h.text}<p class="source-h" id="src-{r.id}-h">{#if r.added}<span>Added by you.</span>{' '}{/if}{h.text}</p>{/if}
							{#if r.added && current.sourcesAdded.some((a) => a.id === r.id)}
								<button class="text-button source-remove" type="button" onclick={() => change(removeSource(current, r.id), `source-${r.id}`, `Removed ${r.name}.`)}>Remove<span class="vh"> {r.name}</span></button>
							{/if}
							{#if errors[`source-${r.id}`]}<p class="field-said">{errors[`source-${r.id}`]}</p>{/if}
						</li>
					{/each}
				</ul>
			{/each}
		</fieldset>
	</section>

	<section class="set-section" id="links" aria-labelledby="links-h">
		<h2 id="links-h">Sending links</h2>
		<p class="set-intro">A link you send is read for the next edition, as a source is. Stet keeps it as you sent it and reads it on the next run.</p>
		<SendLink owner={view.noData ? 'off' : view.owner} id="settings-send" />
		<h3>From any page in a browser</h3>
		<p>Drag this link to your bookmarks bar: <a class="bookmarklet" href={bookmarklet} draggable="true" onclick={(e) => e.preventDefault()}>Send to Stet</a>. On any page, choose it, and Stet asks you to confirm the page's link.</p>
		<h3>From the share sheet on an iPhone or iPad</h3>
		<ol class="steps">
			<li>In Shortcuts, make a new shortcut. In its details, switch on Show in Share Sheet, and let it take URLs.</li>
			<li>Add the action URL Encode, with the Shortcut Input.</li>
			<li>Add the action Text, and type <code>{view.origin}/share?url=</code> followed by the encoded text.</li>
			<li>Add the action Open URLs, with that text.</li>
			<li>Name it Send to Stet. Share any page to it; the first time, enter the owner key on the page that opens, in Safari.</li>
		</ol>
		<h3>From the share sheet on Android</h3>
		<p>In Chrome, add Stet to the home screen. Stet then appears in the share sheet: share a page to it.</p>

		<h3>Links you sent</h3>
		{#if view.links.rows.length}
			<ul class="sent">
				{#each view.links.rows as l (l.url)}
					<li class="sent-row">
						<a class="sent-url" href={l.url}><Name text={l.url.replace(/^https?:\/\/(www\.)?/, '')} /></a>
						<p class="sent-h">{l.words} Sent <span class="nb">{dayMonthOf(l.addedAt, zone)}.</span>{#if l.note}{' '}<span class="sent-note">{l.note}</span>{/if}</p>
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
		<h2 id="limits-h">What Stet cannot follow</h2>
		{#if view.catalog.limits.length}
			<ul class="limits">
				{#each view.catalog.limits as l, i (i)}<li>{l}</li>{/each}
			</ul>
		{:else}
			<p class="set-fact">The next run says what it cannot follow, and why. It is listed here then.</p>
		{/if}
	</section>

	<section class="set-section" id="device" aria-labelledby="device-h">
		<h2 id="device-h">This device</h2>
		{#if view.noData}
			<p class="set-fact">Nothing can be changed on this server.</p>
		{:else if view.owner === 'off'}
			<p class="set-fact">Changes are off: this server has no owner key set.</p>
		{:else if view.owner === 'ok'}
			<p class="set-fact">This device has the owner key: it can change settings, send links, and keep Saved the same as your other devices.</p>
			<button class="text-button" type="button" disabled={forgetting || offline} onclick={forget}>Forget the key on this device</button>
		{:else}
			<p class="set-fact">This device does not have the owner key. <a href="#key">Enter it</a> at the top of this page.</p>
		{/if}
	</section>
</main>
<p class="set-status" role="status">{#if status}<span>{status.text}{#if status.undo}{' '}<button class="text-button" type="button" onclick={undo}>Undo</button>{/if}</span>{/if}</p>
