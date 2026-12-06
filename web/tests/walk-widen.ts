// The walk, widened: The rest, Settings, sending links, the owner key and Saved across
// devices. Run from walk.ts with its helpers; every server it starts reads and writes a
// data folder of its own under the walk's temp folder, never web/../data. The owner key
// is made up (WALK_KEY) and is not a secret.
//
//   pnpm walk --only=rest,settings,share,flow

import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { tokenFor, COOKIE, HINT } from '../src/lib/server/owner.ts';
import { validateSettings, validateInboxLink, type Settings } from '../../shared/settings.ts';

export const WALK_KEY = 'walk-test-key-not-secret-0001';

type Scheme = 'light' | 'dark';
type Ed = ReturnType<typeof JSON.parse>;
export interface Kit {
	browser: Browser;
	BASE: string;
	PORT: number;
	web: string;
	tmp: string;
	shots: string;
	WIDTHS: readonly number[];
	want: (name: string) => boolean;
	only: string[];
	serve: (dir: string, opts?: { key?: string }) => Promise<void>;
	context: (browser: Browser, width: number, scheme: Scheme, opts?: { js?: boolean; motion?: boolean; init?: () => void }) => Promise<BrowserContext>;
	watch: (page: Page, where: string) => void;
	check: (page: Page, where: string, opts?: { marks?: boolean }) => Promise<{ cls: number }>;
	shot: (page: Page, name: string, full?: boolean) => Promise<void>;
	claim: (name: string, ok: boolean, where: string, detail?: string) => void;
	swReady: (page: Page) => Promise<void>;
	scrollTo: (page: Page, selector: string, offset?: number) => Promise<void>;
	dataDir: (name: string, eds: Ed[], opts?: { manifest?: false | string; tamper?: boolean }) => string;
	fresh: Ed;
	yesterday: Ed;
	broken: Ed;
	hoursAgo: (h: number) => string;
	metrics: Record<string, unknown>;
	WORDS: () => string[];
	realDir: string;
	realEdition: () => Ed;
}

const SCHEMES: Scheme[] = ['light', 'dark'];

export async function widen(k: Kit) {
	const { browser, BASE, claim, check, shot } = k;
	// a group runs when asked for by name, or when one of its parts is (--only=flow-key runs flow, then flow-key)
	const want = (n: string) => k.want(n) || k.only.some((o) => o.startsWith(n));
	const fx = (f: string) => readFileSync(join(k.web, 'tests/fixtures', f), 'utf8');

	// ------------------------------------------------------------------ data folders

	interface Files { catalog?: string | false; status?: string | false; settings?: string | false; links?: string | false; state?: string | false }
	const full: Files = { catalog: fx('catalog.json'), status: fx('status.json'), settings: fx('settings.json'), links: fx('links.jsonl'), state: fx('inbox-state.json') };
	function wdir(name: string, eds: Ed[], files: Files = full, opts: { manifest?: false } = {}): string {
		const dir = k.dataDir(name, eds, opts);
		mkdirSync(join(dir, 'inbox'), { recursive: true });
		mkdirSync(join(dir, 'reader'), { recursive: true, mode: 0o700 });
		if (files.catalog) writeFileSync(join(dir, 'catalog.json'), files.catalog);
		if (files.status) writeFileSync(join(dir, 'status.json'), files.status);
		if (files.settings) writeFileSync(join(dir, 'reader/settings.json'), files.settings);
		if (files.links) writeFileSync(join(dir, 'reader/links.jsonl'), files.links);
		if (files.state) writeFileSync(join(dir, 'inbox/state.json'), files.state);
		return dir;
	}
	const fresh = k.fresh;
	const norest = structuredClone(fresh);
	delete norest.rest;
	const empty = structuredClone(fresh);
	empty.rest = empty.rest.map((s: Ed) => (s.kind === 'videos' ? { ...s, items: [], more: 0 } : s.kind === 'repos' ? { ...s, items: [], more: 5 } : s));
	const old = { ...k.yesterday, generatedAt: k.hoursAgo(50) };
	const dirs = {
		fresh: wdir('w-fresh', [fresh]),
		bare: wdir('w-bare', [fresh], {}),
		damaged: wdir('w-damaged', [fresh], {
			catalog: '{"generatedAt": "2026-12-06T02:00:00Z", "sources": [',
			status: JSON.stringify({ startedAt: 'yesterday', ok: 'yes' }),
			settings: JSON.stringify({ schemaVersion: 1, timezone: 'Mars/Olympus', time: '25:00', depth: 12, topics: [], sourcesOff: [], sourcesAdded: [] }),
			links: `${fx('links.jsonl')}not json\n{"url":"javascript:alert(1)","addedAt":"2026-12-05T10:00:00Z"}\n`,
			state: '{"links": 4}',
		}),
		norest: wdir('w-norest', [norest]),
		empty: wdir('w-empty', [empty]),
		noedition: wdir('w-noedition', [fresh], full, { manifest: false }),
		fallback: wdir('w-fallback', [k.broken, k.yesterday]),
		stale: wdir('w-stale', [old], { ...full, status: fx('status-failed.json') }),
		off: wdir('w-off', [fresh]),
		flow: wdir('w-flow', [fresh]),
	};
	// every file outside reader/ with its size and time: the app must change none of them
	const outside = (dir: string): string =>
		(readdirSync(dir, { recursive: true }) as string[])
			.filter((f) => !f.startsWith('reader') && statSync(join(dir, f)).isFile())
			.sort()
			.map((f) => `${f} ${statSync(join(dir, f)).size} ${statSync(join(dir, f)).mtimeMs}`)
			.join('\n');
	const flowBefore = outside(dirs.flow);
	const json = <T>(dir: string, f: string): T => JSON.parse(readFileSync(join(dir, f), 'utf8'));
	const links = (dir: string) => (existsSync(join(dir, 'reader/links.jsonl')) ? readFileSync(join(dir, 'reader/links.jsonl'), 'utf8').split('\n').filter(Boolean) : []);

	// ------------------------------------------------------------------ pages

	async function keyed(ctx: BrowserContext) {
		await ctx.addCookies([
			{ name: COOKIE, value: tokenFor(WALK_KEY, Date.now()), url: BASE, httpOnly: true, sameSite: 'Strict' },
			{ name: HINT, value: '1', url: BASE, sameSite: 'Strict' },
		]);
	}
	async function open(w: number, s: Scheme, path: string, where: string, fn: (p: Page, ctx: BrowserContext) => Promise<void>, opts: { key?: boolean; forced?: boolean } = {}) {
		const ctx = await k.context(browser, w, s);
		try {
			if (opts.key) await keyed(ctx);
			const page = await ctx.newPage();
			k.watch(page, where);
			if (opts.forced) await page.emulateMedia({ forcedColors: 'active' });
			await page.goto(BASE + path, { waitUntil: 'networkidle' });
			await fn(page, ctx);
		} finally {
			await ctx.close();
		}
	}
	const each = async (fn: (w: number, s: Scheme, tag: string) => Promise<void>) => {
		for (const w of k.WIDTHS) for (const s of SCHEMES) await fn(w, s, `${w}-${s}`);
	};
	/** Targets the shared check does not list: the new links and every form control. */
	async function targets(p: Page, where: string, forced = false) {
		const small = await p.evaluate(() =>
			[...document.querySelectorAll<HTMLElement>('.runhead-settings, .rest-toc a, .settings-toc a, .rest-story a, .set-look a, .sent-url, .sent-place a, .share-not, .share-next a, .send-row > *, .field > input, .field > select, .field > textarea, .check, .text-button, .retry')]
				.filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
				.map((el) => ({ el, r: el.getBoundingClientRect() }))
				.filter(({ r }) => r.height < 44 - 0.5 || r.width < 44 - 0.5)
				.map(({ el, r }) => `${el.tagName.toLowerCase()}.${el.className} "${el.textContent?.trim().slice(0, 20)}" ${Math.round(r.width)}x${Math.round(r.height)}`),
		);
		claim('new pages: every link and control is a 44px target', !small.length, where, small.slice(0, 4).join('; '));
		// one blue, the editor's: nothing on these pages but the wordmark's dots and a stet is drawn in it
		const blue = await p.evaluate(() => {
			const pencil = getComputedStyle(document.documentElement).getPropertyValue('--pencil').trim();
			const probe = document.createElement('i');
			probe.style.color = pencil;
			document.body.append(probe);
			const rgb = getComputedStyle(probe).color;
			probe.remove();
			const out: string[] = [];
			for (const el of document.querySelectorAll<HTMLElement>('main *, .runhead *, .tabs *, .set-status *')) {
				if (el.closest('.wordmark, .save, .stet-mark, [data-marks]')) continue;
				const cs = getComputedStyle(el);
				for (const v of [cs.color, cs.backgroundColor, cs.borderTopColor, cs.outlineColor, cs.fill, cs.stroke, cs.textDecorationColor]) if (v === rgb) out.push(`${el.tagName.toLowerCase()}.${el.className}`);
			}
			return [...new Set(out)];
		});
		// (in forced colours the pencil is the system's text colour, as all text is)
		if (!forced) claim('new pages: the pencil blue is used for marks only', !blue.length, where, blue.slice(0, 4).join('; '));
	}
	async function screen(p: Page, where: string, name: string, opts: { full?: boolean; forced?: boolean } = {}) {
		await check(p, where, { marks: false });
		await targets(p, where, opts.forced);
		await shot(p, name, opts.full);
	}

	const cookieOn = async (ctx: BrowserContext) => (await ctx.cookies(BASE)).find((c) => c.name === COOKIE);

	// ------------------------------------------------------------------ Today, as the pipeline now writes it

	// a story in its brief form (no details, no quote), and cut titles up to about 110
	// characters, no longer cut at 60
	if (want('brief')) {
		const brief = structuredClone(fresh);
		const b = brief.stories[1];
		b.details = [];
		delete b.quote;
		const long = [
			'Claude Code adds an organisation-wide allowlist for MCP servers, with audit logs for every server a session starts',
			'Gemini API: batch mode now accepts mid-conversation system instructions and bills cached tokens at a quarter',
			'OpenAI Agents SDK 0.19 moves handoffs to a typed graph and drops the experimental streaming runner it added in 0.12',
		];
		brief.trims = brief.trims.map((t: Ed, i: number) => (i % 4 === 0 ? { ...t, title: long[(i / 4) % long.length] } : t));
		await k.serve(wdir('w-brief', [brief]), { key: WALK_KEY });
		await each(async (w, s, tag) => {
			console.log(`brief ${tag}`);
			await open(w, s, '/', `brief ${tag}`, async (p) => {
				const where = `brief ${tag}`;
				await check(p, where);
				await p.locator(`#${b.id} summary`).click();
				await p.locator('#cut summary').click();
				const r = await p.evaluate((id) => {
					const more = document.querySelector(`#${id} .more-body`) as HTMLElement;
					const titles = [...document.querySelectorAll<HTMLElement>('.trim-title')].filter((t) => (t.textContent ?? '').length > 100);
					return {
						heads: [...more.querySelectorAll('h3')].map((h) => h.textContent),
						empty: more.querySelectorAll('ul:empty, blockquote').length,
						long: titles.length,
						// a long title is clamped with its mark, and its whole text is still there to be heard
						whole: titles.every((t) => t.scrollWidth <= t.clientWidth + 1 && (t.textContent ?? '').trim().length > 100),
					};
				}, b.id);
				claim('brief: a story with no details or quote opens to what changed and its sources, nothing empty', r.heads.join('|') === 'What changed|Sources' && r.empty === 0, where, JSON.stringify(r));
				claim('brief: cut titles of about 110 characters are listed whole in the page, none overflowing', r.long >= 3 && r.whole, where, JSON.stringify(r));
				if (w === 390 || w === 1280) {
					await k.scrollTo(p, `#${b.id}`);
					await shot(p, `brief-story-${tag}`);
					await k.scrollTo(p, '#cut');
					await shot(p, `brief-cut-${tag}`);
				}
			});
		});
	}

	// ------------------------------------------------------------------ the rest

	if (want('rest')) {
		await k.serve(dirs.fresh, { key: WALK_KEY });
		await each(async (w, s, tag) => {
			console.log(`rest ${tag}`);
			await open(w, s, '/rest', `rest ${tag}`, async (p) => {
				const where = `rest ${tag}`;
				await screen(p, where, `rest-${tag}`);
				const r = await p.evaluate(() => ({
					h2: [...document.querySelectorAll('.rest-section > h2')].map((h) => (h as HTMLElement).innerText.replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ').trim()),
					toc: [...document.querySelectorAll('.rest-toc a')].map((a) => (a as HTMLElement).innerText.replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ').trim()),
					videos: [...document.querySelectorAll('#videos .rest-row')].map((r) => (r as HTMLElement).innerText),
					story: [...document.querySelectorAll('.rest-story a')].map((a) => a.getAttribute('href')),
					rows: [...document.querySelectorAll('.rest-row')].map((r) => ({ href: r.querySelector('.trim-head a')?.getAttribute('href'), save: r.querySelector('.save') !== null })),
					current: document.querySelector('.tabs a[aria-current="page"]:not(.tabs--foot a)')?.textContent ?? document.querySelector('.tabs a[aria-current="page"]')?.textContent,
				}));
				const want4 = fresh.rest.map((x: Ed) => `${{ threads: 'Threads', videos: 'Videos', changelogs: 'Changelogs', repos: 'Repositories' }[x.kind as string]} ${x.items.length + x.more}`);
				claim('the rest: four kinds, in order, each with its count', JSON.stringify(r.h2) === JSON.stringify(want4), where, `${r.h2} vs ${want4}`);
				claim('the rest: the contents name each kind and its count', JSON.stringify(r.toc) === JSON.stringify(want4), where, String(r.toc));
				claim('the rest: every video says "Not transcribed" in plain sight', r.videos.length === 8 && r.videos.every((v) => /Not transcribed/.test(v)), where, String(r.videos.length));
				const ids = new Set(fresh.stories.map((x: Ed) => `/#${x.id}`));
				const linked = fresh.rest.flatMap((x: Ed) => x.items).filter((i: Ed) => i.storyId).length;
				claim('the rest: "In today\'s edition" leads to the story on Today', r.story.length === linked && r.story.every((h) => ids.has(h!)), where, `${r.story.length} of ${linked}`);
				const urls = fresh.rest.flatMap((x: Ed) => x.items.map((i: Ed) => i.url));
				claim('the rest: every row\'s title is its original, one tap away, with Save beside it', r.rows.length === urls.length && r.rows.every((x, i) => x.href === urls[i] && x.save), where, `${r.rows.length} rows`);
				if (w === 390 || w === 1280) {
					for (const at of ['#videos', '#changelogs', '#repos']) {
						await k.scrollTo(p, at, -8);
						await shot(p, `rest-${at.slice(1)}-${tag}`);
					}
				}
			});
		});
		// 200%, forced colours, keyboard only
		for (const w of [320, 390]) {
			await open(w, 'light', '/rest', `rest 200% ${w}`, async (p) => {
				const where = `rest 200% ${w}`;
				await p.addStyleTag({ content: 'html { font-size: 200% !important; }' });
				await p.waitForTimeout(400);
				const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
				claim('200%: no horizontal overflow (new pages)', o <= 0, where, `${o}px`);
				// a web address wider than the column may break anywhere (it is set as code)
				const words = (await p.evaluate(k.WORDS)).filter((x) => !/\/|\.\w/.test(x.split('"')[1] ?? ''));
				claim('200%: no word broken mid-word (new pages)', !words.length, where, words.slice(0, 4).join('; '));
				await shot(p, `rest-200-${w}`);
				await k.scrollTo(p, '#videos', -8);
				await shot(p, `rest-200-videos-${w}`);
			});
		}
		for (const w of [390, 1280]) {
			await open(w, 'light', '/rest', `rest forced ${w}`, async (p) => {
				const f = await p.evaluate(() => ({ border: getComputedStyle(document.querySelector('.tabs:not([hidden]) a[aria-current="page"] .tab') ?? document.body).borderBottom }));
				await screen(p, `rest forced ${w}`, `rest-forced-${w}`, { forced: true });
				claim('forced colours: the current tab keeps its indicator, a border (The rest)', /solid/.test(f.border) || w >= 720, `rest forced ${w}`, f.border);
			}, { forced: true });
			await open(w, 'light', '/rest', `rest keys ${w}`, async (p) => {
				const where = `rest keys ${w}`;
				let hidden = 0;
				let stops = 0;
				let onSave = false;
				for (let i = 0; i < 40; i++) {
					await p.keyboard.press('Tab');
					const f = await p.evaluate(() => {
						const el = document.activeElement as HTMLElement;
						if (!el || el === document.body) return null;
						const r = el.getBoundingClientRect();
						const nav = [...document.querySelectorAll('.tabs')].find((x) => x.getClientRects().length)!;
						const vb = getComputedStyle(nav).position === 'fixed' && !nav.contains(el) ? nav.getBoundingClientRect().top : innerHeight;
						return { save: el.classList.contains('save'), ok: r.top >= 0 && r.bottom <= vb + 0.5 };
					});
					if (!f) break;
					stops++;
					if (!f.ok) hidden++;
					if (f.save) {
						onSave = true;
						break;
					}
				}
				claim('keyboard: focus never hidden under the navigation (The rest)', hidden === 0 && stops > 5, where, `${hidden} of ${stops}`);
				await p.keyboard.press('Enter');
				await p.waitForTimeout(300);
				claim('keyboard: a row of the rest is saved with Enter', onSave && (await p.evaluate(() => document.activeElement?.getAttribute('aria-pressed'))) === 'true', where);
			});
		}

		// the states of the rest
		const states: [string, string, (p: Page, where: string) => Promise<void>][] = [
			['norest', dirs.norest, async (p, where) => claim('the rest: an edition from before says so', /made before The rest existed/.test(await p.locator('.rest-none').innerText()), where)],
			['empty', dirs.empty, async (p, where) => {
				const t = await p.evaluate(() => ({ videos: (document.querySelector('#videos')?.textContent ?? '').replace(/\u00a0/g, ' '), repos: (document.querySelector('#repos')?.textContent ?? '').replace(/\u00a0/g, ' ') }));
				claim('the rest: an empty kind says so in one plain line', /No new videos from the channels Stet follows in the 48 hours before this edition\./.test(t.videos), where, t.videos.slice(0, 80));
				claim('the rest: a kind with none listed says how many more were seen', /5 more were seen and are not listed\./.test(t.repos), where, t.repos.slice(0, 80));
			}],
			['noedition', dirs.noedition, async (p, where) => claim('the rest: no edition yet says so', (await p.locator('main h1').innerText()) === 'No edition yet.', where)],
			['fallback', dirs.fallback, async (p, where) => claim('the rest: a failed edition shows the last good one\'s rest, and says so', /failed its checks, so this is the rest of the last good one/.test(await p.locator('.rest-head').innerText()) && (await p.locator('.rest-row').count()) > 0, where)],
			['stale', dirs.stale, async (p, where) => claim('the rest: an old edition says so', /No newer one has been made since/.test(await p.locator('.rest-head').innerText()), where)],
		];
		for (const [name, dir, test] of states) {
			await k.serve(dir, { key: WALK_KEY });
			await each(async (w, s, tag) => {
				console.log(`rest-${name} ${tag}`);
				await open(w, s, '/rest', `rest-${name} ${tag}`, async (p) => {
					await screen(p, `rest-${name} ${tag}`, `rest-${name}-${tag}`);
					if (s === 'light') await test(p, `rest-${name} ${tag}`);
				});
			});
		}
	}

	// ------------------------------------------------------------------ settings

	if (want('settings')) {
		const states: [string, string, boolean, string | undefined, (p: Page, where: string) => Promise<void>][] = [
			['nokey', dirs.fresh, false, WALK_KEY, async (p, where) => {
				const r = await p.evaluate(() => ({ key: !!document.querySelector('#owner-key'), disabled: (document.querySelector('#edition') as HTMLFieldSetElement).disabled }));
				claim('settings: without the key, the key field comes first and the rest is read-only', r.key && r.disabled, where, JSON.stringify(r));
			}],
			['', dirs.fresh, true, WALK_KEY, async (p, where) => {
				const r = await p.evaluate(() => ({
					disabled: (document.querySelector('#edition') as HTMLFieldSetElement).disabled,
					look: [...document.querySelectorAll('.set-look li')].map((l) => (l as HTMLElement).innerText),
					sent: [...document.querySelectorAll('.sent-h')].map((l) => (l as HTMLElement).innerText),
					places: [...document.querySelectorAll('.sent-place a')].map((a) => `${a.textContent} ${a.getAttribute('href')}`),
					limits: document.querySelectorAll('.limits li').length,
					zone: (document.querySelector('#timezone') as HTMLSelectElement).value,
				}));
				claim('settings: with the key, the controls can be used', !r.disabled, where);
				claim('settings: failed and flagged sources are listed first, in words', r.look.length >= 4 && r.look.some((l) => /Failed the last 4 runs: the page was not found \(404\)/.test(l)) && r.look.some((l) => /Nothing new for a week/.test(l)) && r.look.some((l) => /Failed the last 2 runs: the network failed/.test(l)), where, r.look.join(' | '));
				claim('settings: each sent link says what became of it', r.sent.some((x) => /^Waiting for the next edition\./.test(x)) && r.sent.some((x) => /^Read for the edition of/.test(x)) && r.sent.some((x) => /^Could not be read: the site refused \(403\)/.test(x)), where, r.sent.join(' | '));
				claim('settings: a link read for the edition shown links to where it ended; an older one says it in words', r.places.join(' | ') === "In The rest /rest | In the cut list /#cut | In today's edition /#claude-code-2-1-337" && r.sent.some((x) => /^Read for the edition of 5\u00a0December, as a story\./.test(x)), where, `${r.places.join(' | ')} || ${r.sent.join(' | ')}`);
				claim('settings: what Stet cannot follow is listed', r.limits === 3, where);
				const tag = where.split(' ').pop()!;
				if (/^(390|1280)-/.test(tag)) {
					await k.scrollTo(p, '.sent');
					await shot(p, `settings-sent-${tag}`);
				}
				claim('settings: the time zone is the one set', r.zone === 'Asia/Tashkent', where, r.zone);
			}],
			['bare', dirs.bare, true, WALK_KEY, async (p, where) => {
				const t = (await p.locator('main').innerText()).replace(/\u00a0/g, ' ');
				claim('settings: nothing from the pipeline yet says so, and the defaults are shown', /No run has listed the sources yet/.test(t) && /No run has been recorded yet/.test(t) && /these are the defaults/.test(t) && /None yet\./.test(t), where);
			}],
			['damaged', dirs.damaged, true, WALK_KEY, async (p, where) => {
				const t = (await p.locator('main').innerText()).replace(/\u00a0/g, ' ');
				claim('settings: damaged files are named, and the page still works', /settings file failed its checks/.test(t) && /list of sources from the last run failed its checks/.test(t) && /record of the last run failed its checks/.test(t) && /2 lines in the list of sent links could not be read/.test(t), where);
			}],
			['failed', dirs.stale, true, WALK_KEY, async (p, where) => {
				const t = (await p.locator('#edition').innerText()).replace(/\u00a0/g, ' ');
				claim('settings: a failed run says why, that the schedule gave up, and that the settings were ignored, in words', /The last run failed at .*: the writer took too long\. Today's edition failed three times\. It will try again tomorrow\. Your last change could not be used; the defaults ran\./.test(t), where, t.slice(0, 300));
			}],
			['off', dirs.off, false, undefined, async (p, where) => {
				const t = (await p.locator('.settings-head').innerText()).replace(/\u00a0/g, ' ');
				claim('settings: with no key on the server, writes are off and it says so', /Changes are off: this server has no owner key set/.test(t) && (await p.evaluate(() => (document.querySelector('#edition') as HTMLFieldSetElement).disabled)), where);
			}],
		];
		let served = '';
		for (const [name, dir, key, serverKey, test] of states) {
			const id = `${dir}|${serverKey}`;
			if (served !== id) await k.serve(dir, serverKey ? { key: serverKey } : {});
			served = id;
			const label = name ? `settings-${name}` : 'settings';
			await each(async (w, s, tag) => {
				console.log(`${label} ${tag}`);
				await open(w, s, '/settings', `${label} ${tag}`, async (p) => {
					await screen(p, `${label} ${tag}`, `${label}-${tag}`);
					if (s === 'light') await test(p, `${label} ${tag}`);
					if (!name && (w === 390 || w === 1280)) {
						for (const at of ['#topics', '#sources', '#links', '#device']) {
							await k.scrollTo(p, at, -8);
							await shot(p, `settings-${at.slice(1)}-${tag}`);
						}
					}
				}, { key });
			});
		}
		await k.serve(dirs.fresh, { key: WALK_KEY });
		for (const w of [320, 390]) {
			await open(w, 'light', '/settings', `settings 200% ${w}`, async (p) => {
				const where = `settings 200% ${w}`;
				await p.addStyleTag({ content: 'html { font-size: 200% !important; }' });
				await p.waitForTimeout(400);
				const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
				claim('200%: no horizontal overflow (new pages)', o <= 0, where, `${o}px`);
				// a web address wider than the column may break anywhere (it is set as code)
				const words = (await p.evaluate(k.WORDS)).filter((x) => !/\/|\.\w/.test(x.split('"')[1] ?? ''));
				claim('200%: no word broken mid-word (new pages)', !words.length, where, words.slice(0, 4).join('; '));
				await shot(p, `settings-200-${w}`);
				await k.scrollTo(p, '#sources', -8);
				await shot(p, `settings-200-sources-${w}`);
			}, { key: true });
		}
		for (const w of [390, 1280]) {
			await open(w, 'light', '/settings', `settings forced ${w}`, async (p) => {
				const where = `settings forced ${w}`;
				const f = await p.evaluate(() => ({ stroke: getComputedStyle(document.querySelector('.check .box rect')!).stroke, ring: getComputedStyle(document.querySelector('#time')!).borderTopStyle }));
				claim('forced colours: checkboxes and fields keep their outline', /rgb/.test(f.stroke) && f.ring === 'solid', where, JSON.stringify(f));
				await screen(p, where, `settings-forced-${w}`, { forced: true });
			}, { forced: true, key: true });
		}
	}

	// ------------------------------------------------------------------ sending a link: /share

	if (want('share')) {
		await k.serve(dirs.fresh, { key: WALK_KEY });
		const states: [string, string, (p: Page, where: string) => Promise<void>][] = [
			['confirm', '/share?url=https%3A%2F%2Fwww.interconnects.ai%2Fp%2Fthe-state-of-open-models-december', async (p, where) => {
				const r = await p.evaluate(() => ({ link: document.querySelector('.share-url')?.textContent, button: document.querySelector('.share-do .retry')?.textContent }));
				claim('share: the link is shown as text, with one button to send it', r.link === 'https://www.interconnects.ai/p/the-state-of-open-models-december' && r.button === 'Send to Stet', where, JSON.stringify(r));
			}],
			['invalid', `/share?url=${encodeURIComponent('<img src=x onerror="document.title=1">javascript:alert(1)')}`, async (p, where) => {
				const r = await p.evaluate(() => ({ text: document.querySelector('main')?.textContent ?? '', img: document.querySelectorAll('main img').length, title: document.title }));
				claim('share: something that is not a public address is shown as text and refused', /not a public web address/.test(r.text) && r.img === 0 && r.title !== '1' && /<img src=x/.test(r.text), where, r.text.slice(0, 120));
			}],
			['empty', '/share', async (p, where) => claim('share: nothing to send says so', /Nothing came to send/.test(await p.locator('main').innerText()), where)],
			['long', `/share?text=${encodeURIComponent('Worth a read https://example-blog.dev/posts/a-very-long-path-that-goes-on/and-on/without-a-single-space-in-it-to-break-at-2026-12-06?ref=share')}`, async (p, where) => claim('share: Android\'s text is searched for the link', (await p.locator('.share-url').innerText()).startsWith('https://example-blog.dev/posts/'), where)],
		];
		for (const [name, path, test] of states)
			await each(async (w, s, tag) => {
				console.log(`share-${name} ${tag}`);
				await open(w, s, path, `share-${name} ${tag}`, async (p) => {
					await screen(p, `share-${name} ${tag}`, `share-${name}-${tag}`);
					if (s === 'light') await test(p, `share-${name} ${tag}`);
				});
			});
		await k.serve(dirs.off);
		await each(async (w, s, tag) => {
			console.log(`share-off ${tag}`);
			await open(w, s, '/share?url=https%3A%2F%2Fsimonwillison.net%2F2026%2FDec%2F6%2F', `share-off ${tag}`, async (p) => {
				await screen(p, `share-off ${tag}`, `share-off-${tag}`);
				if (s === 'light') claim('share: with no key on the server, sending is off and it says so', /Sending is off/.test(await p.locator('main').innerText()), `share-off ${tag}`);
			});
		});
		for (const w of [320]) {
			await k.serve(dirs.fresh, { key: WALK_KEY });
			await open(w, 'light', states[3][1], `share 200% ${w}`, async (p) => {
				await p.addStyleTag({ content: 'html { font-size: 200% !important; }' });
				await p.waitForTimeout(300);
				const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
				claim('200%: no horizontal overflow (new pages)', o <= 0, `share 200% ${w}`, `${o}px`);
				await shot(p, `share-200-${w}`);
			});
		}
	}

	// ------------------------------------------------------------------ flows: the key, changes, links, Saved across devices

	if (want('flow')) {
		const api = async (path: string, init: RequestInit & { cookie?: boolean } = {}) => {
			const headers = new Headers(init.headers);
			if (init.cookie) headers.set('cookie', `${COOKIE}=${tokenFor(WALK_KEY, Date.now())}`);
			const res = await fetch(BASE + path, { ...init, headers });
			const text = await res.text();
			return { status: res.status, text, headers: res.headers };
		};
		const same = { origin: BASE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };

		if (want('flow-api')) {
			console.log('flow-api');
			await k.serve(dirs.off);
			const off = await api('/api/inbox', { method: 'POST', headers: same, body: JSON.stringify({ url: 'https://example.org/a' }), cookie: true });
			claim('api: with no key on the server, every write says writes are off', off.status === 503 && /writes-off/.test(off.text), 'flow-api off', `${off.status} ${off.text}`);
			const offKey = await api('/api/owner', { method: 'POST', headers: same, body: JSON.stringify({ key: WALK_KEY }) });
			claim('api: with no key on the server, a key is not taken', offKey.status === 503, 'flow-api off', String(offKey.status));
			await k.serve(dirs.flow, { key: WALK_KEY });
			const before = links(dirs.flow).length;
			const cases: [string, string, RequestInit & { cookie?: boolean }, number][] = [
				['another site (Origin)', '/api/inbox', { method: 'POST', headers: { ...same, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, body: JSON.stringify({ url: 'https://example.org/b' }), cookie: true }, 403],
				['another site (Sec-Fetch-Site only)', '/api/inbox', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.org/b' }), cookie: true }, 403],
				['no origin at all', '/api/inbox', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.org/b' }), cookie: true }, 403],
				['no key on this device', '/api/inbox', { method: 'POST', headers: same, body: JSON.stringify({ url: 'https://example.org/b' }) }, 401],
				['a forged token', '/api/inbox', { method: 'POST', headers: { ...same, cookie: `${COOKIE}=v1.${Date.now()}.${'0'.repeat(64)}` }, body: JSON.stringify({ url: 'https://example.org/b' }) }, 401],
				['not JSON', '/api/inbox', { method: 'POST', headers: { ...same, 'content-type': 'text/plain' }, body: 'url=https://example.org/b', cookie: true }, 415],
				['too large', '/api/inbox', { method: 'POST', headers: same, body: JSON.stringify({ url: 'https://example.org/b', note: 'x'.repeat(10_000) }), cookie: true }, 413],
				['a private address', '/api/inbox', { method: 'POST', headers: same, body: JSON.stringify({ url: 'http://10.0.0.1/admin' }), cookie: true }, 400],
				['settings that do not fit', '/api/settings', { method: 'PUT', headers: same, body: JSON.stringify({ settings: { schemaVersion: 1 }, base: 'none' }), cookie: true }, 400],
				['Saved that is not a list', '/api/saved', { method: 'POST', headers: same, body: JSON.stringify({ entries: 'all' }), cookie: true }, 400],
			];
			for (const [name, path, init, status] of cases) {
				const r = await api(path, init);
				claim(`api: ${name} is refused (${status})`, r.status === status && !r.text.includes(WALK_KEY), 'flow-api', `${r.status} ${r.text.slice(0, 100)}`);
			}
			claim('api: nothing refused was written', links(dirs.flow).length === before, 'flow-api', `${links(dirs.flow).length} lines`);
			const wrong = await api('/api/owner', { method: 'POST', headers: same, body: JSON.stringify({ key: 'guess-1234' }) });
			claim('api: a wrong key is refused without echoing it, or the key', wrong.status === 403 && !wrong.text.includes('guess-1234') && !wrong.text.includes(WALK_KEY), 'flow-api', wrong.text);
			const right = await api('/api/owner', { method: 'POST', headers: same, body: JSON.stringify({ key: WALK_KEY }) });
			const sc = right.headers.getSetCookie();
			const owner = sc.find((c) => c.startsWith(`${COOKIE}=`)) ?? '';
			claim('api: the right key gives an httpOnly, SameSite=Strict cookie holding a token, not the key', right.status === 200 && /HttpOnly/i.test(owner) && /SameSite=Strict/i.test(owner) && !owner.includes(WALK_KEY) && !right.text.includes(WALK_KEY), 'flow-api', owner.replace(/=v1\.[^;]+/, '=v1.…'));
			const page = await api('/settings');
			claim('pages: never shown in another site\'s frame', page.headers.get('x-frame-options') === 'DENY' && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy') ?? ''), 'flow-api', String(page.headers.get('x-frame-options')));
			claim('pages: the key is never in a page', !page.text.includes(WALK_KEY), 'flow-api');
		}

		if (want('flow-key')) {
			for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
				const tag = `${w}-${s}`;
				console.log(`flow-key ${tag}`);
				await k.serve(dirs.flow, { key: WALK_KEY });
				await open(w, s, '/settings', `flow-key ${tag}`, async (p, ctx) => {
					const where = `flow-key ${tag}`;
					const said = () => p.locator('#owner-key-said').innerText();
					await p.locator('#owner-key').fill('not-the-key');
					await p.getByRole('button', { name: 'Use this key' }).click();
					await p.waitForFunction(() => /not right/.test(document.querySelector('#owner-key-said')?.textContent ?? ''));
					claim('key: a wrong key is said beside the field, with the tries left', /^That key is not right\. 4 more tries this minute\.$/.test(await said()), where, await said());
					claim('key: the field is marked invalid', (await p.locator('#owner-key').getAttribute('aria-invalid')) === 'true', where);
					await check(p, where, { marks: false });
					await shot(p, `key-wrong-${tag}`);
					await p.locator('#owner-key').fill(WALK_KEY);
					await p.getByRole('button', { name: 'Use this key' }).click();
					await p.locator('#key').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
					const c = await cookieOn(ctx);
					claim('key: the right key opens the controls', (await p.locator('#key').count()) === 0 && !(await p.evaluate(() => (document.querySelector('#edition') as HTMLFieldSetElement).disabled)), where);
					claim('key: the device keeps a token in an httpOnly, strict cookie, not the key', !!c && c.httpOnly && c.sameSite === 'Strict' && !c.value.includes(WALK_KEY), where, JSON.stringify({ httpOnly: c?.httpOnly, sameSite: c?.sameSite }));
					claim('key: the page cannot read the token', !(await p.evaluate(() => document.cookie)).includes(COOKIE), where);
					await p.reload({ waitUntil: 'networkidle' });
					claim('key: kept after a reload', (await p.locator('#key').count()) === 0 && (await p.locator('#device').innerText()).includes('This device has the owner key'), where);
					await shot(p, `key-ok-${tag}`);
					await p.getByRole('button', { name: 'Forget the key on this device' }).click();
					await p.locator('#owner-key').waitFor({ timeout: 5000 }).catch(() => {});
					claim('key: forgetting it closes the controls again', (await p.locator('#owner-key').count()) === 1 && !(await cookieOn(ctx)), where);
					// five wrong keys in a minute: a wait, said beside the field; the right key waits too
					for (let i = 0; i < 5; i++) {
						await p.locator('#owner-key').fill(`wrong-${i}`);
						await p.getByRole('button', { name: 'Use this key' }).click();
						await p.waitForFunction((n) => (document.querySelector('#owner-key-said')?.textContent ?? '').length > 0 && document.querySelector('#owner-key-said')!.textContent !== 'Checking.' && (window as unknown as { __n?: number }).__n !== n, i);
						await p.evaluate((n) => ((window as unknown as { __n?: number }).__n = n), i);
						await p.waitForTimeout(100);
					}
					claim('key: the fifth wrong key in a minute brings a wait, said beside the field', /fifth try this minute\. Try again in a minute\.$/.test(await said()), where, await said());
					await check(p, `${where} limited`, { marks: false });
					await shot(p, `key-limited-${tag}`);
					await p.locator('#owner-key').fill(WALK_KEY);
					await p.getByRole('button', { name: 'Use this key' }).click();
					await p.waitForTimeout(500);
					claim('key: while waiting, even the right key waits', /^Too many wrong keys\. Try again in a minute\.$/.test(await said()) && !(await cookieOn(ctx)), where, await said());
				});
			}
		}

		if (want('flow-settings')) {
			await k.serve(dirs.flow, { key: WALK_KEY });
			const file = () => json<Settings>(dirs.flow, 'reader/settings.json');
			for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
				const tag = `${w}-${s}`;
				console.log(`flow-settings ${tag}`);
				writeFileSync(join(dirs.flow, 'reader/settings.json'), fx('settings.json'));
				await open(w, s, '/settings', `flow-settings ${tag}`, async (p) => {
					const where = `flow-settings ${tag}`;
					const status = () => p.locator('.set-status').innerText();
					const settle = async () => {
						await p.waitForFunction(() => { const t = document.querySelector('.set-status')?.textContent ?? ''; return t && t !== 'Saving.'; }, null, { timeout: 5000 }).catch(() => {});
					};
					const time = (v: string) => p.locator('#time').fill(v);
					const text = async (sel: string, v: string) => { await p.locator(sel).fill(v); await p.locator(sel).press('Tab'); };
					const steps: { name: string; act: (v: unknown) => Promise<void>; file: (x: Settings) => unknown; ui: () => Promise<unknown>; to: [unknown, unknown]; seen: unknown; said: RegExp }[] = [
						{ name: 'the time', act: (v) => time(v as string), file: (x) => x.time, ui: () => p.locator('#time').inputValue(), to: ['06:30', '08:15'], seen: '06:30', said: /^Saved\. The next edition is ready by 06:30\./ },
						{ name: 'the time zone', act: async (v) => void (await p.locator('#timezone').selectOption(v as string)), file: (x) => x.timezone, ui: () => p.locator('#timezone').inputValue(), to: ['Europe/Berlin', 'America/New_York'], seen: 'Europe/Berlin', said: /^Saved\. Times are now in this zone\./ },
						{ name: 'the number of stories', act: async (v) => void (await p.locator('#depth').selectOption(String(v))), file: (x) => x.depth, ui: () => p.locator('#depth').inputValue().then(Number), to: [4, 9], seen: 4, said: /^Saved\. The next edition has at most 4 stories\./ },
						{ name: 'a topic, on or off', act: (v) => p.locator('.topic').first().locator('input[type="checkbox"]').setChecked(v as boolean, { force: true }), file: (x) => x.topics[0].on, ui: () => p.locator('.topic').first().locator('input[type="checkbox"]').isChecked(), to: [false, true], seen: false, said: /^Saved\. .* is off\./ },
						{ name: 'a topic\'s name', act: (v) => text('#topic-1', v as string), file: (x) => x.topics[1].name, ui: () => p.locator('#topic-1').inputValue(), to: ['Models and weights', 'Open models'], seen: 'Models and weights', said: /^Saved\. The topic is renamed\./ },
						{ name: 'a topic\'s words', act: (v) => text('#words-1', v as string), file: (x) => x.topics[1].keywords.join('|'), ui: () => p.locator('#words-1').inputValue(), to: ['Qwen, Llama,  gemma , qwen', 'mistral'], seen: 'qwen, llama, gemma', said: /^Saved\. .* looks for 3\swords\./ },
						{ name: 'a source, on or off', act: (v) => p.locator('#src-openai-news input[type="checkbox"]').setChecked(!(v as boolean), { force: true }), file: (x) => x.sourcesOff.includes('openai-news'), ui: () => p.locator('#src-openai-news input[type="checkbox"]').isChecked().then((c) => !c), to: [true, false], seen: true, said: /^Saved\. OpenAI news is off\./ },
					];
					const norm = (v: unknown) => (typeof v === 'string' && v.includes(',') ? v.split(',').map((x) => x.trim().toLowerCase()).filter((x, i, a) => x && a.indexOf(x) === i).join('|') : v);
					for (const st of steps) {
						const where1 = `${where} ${st.name}`;
						await st.act(st.to[0]);
						await settle();
						claim(`settings: changing ${st.name} saves it at once and says so, with Undo`, st.said.test(await status()) && (await p.getByRole('button', { name: 'Undo' }).count()) === 1 && JSON.stringify(st.file(file())) === JSON.stringify(norm(st.to[0])) && !validateSettings(file()).length, where1, `${(await status()).replace(/\s+/g, ' ')} / undo ${await p.getByRole('button', { name: 'Undo' }).count()} / ${JSON.stringify(st.file(file()))} / ${validateSettings(file()).join(', ')}`);
						await check(p, where1, { marks: false });
						if (st.name === 'the time') await shot(p, `settings-saved-${tag}`);
						await p.reload({ waitUntil: 'networkidle' });
						const ui = await st.ui();
						claim(`settings: ${st.name} is kept after a reload`, JSON.stringify(ui) === JSON.stringify(st.seen), where1, JSON.stringify(ui));
						await st.act(st.to[1]);
						await settle();
						claim(`settings: ${st.name}, changed again`, JSON.stringify(st.file(file())) === JSON.stringify(norm(st.to[1])), where1, JSON.stringify(st.file(file())));
						await p.getByRole('button', { name: 'Undo' }).click({ timeout: 3000 }).catch(() => {});
						await p.waitForFunction(() => document.querySelector('.set-status')?.textContent === 'Undone.', null, { timeout: 5000 }).catch(() => {});
						claim(`settings: Undo takes ${st.name} back`, (await status()) === 'Undone.' && JSON.stringify(st.file(file())) === JSON.stringify(norm(st.to[0])), where1, `${await status()} ${JSON.stringify(st.file(file()))}`);
						await p.reload({ waitUntil: 'networkidle' });
						claim(`settings: ${st.name}, undone, is kept after a reload`, JSON.stringify(await st.ui()) === JSON.stringify(st.seen), where1, JSON.stringify(await st.ui()));
					}
					// a change that does not fit: the last topic on switched off
					{
						const ons = file().topics.map((t, i) => (t.on ? i : -1)).filter((i) => i >= 0);
						for (const i of ons.slice(1)) {
							await p.locator(`.topic:nth-child(${i + 1}) input[type="checkbox"]`).click({ force: true });
							await settle();
						}
						const last = ons[0];
						const pre = readFileSync(join(dirs.flow, 'reader/settings.json'), 'utf8');
						await p.locator(`.topic:nth-child(${last + 1}) input[type="checkbox"]`).click({ force: true });
						await p.waitForTimeout(300);
						const err = await p.locator(`#topic-${last}-said`).innerText();
						claim('settings: switching off the last topic is refused beside it, and nothing is written', err === 'At least one topic stays on.' && readFileSync(join(dirs.flow, 'reader/settings.json'), 'utf8') === pre && (await p.locator(`.topic:nth-child(${last + 1}) input[type="checkbox"]`).isChecked()), where, err);
						await check(p, `${where} last topic`, { marks: false });
						await k.scrollTo(p, `#topic-${last}`, -160);
						await shot(p, `settings-error-${tag}`);
						writeFileSync(join(dirs.flow, 'reader/settings.json'), fx('settings.json'));
						await p.reload({ waitUntil: 'networkidle' });
					}
					// adding a source and removing it
					await k.scrollTo(p, '.set-add', -40);
					await p.locator('#add-type').selectOption('github');
					await p.locator('#add-url').fill('http://192.168.0.1/feed');
					await p.getByRole('button', { name: 'Add', exact: true }).click();
					await p.waitForTimeout(200);
					claim('settings: an address on a private network is refused beside the field', /private network are not read/.test(await p.locator('#add-url-said').innerText()), where, await p.locator('#add-url-said').innerText());
					await shot(p, `settings-add-error-${tag}`);
					await p.locator('#add-url').fill('github.com/vercel/ai');
					await p.getByRole('button', { name: 'Add', exact: true }).click();
					await settle();
					const added = file().sourcesAdded.find((a) => a.url === 'https://github.com/vercel/ai');
					claim('settings: adding a source saves it, under its own name', !!added && added.name === 'vercel/ai' && /^user-github-vercel-ai/.test(added.id) && /^Added vercel\/ai\./.test(await status()), where, JSON.stringify(added));
					await p.reload({ waitUntil: 'networkidle' });
					const row = p.locator(`#src-${added?.id}`);
					claim('settings: an added source is listed, marked as added by you', (await row.count()) === 1 && /Added by you\./.test(await row.innerText()), where);
					await row.scrollIntoViewIfNeeded();
					await shot(p, `settings-added-${tag}`);
					await row.getByRole('button', { name: /^Remove/ }).click();
					await settle();
					claim('settings: removing a source you added takes it out', !file().sourcesAdded.some((a) => a.url === 'https://github.com/vercel/ai') && /^Removed vercel\/ai\./.test(await status()), where, await status());
					await p.getByRole('button', { name: 'Undo' }).click();
					await settle();
					claim('settings: Undo brings a removed source back', file().sourcesAdded.some((a) => a.url === 'https://github.com/vercel/ai'), where);
					// changed on another device meanwhile: the newer settings win, and the page says so
					const other = file();
					other.depth = 8;
					writeFileSync(join(dirs.flow, 'reader/settings.json'), JSON.stringify(other, null, 2));
					await p.locator('#time').fill('05:45');
					await settle();
					claim('settings: a change made elsewhere first is not overwritten, and the page says so', /changed on another device/.test(await status()) && file().depth === 8 && file().time !== '05:45' && (await p.locator('#depth').inputValue()) === '8', where, await status());
				}, { key: true });
				// keyboard only: a source switched off with Space
				await open(w, s, '/settings', `flow-settings keys ${tag}`, async (p) => {
					const where = `flow-settings keys ${tag}`;
					const seen: string[] = [];
					let hidden = 0;
					let stops = 0;
					for (let i = 0; i < 70; i++) {
						await p.keyboard.press('Tab');
						const f = await p.evaluate(() => {
							const el = document.activeElement as HTMLElement;
							if (!el || el === document.body) return null;
							const r = el.getBoundingClientRect();
							const nav = [...document.querySelectorAll('.tabs')].find((x) => x.getClientRects().length)!;
							const vb = getComputedStyle(nav).position === 'fixed' && !nav.contains(el) ? nav.getBoundingClientRect().top : innerHeight;
							const box = el.matches('input[type="checkbox"]') ? el.nextElementSibling!.getBoundingClientRect() : r;
							return { ok: box.top >= 0 && box.bottom <= vb + 0.5, // (a time field's parts take the focus inside it, and the browser marks the part itself)
							ring: el.matches('input[type="time"]') ? 'segment' : getComputedStyle(el.matches('input[type="checkbox"]') ? el.nextElementSibling! : el).outlineStyle, name: `${el.tagName} ${el.id || el.className} ${el.textContent?.slice(0, 20)}` };
						});
						if (!f) break;
						stops++;
						if (!f.ok || f.ring === 'none') {
							hidden++;
							seen.push(`${f.name} ${f.ok ? 'no ring' : 'hidden'}`);
						}
					}
					claim('keyboard: every control on Settings is reached, in view, with a visible focus ring', hidden === 0 && stops > 40, where, `${hidden} of ${stops}: ${seen.slice(0, 3).join('; ')}`);
					await p.locator('#src-deepmind-blog input[type="checkbox"]').focus();
					await p.keyboard.press('Space');
					await p.waitForFunction(() => /is off/.test(document.querySelector('.set-status')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					claim('keyboard: a source is switched off with Space', file().sourcesOff.includes('deepmind-blog'), where);
					await shot(p, `settings-keys-${tag}`);
				}, { key: true });
			}
		}

		if (want('flow-send')) {
			await k.serve(dirs.flow, { key: WALK_KEY });
			for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
				const tag = `${w}-${s}`;
				console.log(`flow-send ${tag}`);
				const url = `https://www.interconnects.ai/p/walk-paste-${tag}`;
				await open(w, s, '/rest', `flow-send ${tag}`, async (p) => {
					const where = `flow-send ${tag}`;
					await p.locator('#send-url').fill('ftp://files.example.org/a');
					await p.getByRole('button', { name: 'Send', exact: true }).click();
					await p.waitForTimeout(200);
					claim('paste box: an address that is not a public web address is refused beside the field', /^That is not a public web address\./.test(await p.locator('#send-said').innerText()), where);
					await p.locator('#send-url').fill(url);
					await p.getByRole('button', { name: 'Send', exact: true }).click();
					await p.waitForFunction(() => /^Sent\./.test(document.querySelector('#send-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					const line = links(dirs.flow).map((l) => JSON.parse(l)).find((l) => l.url === url);
					claim('paste box: a link is sent, and appended to the inbox as one valid line', /^Sent\. It waits for the next edition\.$/.test(await p.locator('#send-said').innerText()) && !!line && !validateInboxLink(line).length, where, JSON.stringify(line));
					await check(p, where, { marks: false });
					await shot(p, `send-sent-${tag}`);
					await p.locator('#send-url').fill(url);
					await p.getByRole('button', { name: 'Send', exact: true }).click();
					await p.waitForFunction(() => /^Already sent/.test(document.querySelector('#send-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					claim('paste box: a link sent twice is kept once', links(dirs.flow).filter((l) => l.includes(url)).length === 1, where);
					await p.locator('.runhead-settings').click();
					await p.locator('#links').waitFor();
					const row = await p.locator('.sent-row').first().innerText();
					claim('settings: the link just sent heads the list, waiting', row.includes(url.replace('https://www.', '')) && /Waiting for the next edition\./.test(row), where, row);
				}, { key: true });
				// /share from the share sheet or a shortcut, with the key: sent on opening
				const shared = `https://www.interconnects.ai/p/walk-share-${tag}`;
				await open(w, s, `/share?url=${encodeURIComponent(shared)}`, `flow-share ${tag}`, async (p) => {
					const where = `flow-share ${tag}`;
					claim('share: opened by the reader with the key, the link is sent at once', /^Sent\./.test(await p.locator('.share-said').innerText()) && links(dirs.flow).some((l) => l.includes(shared)), where);
					await screen(p, where, `share-sent-${tag}`);
				}, { key: true });
				// /share sent here by another site: shown, and sent only when the reader says so
				const cross = `https://www.interconnects.ai/p/walk-cross-${tag}`;
				const other = BASE.replace('127.0.0.1', 'localhost');
				await open(w, s, '/saved', `flow-share-cross ${tag}`, async (p) => {
					const where = `flow-share-cross ${tag}`;
					await p.goto(`${other}/saved`, { waitUntil: 'networkidle' });
					await p.evaluate((u) => (location.href = u), `${BASE}/share?url=${encodeURIComponent(cross)}`);
					await p.locator('.share-url').waitFor();
					await p.waitForTimeout(300);
					claim('share: sent here by another site, nothing is sent until the reader says so', !links(dirs.flow).some((l) => l.includes(cross)) && (await p.locator('.share-do .retry').count()) === 1, where);
					await p.getByRole('button', { name: 'Send to Stet' }).click();
					await p.waitForFunction(() => /^Sent\./.test(document.querySelector('.share-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					claim('share: confirmed, it is sent', links(dirs.flow).some((l) => l.includes(cross)), where);
				}, { key: true });
				// /share on a device without the key: the key, then the link
				const nokey = `https://www.interconnects.ai/p/walk-nokey-${tag}`;
				await open(w, s, `/share?url=${encodeURIComponent(nokey)}`, `flow-share-nokey ${tag}`, async (p) => {
					const where = `flow-share-nokey ${tag}`;
					await p.getByRole('button', { name: 'Send to Stet' }).click();
					await p.locator('#share-key').waitFor({ timeout: 5000 }).catch(() => {});
					claim('share: without the key, it asks for the key and sends nothing', (await p.locator('#share-key').count()) === 1 && !links(dirs.flow).some((l) => l.includes(nokey)), where);
					await screen(p, where, `share-nokey-${tag}`);
					await p.locator('#share-key').fill(WALK_KEY);
					await p.getByRole('button', { name: 'Use this key' }).click();
					await p.waitForFunction(() => /^Sent\./.test(document.querySelector('.share-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					claim('share: with the key entered, the link goes', links(dirs.flow).some((l) => l.includes(nokey)), where);
				});
			}
		}

		if (want('flow-saved')) {
			await k.serve(dirs.flow, { key: WALK_KEY });
			for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
				const tag = `${w}-${s}`;
				console.log(`flow-saved ${tag}`);
				// saved from The rest, read on Saved (on this device, no key)
				await open(w, s, '/rest', `flow-saved ${tag}`, async (p) => {
					const where = `flow-saved ${tag}`;
					const row = p.locator('#videos .rest-row').first();
					const title = await row.getAttribute('aria-label');
					await row.locator('.save').click();
					await p.waitForTimeout(300);
					claim('the rest: Save marks the row saved', (await row.locator('.save').getAttribute('aria-pressed')) === 'true', where);
					await p.locator('.tabs a[href="/saved"]:visible').click();
					await p.locator('.saved-list').waitFor({ timeout: 5000 }).catch(() => {});
					const got = await p.locator('.saved-item .rest-row').first().innerText().catch(() => '');
					claim('Saved: a row of the rest is there, whole, saying where it came from', got.includes(title ?? '@') && /From the rest of No\. 1, 6 December/.test(got.replace(/ /g, ' ')) && /Not transcribed/.test(got), where, got.slice(0, 160));
					claim('Saved: without the key, it says Saved stays on this device', /^Kept on this device only\./.test(await p.locator('.saved-sync').innerText()), where);
					await screen(p, where, `saved-rest-${tag}`);
				});
				// two devices with the key: what one saves, the other has; what one removes, the other loses
				const a = await k.context(browser, w, s);
				const b = await k.context(browser, w, s);
				try {
					await keyed(a);
					await keyed(b);
					const pa = await a.newPage();
					const pb = await b.newPage();
					k.watch(pa, `flow-sync a ${tag}`);
					k.watch(pb, `flow-sync b ${tag}`);
					await pa.goto(`${BASE}/rest`, { waitUntil: 'networkidle' });
					const row = pa.locator('#repos .rest-row').first();
					const id = await row.locator('.save').getAttribute('data-save-id');
					await row.locator('.save').click();
					await pa.waitForTimeout(1200);
					const server = json<{ entries: { id: string; item?: unknown }[] }>(dirs.flow, 'reader/saved.json').entries.find((e) => e.id === id);
					claim('sync: a save reaches the server', !!server?.item, `flow-sync ${tag}`, String(id));
					await pb.goto(`${BASE}/saved`, { waitUntil: 'networkidle' });
					await pb.waitForFunction((i) => !!document.querySelector(`.saved-item .save[data-save-id="${i}"]`), id, { timeout: 5000 }).catch(() => {});
					claim('sync: the other device has it', (await pb.locator(`.saved-item .save[data-save-id="${id}"]`).count()) === 1, `flow-sync ${tag}`);
					claim('sync: Saved says it is the same on each device', /the same on your other devices/.test(await pb.locator('.saved-sync').innerText()), `flow-sync ${tag}`, await pb.locator('.saved-sync').innerText());
					await check(pb, `flow-sync b ${tag}`, { marks: false });
					await shot(pb, `sync-b-${tag}`);
					await pb.locator(`.saved-item .save[data-save-id="${id}"]`).click();
					await pb.waitForTimeout(1200);
					const gone = json<{ entries: { id: string; item?: unknown }[] }>(dirs.flow, 'reader/saved.json').entries.find((e) => e.id === id);
					claim('sync: a removal is kept on the server as a tombstone', !!gone && !gone.item, `flow-sync ${tag}`);
					await pa.goto(`${BASE}/saved`, { waitUntil: 'networkidle' });
					await pa.waitForTimeout(1000);
					await pa.reload({ waitUntil: 'networkidle' });
					await pa.waitForTimeout(500);
					claim('sync: removed on one device, it is gone from the other', (await pa.locator(`.saved-item .save[data-save-id="${id}"]`).count()) === 0, `flow-sync ${tag}`);
				} finally {
					await a.close();
					await b.close();
				}
			}
		}

		if (want('flow-nav')) {
			await k.serve(dirs.flow, { key: WALK_KEY });
			for (const [w, s] of [[390, 'light'], [768, 'dark'], [1280, 'dark'], [320, 'light']] as const) {
				const tag = `${w}-${s}`;
				console.log(`flow-nav ${tag}`);
				await open(w, s, '/', `flow-nav ${tag}`, async (p, ctx) => {
					const where = `flow-nav ${tag}`;
					await k.swReady(p);
					const h1 = async () => {
						await p.waitForTimeout(250);
						await p.locator('main h1, .tally').first().waitFor({ timeout: 6000 }).catch(() => {});
						return p.evaluate(() => (document.querySelector('.tally') ? 'Today' : (document.querySelector('main h1') as HTMLElement | null)?.innerText ?? ''));
					};
					const go = async (to: string) => {
						if (to === 'Settings') await p.locator('.runhead-settings').click();
						else await p.locator(`.tabs a[href="${{ Today: '/', 'The rest': '/rest', Saved: '/saved' }[to]}"]:visible`).click();
						return h1();
					};
					const route = ['The rest', 'Saved', 'Settings', 'Today', 'Settings', 'The rest', 'Today', 'Saved', 'The rest', 'Settings', 'Saved', 'Today'];
					for (const to of route) {
						const got = await go(to);
						claim(`nav online: to ${to}`, got === to, where, got);
					}
					// everything kept, then no connection
					const kept = () => p.evaluate(async () => {
						const c = await caches.open('stet-pages-1');
						return Promise.all(['/', '/__data.json', '/rest', '/rest/__data.json', '/settings/__data.json'].map(async (k) => !!(await c.match(k))));
					});
					for (let i = 0; i < 60 && !(await kept()).every(Boolean); i++) await p.waitForTimeout(100);
					claim('offline: Today, The rest and Settings are kept on the device', (await kept()).every(Boolean), where, JSON.stringify(await kept()));
					await ctx.setOffline(true);
					for (const to of route) {
						const got = await go(to);
						const r = await p.evaluate(() => ({ notice: (document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent != null, rows: document.querySelectorAll('.rest-row').length, off: (document.querySelector('#edition') as HTMLFieldSetElement | null)?.disabled }));
						const ok = got === to && (to === 'The rest' ? r.notice && r.rows > 0 : to === 'Settings' ? r.notice && r.off === true : to === 'Today' ? r.notice : true);
						claim(`nav offline: to ${to}, the kept copy, said to be offline${to === 'Settings' ? ', read-only' : ''}`, ok, where, `${got} ${JSON.stringify(r)}`);
						if (to === 'The rest' || to === 'Settings') {
							await check(p, `${where} offline ${to}`, { marks: false });
							await shot(p, `offline-${to === 'Settings' ? 'settings' : 'rest'}-${tag}`);
						}
					}
					// a full load offline
					for (const [path, name] of [['/rest', 'The rest'], ['/settings', 'Settings']]) {
						await p.goto(BASE + path, { waitUntil: 'load' });
						claim(`offline: ${name} loads from the device`, (await h1()) === name && (await p.evaluate(() => document.documentElement.hasAttribute('data-offline'))), where);
					}
					await ctx.setOffline(false);
					const back = await go('The rest');
					await p.waitForTimeout(300);
					claim('online again: The rest no longer says it is offline', back === 'The rest' && !(await p.evaluate(() => (document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent != null)), where);
				}, { key: true });
			}
		}
	}

	if (want('flow')) {
		const wrote = (readdirSync(join(dirs.flow, 'reader')) as string[]).sort();
		claim('writes: the app wrote only inside reader/, mode 700, and left no temp files', outside(dirs.flow) === flowBefore && (statSync(join(dirs.flow, 'reader')).mode & 0o777) === 0o700 && wrote.every((f) => ['links.jsonl', 'saved.json', 'settings.json'].includes(f)), 'flow data', wrote.join(' '));
	}

	// ------------------------------------------------------------------ the pipeline's edition: The rest, read only

	if (want('real')) {
		const real = k.realEdition();
		if (real?.rest) {
			await k.serve(k.realDir);
			for (const [w, s] of [[390, 'light'], [1280, 'dark'], [320, 'light']] as const) {
				const tag = `${w}-${s}`;
				await open(w, s, '/rest', `real rest ${tag}`, async (p) => {
					await screen(p, `real rest ${tag}`, `real-rest-${tag}`);
					claim('real: The rest lists the pipeline\'s rows', (await p.locator('.rest-row').count()) === real.rest.reduce((n: number, x: Ed) => n + x.items.length, 0), `real rest ${tag}`);
				});
			}
		} else console.log('real: the pipeline\'s edition has no rest yet, skipped');
	}
	void cpSync;
}
