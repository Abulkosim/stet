// The walk, widened: The rest, Settings, sending links, the owner key and Saved across
// devices. Run from walk.ts with its helpers; every server it starts reads and writes a
// data folder of its own under the walk's temp folder, never web/../data. The owner key
// is made up (WALK_KEY) and is not a secret.
//
//   pnpm walk --only=rest,settings,share,flow

import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { COOKIE } from '../src/lib/server/owner.ts';
import { newSession } from '../src/lib/server/sessions.ts';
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
	// the folder being served: a device is signed in with a session kept there (review 4, finding 10)
	let servedDir = '';
	const serve = async (dir: string, opts?: { key?: string }) => {
		servedDir = dir;
		await k.serve(dir, opts);
	};
	const session = () => newSession({ data: servedDir } as never, WALK_KEY);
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
			{ name: COOKIE, value: await session(), url: BASE, httpOnly: true, sameSite: 'Strict' },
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
			[...document.querySelectorAll<HTMLElement>('.runhead-settings, .rest-toc a, .settings-toc li > a, .ri-in, .set-look a, .sent-url, .sent-place a, .share-not, .share-next a, .send-row > *, .field input, .field textarea, [data-slot="select-trigger"], [data-slot="button"], .disclose, .source-remove, .device-all, .retry')]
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
				// the tick of a checked box is the reader's mark (DIRECTION.md amendment 26)
				if (el.closest('.wordmark, .save, .stet-mark, [data-marks]') || el.matches('.stet-check svg, .stet-check svg *')) continue;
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
		await serve(wdir('w-brief', [brief]), { key: WALK_KEY });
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
		await serve(dirs.fresh, { key: WALK_KEY });
		await each(async (w, s, tag) => {
			console.log(`rest ${tag}`);
			await open(w, s, '/rest', `rest ${tag}`, async (p) => {
				const where = `rest ${tag}`;
				await screen(p, where, `rest-${tag}`);
				const r = await p.evaluate(() => ({
					h2: [...document.querySelectorAll('.rest-section > h2')].map((h) => (h as HTMLElement).innerText.replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ').trim()),
					toc: [...document.querySelectorAll('.rest-toc a')].map((a) => (a as HTMLElement).innerText.replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ').trim()),
					videos: [...document.querySelectorAll('#videos .ri')].map((r) => (r as HTMLElement).innerText),
					story: [...document.querySelectorAll('.ri-in')].map((a) => a.getAttribute('href')),
					rows: [...document.querySelectorAll('.rest-list .ri')].map((r) => ({ href: r.querySelector('.ri-title a')?.getAttribute('href'), save: r.querySelector('.ri-foot .save') !== null })),
					// titles are never cut or clipped: each is whole in the page and inside its column (review 4, F10, F13)
					clipped: [...document.querySelectorAll('.ri-title')].filter((h) => h.scrollWidth > h.clientWidth + 1 || /…$/.test(h.textContent ?? '')).map((h) => h.textContent?.slice(0, 40)),
					underlined: [...document.querySelectorAll('.ri-title a')].filter((a) => getComputedStyle(a).textDecorationLine.includes('underline')).length,
					// N1: inline code is set as code, as on Today; no backtick shows
					ticks: [...document.querySelectorAll('.rest')].flatMap((m) => { const w = document.createTreeWalker(m, NodeFilter.SHOW_TEXT); const out: string[] = []; for (let n = w.nextNode(); n; n = w.nextNode()) if (n.textContent?.includes('`')) out.push(n.textContent.slice(0, 60)); return out; }),
					// E (app-6): the story a row is part of is a short link on the quiet line, "In No. 1",
					// its spoken name the story's headline; the row has one headline, the find's
					storyLine: [...document.querySelectorAll('.ri-in')].length > 0 && [...document.querySelectorAll('.ri-in')].every((a) => a.closest('.ri-meta') && /^In No\.\s1$/.test((a.firstChild?.textContent ?? '').trim()) && (a.textContent ?? '').length > 12) && !document.querySelector('.ri-story') && [...document.querySelectorAll('.ri')].every((r) => r.querySelectorAll('h3').length === 1),
					// the first find starts no lower than about 300px at 390 wide (app-6, E)
					firstTop: (document.querySelector('.rest-list .ri') as HTMLElement | null)?.getBoundingClientRect().top ?? 0,
					// a release's range is plain continuous text: "3 releases, 2.1.336–2.1.338"
					ranges: [...document.querySelectorAll('.ri-range')].map((e) => (e as HTMLElement).innerText),
					current: document.querySelector('.tabs a[aria-current="page"]:not(.tabs--foot a)')?.textContent ?? document.querySelector('.tabs a[aria-current="page"]')?.textContent,
				}));
				const want4 = fresh.rest.map((x: Ed) => `${{ threads: 'Threads', videos: 'Videos', changelogs: 'Changelogs', repos: 'Repositories' }[x.kind as string]} ${x.items.length + x.more}`);
				claim('the rest: four kinds, in order, each with its count', JSON.stringify(r.h2) === JSON.stringify(want4), where, `${r.h2} vs ${want4}`);
				claim('the rest: the contents name each kind and its count', JSON.stringify(r.toc) === JSON.stringify(want4), where, String(r.toc));
				claim('N1: no Markdown backtick shows on The rest', r.ticks.length === 0, where, r.ticks.slice(0, 3).join(' | '));
				claim('E: a row\'s story is a short "In No. 1" link on its quiet line, named by the story\'s headline; one headline a row', r.storyLine, where);
				if (w === 390) claim('E: the first find starts no lower than 300px at 390 wide', r.firstTop > 0 && r.firstTop <= 300, where, `${Math.round(r.firstTop)}px`);
				claim('E: a release\'s range reads as continuous text', r.ranges.every((t) => /^\d+\s+releases?(, \S+–\S+|, \S+)?$/.test(t.trim())), where, r.ranges.slice(0, 3).join(' | '));
				claim('the rest: every video says "Not transcribed" in plain sight', r.videos.length === 8 && r.videos.every((v) => /Not transcribed/.test(v)), where, String(r.videos.length));
				const ids = new Set(fresh.stories.map((x: Ed) => `/#${x.id}`));
				const linked = fresh.rest.flatMap((x: Ed) => x.items).filter((i: Ed) => i.storyId).length;
				claim('the rest: "In today\'s edition" leads to the story on Today', r.story.length === linked && r.story.every((h) => ids.has(h!)), where, `${r.story.length} of ${linked}`);
				const urls = fresh.rest.flatMap((x: Ed) => x.items.map((i: Ed) => i.url));
				claim('the rest: every row\'s title is its original, one tap away, with Save on its line of facts', r.rows.length === urls.length && r.rows.every((x, i) => x.href === urls[i] && x.save), where, `${r.rows.length} rows`);
				claim('the rest: no title is clipped or cut short', !r.clipped.length, where, r.clipped.join('; '));
				claim('the rest: titles carry no standing underline (review 4, f)', r.underlined === 0, where, String(r.underlined));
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
				// N10: no line in a row is wider than the row (the meta line, the release range)
				const wide = await p.evaluate(() => [...document.querySelectorAll('.ri-meta, .ri-range, .ri-in')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis').map((e) => `${e.className} ${e.scrollWidth - e.clientWidth}px`));
				claim('N10: at 200% no meta or range line overflows its row', !wide.length, where, wide.slice(0, 3).join('; '));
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
				claim('the rest: a kind with none listed says how many more were seen', /5 more were seen\. The rest lists the first 40 of each kind\./.test(t.repos), where, t.repos.slice(0, 80));
			}],
			['noedition', dirs.noedition, async (p, where) => claim('the rest: no edition yet says so', (await p.locator('main h1').innerText()) === 'No edition yet.', where)],
			['fallback', dirs.fallback, async (p, where) => claim('the rest: a failed edition shows the last good one\'s rest, and says so', /failed its checks, so this is the rest of the last good one/.test(await p.locator('.rest-head').innerText()) && (await p.locator('.ri').count()) > 0, where)],
			['stale', dirs.stale, async (p, where) => claim('the rest: an old edition says so', /No newer one has been made since/.test(await p.locator('.rest-head').innerText()), where)],
		];
		for (const [name, dir, test] of states) {
			await serve(dir, { key: WALK_KEY });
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
				const r = await p.evaluate(() => ({ key: !!document.querySelector('#owner-key'), disabled: !document.querySelector('#depth, #on-0, #add-url, [data-slot="checkbox"]') && document.querySelectorAll('.set-values dt').length === 3, promise: /Each change is saved/.test(document.querySelector('main')!.textContent ?? ''), lead: document.querySelector('.settings-sub--lead')?.textContent, first: document.querySelector('.settings-head h1 + p')?.className }));
				claim('H: without the key, values are labelled text, not controls; nothing promises saving', r.disabled && !r.promise, where, JSON.stringify(r));
				claim('settings: without the key, it says so first, then the key field, and the rest is read-only', r.key && r.disabled && r.lead === 'You can read settings on this device. Enter the owner key to make changes or send links.' && /settings-sub--lead/.test(r.first ?? ''), where, JSON.stringify(r));
				// impeccable app-7 e: read-only, the select code is never fetched, not even when the page is idle
				const sel = (JSON.parse(readFileSync(join(k.web, '.svelte-kit/output/client/.vite/manifest.json'), 'utf8')) as Record<string, { file: string }>)['src/lib/components/ValueSelect.svelte'].file.split('/').pop()!;
				await p.waitForTimeout(2500);
				const got = await p.evaluate((f) => performance.getEntriesByType('resource').filter((e) => e.name.includes(f)).length, sel);
				claim('impeccable app-7 e: read-only Settings fetches no select code, even when idle', got === 0, where, `${sel}: ${got}`);
			}],
			['', dirs.fresh, true, WALK_KEY, async (p, where) => {
				const r = await p.evaluate(() => ({
					disabled: !document.querySelector('#depth') || (document.querySelector('#depth') as HTMLButtonElement).disabled,
					look: [...document.querySelectorAll('.set-look li')].map((l) => (l as HTMLElement).innerText),
					sent: [...document.querySelectorAll('.sent-h')].map((l) => (l as HTMLElement).innerText),
					places: [...document.querySelectorAll('.sent-place a')].map((a) => `${a.textContent} ${a.getAttribute('href')}`),
					limits: document.querySelectorAll('.limits li').length,
					zone: (document.querySelector('#timezone') as HTMLElement).textContent ?? '',
				}));
				claim('settings: with the key, the controls can be used', !r.disabled, where);
				// E: the zone button is spoken as the zone's own name, "Asia/Tashkent", not "Asia / Tashkent"
				const spoken = await p.evaluate(() => { const b = document.querySelector('#timezone')!; const c = b.cloneNode(true) as HTMLElement; c.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove()); return c.textContent?.replace(/\s+/g, ' ').trim() ?? ''; });
				claim('E: the zone button\'s spoken name carries "Asia/Tashkent"', spoken.includes('Asia/Tashkent'), where, spoken);
				// E: the retired sync keys are taken out of localStorage when the app starts
				const left = await p.evaluate(async () => { localStorage.setItem('stet:saved-sync', '1'); localStorage.setItem('stet:saved-tombs', '[]'); return true; });
				await p.reload({ waitUntil: 'networkidle' });
				const gone = await p.evaluate(() => ['stet:saved-sync', 'stet:saved-tombs'].filter((x) => localStorage.getItem(x) !== null));
				claim('E: the retired sync keys are removed from localStorage on start', left && gone.length === 0, where, gone.join(' '));
				claim('settings: failing and quiet sources are listed first, one line each, with the last good read', r.look.length >= 4 && r.look.some((l) => /page missing on 4\sruns\s*Last good read/.test(l)) && r.look.some((l) => /nothing new for over a week/.test(l)) && r.look.some((l) => /network failed on 2\sruns/.test(l)), where, r.look.join(' | '));
				claim('settings: "Publishing less often" is apart from what is failing', (await p.locator('.set-look--quiet li').count()) >= 1 && !(await p.locator('.set-look:not(.set-look--quiet)').innerText()).includes('nothing new for over a week'), where);
				// N7: an 80-character unbroken name in the needs-a-look list never pushes the page sideways
				const sideways = await p.evaluate(() => {
					const a = document.querySelector<HTMLElement>('.set-look li > a');
					if (!a) return -1;
					const was = a.textContent;
					a.textContent = 'x'.repeat(80);
					const over = document.documentElement.scrollWidth - innerWidth;
					a.textContent = was;
					return over;
				});
				claim('N7: an 80-character source name in the failing list does not scroll the page sideways', sideways === 0, where, String(sideways));
				claim('settings: each section leads with what is set now, in words', (await p.locator('.set-now').count()) >= 4, where);
				claim('settings: each sent link says what became of it', r.sent.some((x) => /^Waiting for the next edition\./.test(x)) && r.sent.some((x) => /^Read for the edition of/.test(x)) && r.sent.some((x) => /^Could not be read: the site refused \(403\)/.test(x)), where, r.sent.join(' | '));
				claim('settings: a link read for the edition shown links to where it ended; an older one says it in words', /^In The rest \/rest(#ri-[\w-]+)? \| In the cut list \/#(cut|trim-[\w-]+) \| In today's edition \/#claude-code-2-1-337$/.test(r.places.join(' | ')) && r.sent.some((x) => /^Read for the edition of 5\u00a0December, as a story\./.test(x)), where, `${r.places.join(' | ')} || ${r.sent.join(' | ')}`);
				claim('settings: what Stet cannot follow is listed', r.limits === 3, where);
				const tag = where.split(' ').pop()!;
				if (/^(390|1280)-/.test(tag)) {
					await k.scrollTo(p, '.sent');
					await shot(p, `settings-sent-${tag}`);
				}
				claim('settings: the time zone is the one set', r.zone.startsWith('Asia/Tashkent'), where, r.zone);
				claim('E: the depth help says only "Quiet days may have fewer stories.", and is read with the control', (await p.locator('#depth-help').innerText()).trim() === 'Quiet days may have fewer stories.' && (await p.locator('#depth').getAttribute('aria-describedby'))!.includes('depth-help'), where);
				// the cut-list place leads to the item itself: the list opened, the item in view, marked
				if (where.endsWith('390-light')) {
					const q = await p.context().newPage();
					await q.goto(`${BASE}/settings`, { waitUntil: 'networkidle' });
					const cut = q.locator('.sent-place a', { hasText: 'In the cut list' });
					const href = await cut.getAttribute('href');
					if (href?.startsWith('/#trim-')) {
						await cut.click();
						await q.waitForURL(/#trim-/);
						await q.waitForTimeout(700);
						const r2 = await q.evaluate((id) => { const el = document.getElementById(id); const b = el?.getBoundingClientRect(); return { open: (document.querySelector('#cut') as HTMLDetailsElement).open, seen: !!b && b.top >= 0 && b.bottom <= innerHeight, found: !!el?.classList.contains('found') }; }, decodeURIComponent(href.slice(2)));
						claim('settings: "In the cut list" opens the cut list at that item, marked', r2.open && r2.seen && r2.found, where, JSON.stringify(r2));
					} else claim('settings: "In the cut list" opens the cut list at that item, marked', false, where, `no trim id: ${href}`);
					await q.close();
				}

			}],
			['bare', dirs.bare, true, WALK_KEY, async (p, where) => {
				const t = (await p.locator('main').innerText()).replace(/\u00a0/g, ' ');
				claim('settings: nothing from the pipeline yet says so, and the defaults are shown', /No run has listed the sources yet/.test(t) && /No run has been recorded yet/.test(t) && /these are the defaults/.test(t) && /None yet\./.test(t), where);
			}],
			['damaged', dirs.damaged, true, WALK_KEY, async (p, where) => {
				const t = (await p.locator('main').innerText()).replace(/\u00a0/g, ' ');
				claim('settings: damaged files are named, and the page still works', /Stet's app could not read this file/.test(t) && !/next edition uses them/.test(t) && /Start again from the defaults/.test(t) && /list of sources from the last run failed its checks/.test(t) && /record of the last run failed its checks/.test(t) && /2 lines in the list of sent links could not be read/.test(t), where);
			}],
			['failed', dirs.stale, true, WALK_KEY, async (p, where) => {
				const t = (await p.locator('#edition').innerText()).replace(/\u00a0/g, ' ');
				claim('settings: a failed run says why, that the schedule gave up, and that the settings were ignored, in words', /The last run failed at .*: the writer took too long\. Today's edition failed three times\. It will try again tomorrow\. Your last change could not be used; the defaults ran\./.test(t), where, t.slice(0, 300));
			}],
			['off', dirs.off, false, undefined, async (p, where) => {
				const t = (await p.locator('.settings-head').innerText()).replace(/\u00a0/g, ' ');
				claim('settings: with no key on the server, writes are off and it says so', /Changes are off: this server has no owner key set/.test(t) && (await p.evaluate(() => !document.querySelector('#depth') && !!document.querySelector('.set-values') && !/Each change is saved/.test(document.querySelector('main')!.textContent ?? ''))), where);
			}],
		];
		let served = '';
		for (const [name, dir, key, serverKey, test] of states) {
			const id = `${dir}|${serverKey}`;
			if (served !== id) await serve(dir, serverKey ? { key: serverKey } : {});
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
		await serve(dirs.fresh, { key: WALK_KEY });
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
				// impeccable app-7 f: "Edit" and every topic's name keep their words whole at 200% (Edit may go to a line of its own)
				const broken = await p.evaluate(() => {
					const out: string[] = [];
					for (const el of document.querySelectorAll('.topic-name, .topic-open')) {
						const t = el.firstChild?.nodeType === 3 ? el.firstChild : [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent!.trim());
						if (!t) continue;
						const text = t.textContent!;
						for (const m of text.matchAll(/\S+/g)) {
							const r = document.createRange();
							r.setStart(t, m.index!);
							r.setEnd(t, m.index! + m[0].length);
							const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
							if (tops.size > 1) out.push(`${el.className.split(' ')[0]}: ${m[0]}`);
						}
					}
					return out;
				});
				claim('impeccable app-7 f: at 200% "Edit" and topic names are not broken mid-word', !broken.length && (await p.locator('.topic-open').count()) > 0, where, broken.slice(0, 6).join('; '));
				await shot(p, `settings-200-${w}`);
				await k.scrollTo(p, '#sources', -8);
				await shot(p, `settings-200-sources-${w}`);
			}, { key: true });
		}
		for (const w of [390, 1280]) {
			await open(w, 'light', '/settings', `settings forced ${w}`, async (p) => {
				const where = `settings forced ${w}`;
				const f = await p.evaluate(() => ({ box: getComputedStyle(document.querySelector('.stet-check > span')!).borderTopStyle, ring: getComputedStyle(document.querySelector('#time')!).borderTopStyle, sel: getComputedStyle(document.querySelector('#depth')!).borderTopStyle }));
				claim('forced colours: checkboxes and fields keep their outline', f.box === 'solid' && f.ring === 'solid' && f.sel === 'solid', where, JSON.stringify(f));
				await screen(p, where, `settings-forced-${w}`, { forced: true });
			}, { forced: true, key: true });
		}
		// the library's controls, each opened, chosen and typed into, by pointer and by keys, at
		// 320 (and with the on-screen keyboard's height), at 200% text, dark, in forced colours
		// and with reduced motion (round two: every new control in the walk)
		{
			const keep = readFileSync(join(dirs.fresh, 'reader/settings.json'), 'utf8');
			const runs: [number, Scheme, string, { forced?: boolean; zoom?: boolean; still?: boolean; short?: boolean }][] = [
				[320, 'light', '320', {}],
				[390, 'dark', '390-dark', {}],
				[1280, 'light', '1280', {}],
				[320, 'light', '320-200', { zoom: true }],
				[390, 'light', '390-forced', { forced: true }],
				[390, 'light', '390-still', { still: true }],
				[320, 'light', '320-keyboard', { short: true }],
			];
			for (const [w, s, tag, o] of runs) {
				await open(w, s, '/settings', `controls ${tag}`, async (p) => {
					const where = `controls ${tag}`;
					if (o.zoom) await p.addStyleTag({ content: 'html { font-size: 200% !important; }' });
					if (o.still) await p.emulateMedia({ reducedMotion: 'reduce' });
					// the on-screen keyboard leaves about 380px of a phone's height
					if (o.short) await p.setViewportSize({ width: w, height: 380 });
					const inView = (sel: string) => p.evaluate((q) => { const el = document.querySelector(q); if (!el) return 'missing'; const r = el.getBoundingClientRect(); return r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5 ? 'ok' : `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)} in ${innerWidth}x${innerHeight}`; }, sel);
					const over = () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
					// the number of stories: a select, by keys
					await k.scrollTo(p, '#depth', -60);
					await p.locator('#depth').focus();
					await p.keyboard.press('Enter');
					await p.locator('[role="listbox"]').waitFor({ timeout: 3000 }).catch(() => {});
					claim('controls: the stories select opens with Enter, inside the screen', (await inView('[role="listbox"]')) === 'ok', where, await inView('[role="listbox"]'));
					if (o.still) claim('controls: with reduced motion nothing animates as it opens', (await p.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)) === 0, where);
					if (o.forced) claim('controls: in forced colours an open list keeps its edge', (await p.evaluate(() => getComputedStyle(document.querySelector('[role="listbox"]')!).borderTopStyle)) === 'solid', where);
					if (o.forced) {
						// N6: the active option is seen without colour: underlined, and the chosen one has its rule
						await p.keyboard.press('ArrowDown');
						const act = await p.evaluate(() => { const h = document.querySelector('[role="option"][data-highlighted]'); const c = document.querySelector('[role="option"][data-selected] span[aria-hidden]') ?? document.querySelector('[role="option"] span[aria-hidden]'); return { line: h ? getComputedStyle(h).textDecorationLine : 'none', rule: c ? getComputedStyle(c).borderLeftStyle : 'none' }; });
						claim('N6: in forced colours the active option is underlined and the chosen one keeps its rule', act.line.includes('underline') && act.rule === 'solid', where, JSON.stringify(act));
						await p.keyboard.press('ArrowUp');
					}
					await shot(p, `controls-select-${tag}`);
					await p.keyboard.press('ArrowDown');
					await p.keyboard.press('Enter');
					await p.waitForLoadState('networkidle');
					claim('controls: a number is chosen with the arrows and Enter, and focus returns to the field', (await p.locator('[role="listbox"]').count()) === 0 && (await p.evaluate(() => document.activeElement?.id)) === 'depth' && (await p.locator('#depth').innerText()).trim() !== '6', where, (await p.locator('#depth').innerText()).trim());
					// the time zone: type to search
					await k.scrollTo(p, '#timezone', -60);
					await p.locator('#timezone').click();
					await p.keyboard.type('york');
					await p.waitForTimeout(200);
					const opts = await p.locator('[role="option"]:visible').allInnerTexts();
					claim('controls: the time zone is found by typing part of its name', opts.length >= 1 && opts.every((x) => /york/i.test(x)), where, opts.slice(0, 3).join(' | '));
					claim('controls: the time zone list is inside the screen', /^ok$/.test(await inView('[data-slot="command"], [role="listbox"]')), where, await inView('[data-slot="command"], [role="listbox"]'));
					claim('controls: nothing scrolls sideways with a list open', (await over()) <= 0, where, String(await over()));
					await shot(p, `controls-zone-${tag}`);
					await p.keyboard.press('Enter');
					await p.waitForLoadState('networkidle');
					claim('controls: Enter takes the zone found', /^America\/New_York/.test(await p.locator('#timezone').innerText()), where, await p.locator('#timezone').innerText());
					// the time: one text field, typed as people type it, made when Enter is pressed (A1)
					await k.scrollTo(p, '#time', -60);
					await p.locator('#time').fill('0800');
					await p.keyboard.press('Enter');
					await p.waitForLoadState('networkidle');
					claim('controls: the time is typed as 0800 and reads 08:00', (await p.locator('#time').inputValue()) === '08:00', where, await p.locator('#time').inputValue());
					// a topic's fields open with Enter on Edit
					await k.scrollTo(p, '.topic-open', -60);
					await p.locator('.topic-open').first().focus();
					await p.keyboard.press('Enter');
					claim('controls: Edit opens the name and the words', await p.locator('#name-0').isVisible(), where);
					claim('controls: the words field grows with its words', await p.locator('#words-0').evaluate((el) => el.scrollHeight <= el.clientHeight + 1), where);
					await shot(p, `controls-topic-${tag}`);
					// a confirmation: open, Escape, focus back where it was
					// ("Sign out all other devices" shows only with another device signed in; a source's Remove asks the same way)
					const asker = (await p.locator('.device-all').count()) ? '.device-all' : '.source-remove';
					await k.scrollTo(p, asker, -200);
					await p.locator(asker).first().focus();
					await p.keyboard.press('Enter');
					await p.getByRole('alertdialog').waitFor({ timeout: 3000 }).catch(() => {});
					claim('controls: a sign-out or a removal asks first, in a dialog inside the screen', (await inView('[role="alertdialog"]')) === 'ok', where, await inView('[role="alertdialog"]'));
					await shot(p, `controls-dialog-${tag}`);
					await p.keyboard.press('Escape');
					await p.getByRole('alertdialog').waitFor({ state: 'detached', timeout: 2000 }).catch(() => {});
					await p.waitForTimeout(100);
					claim('controls: Escape closes it and focus goes back', (await p.getByRole('alertdialog').count()) === 0 && (await p.evaluate((c) => !!document.activeElement?.matches(c), asker)), where);
					if (o.zoom || w === 320) claim('controls: no sideways scroll', (await over()) <= 0, where, String(await over()));
					// (text set to 200% after loading moves everything once, by design: the shared check is for the others)
					if (!o.zoom) await check(p, where, { marks: false });
				}, { key: true, forced: o.forced });
				writeFileSync(join(dirs.fresh, 'reader/settings.json'), keep);
			}
			// the phone's contents: one "Jump to" control that lands the section's heading at the top
			await open(390, 'light', '/settings', 'controls jump', async (p) => {
				await p.locator('.jump-trigger').click();
				claim('H: "Jump to" is a text control with a chevron that opens the sections as links', (await p.locator('.jump-trigger').getAttribute('aria-expanded')) === 'true' && (await p.locator('.jump-list a').count()) >= 5 && (await p.locator('.jump-trigger').evaluate((b) => getComputedStyle(b).borderTopStyle)) === 'none', 'controls jump');
				await p.locator('.jump-list a', { hasText: 'Sending links' }).click();
				await p.waitForTimeout(400);
				const top = await p.locator('#links-h').evaluate((el) => Math.round(el.getBoundingClientRect().top));
				claim('settings: "Jump to" lands the section heading at the top, focused', top >= 0 && top <= 40 && (await p.evaluate(() => document.activeElement?.id)) === 'links-h', 'controls jump', String(top));
				// the address shown for sending is the one the page was opened at, with Copy (in the DOM, folded)
				claim('settings: the address for sending is the one this page was opened at', (await p.locator('#share-address').innerText()) === `${BASE}/share?url=`, 'controls jump', await p.locator('#share-address').innerText());
				claim('settings: each way of sending from another app is behind its own named fold', (await p.locator('.send-way-open').count()) === 3 && !(await p.locator('.bookmarklet').isVisible()) && !(await p.locator('#share-address').isVisible()), 'controls jump');
				await p.locator('.send-way-open', { hasText: 'iPhone' }).click();
				claim('settings: the address and Copy are inside the phone\'s fold', await p.locator('#share-address').isVisible(), 'controls jump');
			}, { key: true });
			await open(1280, 'light', '/settings', 'controls toc', async (p) => {
				await k.scrollTo(p, '#sources', 0);
				await p.waitForTimeout(400);
				claim('settings: the contents mark the section in view', (await p.locator('.settings-toc a[aria-current="location"]').innerText()) === 'Sources', 'controls toc', await p.locator('.settings-toc a[aria-current="location"]').innerText().catch(() => 'none'));
			}, { key: true });
		}
	}

	// ------------------------------------------------------------------ sending a link: /share

	if (want('share')) {
		await serve(dirs.fresh, { key: WALK_KEY });
		const states: [string, string, (p: Page, where: string) => Promise<void>][] = [
			['confirm', `/share?url=https%3A%2F%2Fwww.interconnects.ai%2Fp%2Fthe-state-of-open-models-december&title=${encodeURIComponent('<b>The state of open models</b>')}`, async (p, where) => {
				const r = await p.evaluate(() => ({ link: document.querySelector('.share-url')?.textContent, h1: document.querySelector('main h1')?.textContent, b: document.querySelectorAll('main h1 b').length, button: document.querySelector('.share-do button')?.textContent, gap: document.querySelector('.share-do')!.getBoundingClientRect().top - document.querySelector('.share-page')!.getBoundingClientRect().bottom }));
				// N9: a quiet button is drawn in the second ink, not the browser's button black
				const ink = await p.evaluate(() => { const t = document.createElement('span'); t.style.color = 'var(--ink-2)'; document.body.append(t); const c = getComputedStyle(t).color; t.remove(); return { want: c, got: getComputedStyle(document.querySelector('.share-not')!).color }; });
				claim('N9: a quiet button is in the second ink', ink.want === ink.got, where, JSON.stringify(ink));
				claim('share: the page being sent is the heading (its title, as text), its address under it, then one button to send it', r.h1 === 'The state of open models' && r.b === 0 && r.link === 'https://www.interconnects.ai/p/the-state-of-open-models-december' && r.button === 'Send for the next edition' && r.gap <= 24, where, JSON.stringify(r));
			}],
			['invalid', `/share?url=${encodeURIComponent('<img src=x onerror="document.title=1">javascript:alert(1)')}`, async (p, where) => {
				const r = await p.evaluate(() => ({ text: document.querySelector('main')?.textContent ?? '', img: document.querySelectorAll('main img').length, title: document.title }));
				claim('share: something that is not a public address is shown as text and refused, with why', /does not take this address/.test(r.text) && /whole web address/.test(r.text) && r.img === 0 && r.title !== '1' && /<img src=x/.test(r.text), where, r.text.slice(0, 160));
			}],
			['junk', `/share?url=${encodeURIComponent('javascript:alert(1)//https://a.org/')}`, async (p, where) => claim('share: no link is pulled out of junk; the whole is refused', (await p.locator('.share-url').count()) === 0 && /does not take this address/.test(await p.locator('main').innerText()), where)],
			['longhost', `/share?url=${encodeURIComponent(`https://${'a-very-long-subdomain-name-for-testing'.repeat(1)}.${'and-another-long-label-here'}.example-blog.dev/p/1`)}`, async (p, where) => {
				const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
				claim('share: a long host wraps, nothing scrolls sideways', o <= 0, where, `${o}px`);
			}],
			['notitle', `/share?url=${encodeURIComponent('https://www.anthropic.com/news/claude-walk')}`, async (p, where) => {
				const r = await p.evaluate(() => ({ text: (document.querySelector('.share-page') as HTMLElement).innerText, link: document.querySelector('.share-url a')?.getAttribute('href') }));
				const hosts = r.text.split('anthropic.com').length - 1;
				claim('F18: with no title the host shows once; the whole address is one tap away', hosts === 1 && r.link === 'https://www.anthropic.com/news/claude-walk' && (await p.locator('.share-addr-open').count()) === 1, where, JSON.stringify(r));
			}],
			['empty', '/share', async (p, where) => claim('share: nothing to send says so', /Nothing came to send/.test(await p.locator('main').innerText()), where)],
			['long', `/share?title=A%20post&text=${encodeURIComponent('https://example-blog.dev/posts/a-very-long-path-that-goes-on/and-on/without-a-single-space-in-it-to-break-at-2026-12-06?ref=share')}`, async (p, where) => claim('share: Android\'s text is taken when it is one whole address', (await p.locator('.share-url').innerText()).startsWith('https://example-blog.dev/posts/'), where)],
		];
		for (const [name, path, test] of states)
			await each(async (w, s, tag) => {
				console.log(`share-${name} ${tag}`);
				await open(w, s, path, `share-${name} ${tag}`, async (p) => {
					await screen(p, `share-${name} ${tag}`, `share-${name}-${tag}`);
					if (s === 'light') await test(p, `share-${name} ${tag}`);
				});
			});
		await serve(dirs.off);
		await each(async (w, s, tag) => {
			console.log(`share-off ${tag}`);
			await open(w, s, '/share?url=https%3A%2F%2Fsimonwillison.net%2F2026%2FDec%2F6%2F', `share-off ${tag}`, async (p) => {
				await screen(p, `share-off ${tag}`, `share-off-${tag}`);
				if (s === 'light') claim('share: with no key on the server, sending is off and it says so', /Sending is off/.test(await p.locator('main').innerText()), `share-off ${tag}`);
			});
		});
		for (const w of [320, 390]) {
			await serve(dirs.fresh, { key: WALK_KEY });
			await open(w, 'light', states.find(([n]) => n === 'long')![1], `share 200% ${w}`, async (p) => {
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
			if (init.cookie) headers.set('cookie', `${COOKIE}=${await session()}`);
			const res = await fetch(BASE + path, { ...init, headers });
			const text = await res.text();
			return { status: res.status, text, headers: res.headers };
		};
		const same = { origin: BASE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };

		if (want('flow-api')) {
			console.log('flow-api');
			await serve(dirs.off);
			const off = await api('/api/inbox', { method: 'POST', headers: same, body: JSON.stringify({ url: 'https://example.org/a' }), cookie: true });
			claim('api: with no key on the server, every write says writes are off', off.status === 503 && /writes-off/.test(off.text), 'flow-api off', `${off.status} ${off.text}`);
			const offKey = await api('/api/owner', { method: 'POST', headers: same, body: JSON.stringify({ key: WALK_KEY }) });
			claim('api: with no key on the server, a key is not taken', offKey.status === 503, 'flow-api off', String(offKey.status));
			await serve(dirs.flow, { key: WALK_KEY });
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
				['Saved on the server (cut in round three)', '/api/saved', { method: 'POST', headers: same, body: JSON.stringify({ entries: [] }), cookie: true }, 404],
				['a link kept for another Stet', '/api/inbox', { method: 'POST', headers: same, body: JSON.stringify({ url: 'https://example.org/other', installation: 'zzzzzzzzzzzzzzzz' }), cookie: true }, 409],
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
				await serve(dirs.flow, { key: WALK_KEY });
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
					claim('key: the right key opens the controls', (await p.locator('#key').count()) === 0 && (await p.evaluate(() => !!document.querySelector('#depth') && !(document.querySelector('#depth') as HTMLButtonElement).disabled)), where);
					claim('key: taking the key is said, and focus goes there', (await p.evaluate(() => document.activeElement?.id)) === 'key-taken' && /The key is taken/.test(await p.locator('#key-taken').innerText()), where);
					claim('key: the device keeps a token in an httpOnly, strict cookie, not the key', !!c && c.httpOnly && c.sameSite === 'Strict' && !c.value.includes(WALK_KEY), where, JSON.stringify({ httpOnly: c?.httpOnly, sameSite: c?.sameSite }));
					claim('key: the page cannot read the token', !(await p.evaluate(() => document.cookie)).includes(COOKIE), where);
					await p.reload({ waitUntil: 'networkidle' });
					claim('key: kept after a reload', (await p.locator('#key').count()) === 0 && (await p.locator('#device').innerText()).includes('This device has the owner key'), where);
					await shot(p, `key-ok-${tag}`);
					const names = await p.locator('#device button').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).innerText.replace(/\s+/g, ' ').trim() + '|' + (b.getAttribute('aria-label') ?? '')));
					claim('P3: every device sign-out button has its own name', new Set(names).size === names.length, where, names.join(' / '));
					// impeccable app-7 a and b: with the list of devices damaged, a sign-out says why once and never "no key";
					// the key entered again keeps a copy of the damaged list before a new one is written
					if (tag === '390-light') {
						const reader = join(dirs.flow, 'reader');
						writeFileSync(join(reader, 'sessions.json'), '{"schema": 2, "salt": "cut sho');
						await p.getByRole('button', { name: 'Sign out this device' }).click();
						await p.waitForLoadState('networkidle');
						await p.waitForTimeout(300);
						const live = await p.locator('main > [aria-live="polite"]').first().innerText().catch(() => '');
						const text = (await p.locator('main').innerText()).replace(/\s+/g, ' ');
						claim('impeccable app-7 a: a failed sign-out says its reason once, and the page does not say this device has no key', /^Not signed out: Stet could not read/.test(live) && !/Not signed out\. Not signed out/.test(text + live) && !/does not have the owner key/.test(text) && /whether this device has the owner key is not known/.test(text) && !!(await cookieOn(ctx)), where, `"${live}" | ${text.match(/[^.]*owner key[^.]*\./g)?.join(' / ')}`);
						await p.locator('#owner-key').fill(WALK_KEY);
						await p.getByRole('button', { name: 'Use this key' }).click();
						await p.locator('#key').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
						const copies = readdirSync(reader).filter((f) => /^sessions\.unreadable-.*\.json$/.test(f));
						claim('impeccable app-7 b: the key entered over a damaged list keeps a copy of it first, then signs in', copies.length === 1 && readFileSync(join(reader, copies[0]), 'utf8') === '{"schema": 2, "salt": "cut sho' && (await p.locator('#key').count()) === 0, where, copies.join(' '));
						for (const f of copies) unlinkSync(join(reader, f));
					}
					await p.getByRole('button', { name: 'Sign out this device' }).click();
					await p.locator('#owner-key').waitFor({ timeout: 5000 }).catch(() => {});
					await p.waitForTimeout(200);
					claim('key: forgetting it closes the controls again', (await p.locator('#owner-key').count()) === 1 && !(await cookieOn(ctx)), where);
					claim('N5: after signing out, focus is on the key field and the result is announced', (await p.evaluate(() => document.activeElement?.id)) === 'owner-key' && /signed out/i.test(await p.locator('main > [aria-live="polite"]').innerText()), where, `${await p.evaluate(() => document.activeElement?.id)} ${await p.locator('main > [aria-live="polite"]').innerText()}`);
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
			await serve(dirs.flow, { key: WALK_KEY });
			const file = () => json<Settings>(dirs.flow, 'reader/settings.json');
			for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
				const tag = `${w}-${s}`;
				console.log(`flow-settings ${tag}`);
				writeFileSync(join(dirs.flow, 'reader/settings.json'), fx('settings.json'));
				await open(w, s, '/settings', `flow-settings ${tag}`, async (p) => {
					const where = `flow-settings ${tag}`;
					// every PUT the page makes, to count saves per change (review 4, F6)
					let puts = 0;
					p.on('request', (r) => void (r.method() === 'PUT' && r.url().endsWith('/api/settings') && puts++));
					const said = (id: string) => p.locator(`#${id}`).innerText().then((t) => t.replace(/\s+/g, ' ').trim());
					const live = () => p.locator('main > [aria-live="polite"]').innerText();
					const settle = async () => {
						await p.waitForLoadState('networkidle');
						await p.waitForTimeout(150);
					};
					// a source row kept behind its kind's disclosure is opened first
					const reveal = async (sel: string) => {
						// a closed fold's rows are not made until it opens (N3): open the folds until the row is there
						for (let i = 0; i < 8 && !(await p.locator(sel).count()) && (await p.locator('.sources-open[data-state="closed"]').count()); i++) await p.locator('.sources-open[data-state="closed"]').first().click();
					};
					const segs = () => p.locator('#time').inputValue();
					const setTime = async (v: string) => {
						await p.locator('#time').click();
						await p.keyboard.press('ControlOrMeta+a');
						await p.keyboard.type(v.replace(':', ''));
						await p.keyboard.press('Tab');
					};
					const pick = async (trigger: string, option: string | RegExp) => {
						await p.locator(trigger).click();
						await p.getByRole('option', { name: option }).first().click();
					};
					const zone = async (v: string) => {
						await p.locator('#timezone').click();
						await p.keyboard.type(v.split('/')[1].replace('_', ' '));
						await p.waitForTimeout(150);
						await p.keyboard.press('Enter');
					};
					const editTopic = async (i: number) => {
						const t = p.locator(`.topic:nth-child(${i + 1}) .topic-open`);
						if ((await t.getAttribute('data-state')) !== 'open') await t.click();
					};
					const text = async (sel: string, v: string) => { await p.locator(sel).fill(v); await p.locator(sel).press('Tab'); };
					const steps: { name: string; act: (v: unknown) => Promise<void>; file: (x: Settings) => unknown; ui: () => Promise<unknown>; to: [unknown, unknown]; seen: unknown; said: string; says: RegExp }[] = [
						{ name: 'the time', act: (v) => setTime(v as string), file: (x) => x.time, ui: segs, to: ['06:30', '08:15'], seen: '06:30', said: 'time-said', says: /^Changed: ready by 06:30\.$/ },
						{ name: 'the time zone', act: (v) => zone(v as string), file: (x) => x.timezone, ui: () => p.locator('#timezone').innerText().then((t) => t.split(',')[0]), to: ['Europe/Berlin', 'America/New_York'], seen: 'Europe/Berlin', said: 'timezone-said', says: /^Changed\. Times are now in this zone\.$/ },
						{ name: 'the number of stories', act: (v) => pick('#depth', String(v)), file: (x) => x.depth, ui: () => p.locator('#depth').innerText().then((t) => Number(t.trim())), to: [4, 9], seen: 4, said: 'depth-said', says: /^Changed: at most 4 stories\.$/ },
						{ name: 'a topic, on or off', act: async (v) => { if ((await p.locator('#on-0').getAttribute('aria-checked')) !== String(v)) await p.locator('#on-0').click(); }, file: (x) => x.topics[0].on, ui: () => p.locator('#on-0').getAttribute('aria-checked').then((c) => c === 'true'), to: [false, true], seen: false, said: 'on-0-said', says: /^Changed: off\.$/ },
						{ name: 'a topic\'s name', act: async (v) => { await editTopic(1); await text('#name-1', v as string); }, file: (x) => x.topics[1].name, ui: () => p.locator('label[for="on-1"]').innerText(), to: ['Models and weights', 'Open models'], seen: 'Models and weights', said: 'name-1-said', says: /^Changed: the topic is renamed\.$/ },
						{ name: 'a topic\'s words', act: async (v) => { await editTopic(1); await text('#words-1', v as string); }, file: (x) => x.topics[1].keywords.join('|'), ui: () => p.locator('#topic-1-words').innerText(), to: ['Qwen, Llama,  gemma , qwen', 'mistral'], seen: 'qwen, llama, gemma', said: 'words-1-said', says: /^Changed: .* looks for 3\swords\.$/ },
						{ name: 'a source, on or off', act: async (v) => { await reveal('#src-openai-news'); if ((await p.locator('#src-openai-news-on').getAttribute('aria-checked')) === String(v)) await p.locator('#src-openai-news-on').click(); }, file: (x) => x.sourcesOff.includes('openai-news'), ui: async () => { await reveal('#src-openai-news'); return (await p.locator('#src-openai-news-on').getAttribute('aria-checked')) !== 'true'; }, to: [true, false], seen: true, said: 'source-openai-news-said', says: /^Changed: off\.$/ },
					];
					const norm = (v: unknown) => (typeof v === 'string' && v.includes(',') ? v.split(',').map((x) => x.trim().toLowerCase()).filter((x, i, a) => x && a.indexOf(x) === i).join('|') : v);
					for (const st of steps) {
						const where1 = `${where} ${st.name}`;
						const before = puts;
						// F14: what is said under a control takes room kept for it; nothing moves (a fold is opened first: that move is the reader's)
						if (st.name === 'a source, on or off') { await reveal('#src-openai-news'); await p.waitForTimeout(150); }
						await p.evaluate(() => { const w = window as never as { __sh: number; __so?: PerformanceObserver }; w.__sh = 0; if (!w.__so) { w.__so = new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__sh += (e as never as { value: number }).value; }); w.__so.observe({ type: 'layout-shift' }); } });
						await st.act(st.to[0]);
						await settle();
						const moved = await p.evaluate(() => (window as never as { __sh: number }).__sh);
						if (st.name === 'a topic, on or off' || st.name === 'a source, on or off') claim(`F14: changing ${st.name} moves nothing`, moved < 0.001, where1, moved.toFixed(4));
						const got = await said(st.said);
						claim(`settings: changing ${st.name} saves it once and says "Saved." under it, with Undo`, got === 'Saved. Undo' && puts - before === 1 && (await p.locator(`#${st.said}`).getByRole('button', { name: 'Undo' }).count()) === 1 && JSON.stringify(st.file(file())) === JSON.stringify(norm(st.to[0])) && !validateSettings(file()).length, where1, `${got} / ${puts - before} saves / ${JSON.stringify(st.file(file()))} / ${validateSettings(file()).join(', ')}`);
						claim(`settings: the change to ${st.name} is announced politely, in full`, st.says.test((await live()).replace(/\s+/g, ' ').trim()), where1, await live());
						claim(`settings: nothing fixed covers the page after a change (no bar over the tab bar)`, (await p.locator('.set-status').count()) === 0, where1);
						await check(p, where1, { marks: false });
						if (st.name === 'the time') await shot(p, `settings-saved-${tag}`);
						await p.reload({ waitUntil: 'networkidle' });
						const ui = await st.ui();
						claim(`settings: ${st.name} is kept after a reload`, JSON.stringify(ui) === JSON.stringify(st.seen), where1, JSON.stringify(ui));
						await st.act(st.to[1]);
						await settle();
						claim(`settings: ${st.name}, changed again`, JSON.stringify(st.file(file())) === JSON.stringify(norm(st.to[1])), where1, JSON.stringify(st.file(file())));
						await p.locator(`#${st.said}`).getByRole('button', { name: 'Undo' }).click({ timeout: 3000 }).catch(() => {});
						await settle();
						claim(`settings: Undo takes ${st.name} back`, (await said(st.said)).startsWith('Undone.') && JSON.stringify(st.file(file())) === JSON.stringify(norm(st.to[0])), where1, `${await said(st.said)} ${JSON.stringify(st.file(file()))}`);
						claim(`P3: no second Undo after Undo (${st.name})`, (await said(st.said)) === 'Undone.' && (await p.getByRole('button', { name: 'Undo' }).count()) === 0, where1, await said(st.said));
						const fid = await p.evaluate(() => { const a = document.activeElement as HTMLElement | null; return a?.closest('#time') ? 'time' : a?.id || ''; });
						const want5 = { 'the time': 'time', 'the time zone': 'timezone', 'the number of stories': 'depth', 'a topic, on or off': 'on-0', "a topic's name": 'name-1', "a topic's words": 'words-1', 'a source, on or off': 'src-openai-news-on' }[st.name];
						claim(`N5: after Undo, focus is on the control that changed (${st.name})`, fid === want5, where1, fid);
						await p.reload({ waitUntil: 'networkidle' });
						claim(`settings: ${st.name}, undone, is kept after a reload`, JSON.stringify(await st.ui()) === JSON.stringify(st.seen), where1, JSON.stringify(await st.ui()));
					}
					// A1: from 07:45, a part cleared and the field left sends nothing: 07:45 comes back, and it is said
					{
						await setTime('07:45');
						await settle();
						for (const [what, keys] of [['the minute', ['End', 'Backspace', 'Backspace']], ['the hour', ['Home', 'Delete', 'Delete']]] as const) {
							const before = puts;
							await p.locator('#time').click();
							for (const key of keys) await p.keyboard.press(key);
							const typed = await p.locator('#time').inputValue();
							await p.keyboard.press('Tab');
							await settle();
							const msg = await said('time-said');
							claim(`A1: ${what} cleared and Tab: nothing is sent, 07:45 comes back, and it is said`, puts === before && file().time === '07:45' && (await p.locator('#time').inputValue()) === '07:45' && /^Not a time: it is back to 07:45/.test(msg), where, `${typed} -> ${await p.locator('#time').inputValue()}, ${puts - before} sent, "${msg}"`);
						}
					}
					// the time typed digit by digit is one change, made when Enter is pressed (review 4, F6; A1)
					{
						const before = puts;
						await p.locator('#time').click();
						await p.keyboard.press('ControlOrMeta+a');
						await p.keyboard.type('0930');
						await p.waitForTimeout(300);
						const mid = puts - before;
						await p.keyboard.press('Enter');
						await settle();
						claim('settings: typing a time saves nothing until it is done, then saves once', mid === 0 && puts - before === 1 && file().time === '09:30', where, `${mid} while typing, ${puts - before} in all, ${file().time}`);
					}
					// app-7 4: a real paste of "10:15pm" is judged whole: nothing is sent, 09:30 comes back
					{
						await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
						await p.evaluate(() => navigator.clipboard.writeText('10:15pm'));
						const before = puts;
						await p.locator('#time').click();
						await p.keyboard.press('ControlOrMeta+a');
						await p.keyboard.press('ControlOrMeta+v');
						const pasted = await p.locator('#time').inputValue();
						await p.keyboard.press('Tab');
						await settle();
						claim('app-7 4: a pasted "10:15pm" is not cut to 10:15: nothing is sent, and 09:30 comes back', pasted === '10:15pm' && puts === before && file().time === '09:30' && (await p.locator('#time').inputValue()) === '09:30', where, `pasted "${pasted}", ${puts - before} sent, ${file().time}`);
					}
					// impeccable app-7 c: after "Not a time", the saved time typed again (Enter, or Tab) clears the message and aria-invalid
					for (const [typed, key] of [['0930', 'Enter'], ['09:30', 'Tab']] as const) {
						await p.locator('#time').click();
						await p.keyboard.press('ControlOrMeta+a');
						await p.keyboard.type('9');
						await p.keyboard.press('Tab');
						await settle();
						const wrong = (await said('time-said')).startsWith('Not a time') && (await p.locator('#time').getAttribute('aria-invalid')) === 'true';
						const before = puts;
						await p.locator('#time').click();
						await p.keyboard.press('ControlOrMeta+a');
						await p.keyboard.type(typed);
						await p.keyboard.press(key);
						await settle();
						const msg = await said('time-said');
						const inv = await p.locator('#time').getAttribute('aria-invalid');
						claim(`impeccable app-7 c: the saved time typed again (${typed}, ${key}) clears "Not a time" and aria-invalid`, wrong && !msg.startsWith('Not a time') && inv !== 'true' && puts === before, where, `was wrong: ${wrong}, "${msg}", aria-invalid ${inv}, ${puts - before} sent`);
					}
					// a change that does not fit: the last topic on switched off
					{
						const ons = file().topics.map((t, i) => (t.on ? i : -1)).filter((i) => i >= 0);
						for (const i of ons.slice(1)) {
							await p.locator(`#on-${i}`).click();
							await settle();
						}
						const last = ons[0];
						const pre = readFileSync(join(dirs.flow, 'reader/settings.json'), 'utf8');
						await p.locator(`#on-${last}`).click();
						await p.waitForTimeout(300);
						const err = await said(`on-${last}-said`);
						claim('settings: switching off the last topic is refused under it, and nothing is written', err === 'At least one topic stays on.' && readFileSync(join(dirs.flow, 'reader/settings.json'), 'utf8') === pre && (await p.locator(`#on-${last}`).getAttribute('aria-checked')) === 'true', where, err);
						claim('settings: the refusal marks the checkbox that was changed, and is announced', (await p.locator(`#on-${last}`).getAttribute('aria-invalid')) === 'true' && (await p.locator('[aria-invalid="true"]').count()) === 1 && (await live()) === err && (await p.locator(`#on-${last}`).getAttribute('aria-describedby'))!.includes(`on-${last}-said`), where);
						claim('settings: no success line or Undo outlives a refusal', (await p.getByRole('button', { name: 'Undo' }).count()) === 0, where);
						await check(p, `${where} last topic`, { marks: false });
						await k.scrollTo(p, `#on-${last}`, -160);
						await shot(p, `settings-error-${tag}`);
						writeFileSync(join(dirs.flow, 'reader/settings.json'), fx('settings.json'));
						await p.reload({ waitUntil: 'networkidle' });
					}
					// adding a source and removing it: the list follows at once (review 4, F3)
					await k.scrollTo(p, '.set-add', -40);
					await pick('#add-type', 'A GitHub repository');
					await p.locator('#add-url').fill('github.com/vercel/ai');
					await p.getByRole('button', { name: 'Add', exact: true }).click();
					await settle();
					const added = file().sourcesAdded.find((a) => a.url === 'https://github.com/vercel/ai');
					const row = p.locator(`#src-${added?.id}`);
					claim('settings: adding a source saves it, under its own name, and lists it at once', !!added && added.name === 'vercel/ai' && /^user-[a-z0-9]{10}$/.test(added.id) && (await row.count()) === 1 && (await said(`source-${added.id}-said`)) === 'Saved. Undo' && /Added vercel\/ai\. The next run reads it\./.test(await live()), where, `${JSON.stringify(added)} ${await row.count()}`);
					// a refused address after it: said at the field, focused, announced; the success line and its Undo go (F5)
					await p.locator('#add-url').fill('http://192.168.0.1/feed');
					await p.evaluate(() => { (window as never as { __sh: number }).__sh = 0; });
					await p.getByRole('button', { name: 'Add', exact: true }).click();
					await p.waitForTimeout(200);
					claim('F14: a refused address moves nothing', (await p.evaluate(() => (window as never as { __sh: number }).__sh)) < 0.001, where, String(await p.evaluate(() => (window as never as { __sh: number }).__sh)));
					const err = await said('url-said');
					claim('settings: an address on a private network is refused at the field, which takes focus', /private or local addresses/.test(err) && (await p.evaluate(() => document.activeElement?.id)) === 'add-url' && (await p.locator('#add-url').getAttribute('aria-invalid')) === 'true' && (await live()) === err, where, err);
					// impeccable app-7 d: no refusal of an address, however long, moves the Name field, at 320 and 390 wide
					if (tag === '390-light') {
						const bad: [string, string][] = [
							['A blog or feed', 'http://192.168.0.1/feed'], ['A blog or feed', 'https://example.org:8080/feed'], ['A blog or feed', 'https://a:b@example.org/feed'],
							['A blog or feed', 'https://example.org/a b'], ['A blog or feed', 'https://'], ['A blog or feed', 'ftp://example.org/feed'], ['A blog or feed', `https://example.org/${'a'.repeat(2001)}`],
							['A blog or feed', 'https://x.com/someone'], ['A GitHub repository', 'example.org/feed'], ['A YouTube channel', 'example.org/feed'], ['A GitHub repository', 'github.com/vercel/ai'],
						];
						const worst: string[] = [];
						for (const w of [320, 390]) {
							await p.setViewportSize({ width: w, height: 800 });
							for (const [kind, url] of bad) {
								await k.scrollTo(p, '.set-add', -40);
								await pick('#add-type', kind);
								await p.locator('#add-url').fill(url);
								await p.waitForTimeout(50);
								const y0 = await p.locator('#add-name').evaluate((e) => e.getBoundingClientRect().top + scrollY);
								await p.getByRole('button', { name: 'Add', exact: true }).click();
								await p.waitForTimeout(150);
								const y1 = await p.locator('#add-name').evaluate((e) => e.getBoundingClientRect().top + scrollY);
								const msg = await said('url-said');
								if (Math.abs(y1 - y0) > 0.5 || !msg) worst.push(`${w} ${url.slice(0, 30)}: ${(y1 - y0).toFixed(1)} px, "${msg}"`);
							}
						}
						await p.setViewportSize({ width: 390, height: 844 });
						await p.locator('#add-url').fill('');
						await pick('#add-type', 'A blog or feed');
						claim('impeccable app-7 d: no refusal of an address moves the Name field, at 320 and 390 wide', worst.length === 0, where, worst.join(' | '));
					}
					claim('settings: after a refusal no earlier "Added" line or its Undo is left', (await p.getByRole('button', { name: 'Undo' }).count()) === 0 && !/Added vercel/.test(await p.locator('main').innerText()), where);
					for (const [bad, why] of [['https://u:p@a.org/', /name or password/], ['javascript:alert(1)', /web links/], [`https://a.org/${'x'.repeat(2001)}`, /2,000 characters/]] as const) {
						await p.locator('#add-url').fill(bad);
						await p.getByRole('button', { name: 'Add', exact: true }).click();
						await p.waitForTimeout(150);
						claim(`settings: a refused address says its own reason (${why.source})`, why.test(await said('url-said')), where, await said('url-said'));
					}
					await shot(p, `settings-add-error-${tag}`);
					await p.locator('#add-url').fill('');
					await row.scrollIntoViewIfNeeded();
					await shot(p, `settings-added-${tag}`);
					await row.locator('.source-remove').click();
					await p.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
					await settle();
					const focus = await p.evaluate(() => { const el = document.activeElement; return !el || el === document.body ? '' : el.id || `${el.tagName} ${el.className}`; });
					claim('settings: removing a source you added takes it out of the list at once', !file().sourcesAdded.some((a) => a.url === 'https://github.com/vercel/ai') && (await row.count()) === 0 && /^Removed vercel\/ai\. Undo$/.test(await said('removed-said')), where, await said('removed-said'));
					claim('settings: after Remove, focus is on the next row, not lost', !!focus && focus !== 'BODY', where, String(focus));
					await p.locator('#removed-said').getByRole('button', { name: 'Undo' }).click();
					await settle();
					claim('settings: Undo brings a removed source back, listed', file().sourcesAdded.some((a) => a.url === 'https://github.com/vercel/ai') && (await row.count()) === 1, where);
					// changed on another device meanwhile: the newer settings win, the page says what changed, and the change can be made again
					const other = file();
					other.depth = 8;
					writeFileSync(join(dirs.flow, 'reader/settings.json'), JSON.stringify(other, null, 2));
					await setTime('05:45');
					await settle();
					const c = (await p.locator('.set-conflict').innerText().catch(() => '')).replace(/\s+/g, ' ');
					claim('settings: a change made elsewhere first is not overwritten, and the page says what changed there', /changed on another device/.test(c) && /Stories in an edition: 8 \(was 6\)/.test(c) && file().depth === 8 && file().time !== '05:45' && (await p.locator('#depth').innerText()).trim() === '8', where, c);
					await p.getByRole('button', { name: /^Make it again/ }).click();
					await settle();
					claim('settings: the change set aside is made again on top', file().depth === 8 && file().time === '05:45', where, `${file().depth} ${file().time}`);
				}, { key: true });
				// keyboard only, after a change: every stop reached, ringed, and never under anything fixed (F4)
				await open(w, s, '/settings', `flow-settings keys ${tag}`, async (p) => {
					const where = `flow-settings keys ${tag}`;
					await p.locator('#depth').click();
					await p.getByRole('option', { name: '5' }).click();
					await p.waitForLoadState('networkidle');
					for (const t of await p.locator('.sources-open').all()) await t.click();
					// start the keyboard at the top of the page: focusing the body moves where Tab starts from
					await p.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); document.body.removeAttribute('tabindex'); scrollTo(0, 0); });
					const seen: string[] = [];
					let hidden = 0;
					let stops = 0;
					let last = '';
					for (let i = 0; i < 160; i++) {
						await p.keyboard.press('Tab');
						const f = await p.evaluate(() => {
							const el = document.activeElement as HTMLElement;
							if (!el || el === document.body) return null;
							const r = el.getBoundingClientRect();
							// anything fixed or sticky other than the element's own ancestors
							const covers = [...document.querySelectorAll('body *')].filter((x) => { const p = getComputedStyle(x).position; return (p === 'fixed' || p === 'sticky') && !x.contains(el) && x.getClientRects().length; }).map((x) => x.getBoundingClientRect()).filter((b) => b.width && b.height);
							const under = covers.some((b) => r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 && r.left >= b.left - 0.5 && r.right <= b.right + 0.5);
							const seg = el.hasAttribute('data-segment');
							return { ok: r.top >= 0 && r.bottom <= innerHeight + 0.5 && !under, ring: seg ? 'segment' : getComputedStyle(el.matches('.stet-check') ? el.firstElementChild! : el).outlineStyle, name: `${el.tagName} ${el.id || el.className.toString().slice(0, 30)} ${el.textContent?.slice(0, 20)}` };
						});
						if (!f) break;
						stops++;
						last = f.name;
						if (!f.ok || f.ring === 'none') {
							hidden++;
							seen.push(`${f.name} ${f.ok ? 'no ring' : 'hidden'}`);
						}
					}
					claim('keyboard: after a change, every control on Settings is reached, in view, uncovered, with a visible focus ring', hidden === 0 && stops > 40, where, `${hidden} of ${stops}, the last ${last}: ${seen.slice(0, 3).join('; ')}`);
					for (let i = 0; i < 8 && !(await p.locator('#src-deepmind-blog').count()) && (await p.locator('.sources-open[data-state="closed"]').count()); i++) await p.locator('.sources-open[data-state="closed"]').first().click();
					await p.locator('#src-deepmind-blog-on').focus();
					await p.keyboard.press('Space');
					await p.waitForLoadState('networkidle');
					await p.waitForTimeout(150);
					claim('keyboard: a source is switched off with Space', file().sourcesOff.includes('deepmind-blog'), where);
					await shot(p, `settings-keys-${tag}`);
				}, { key: true });
			}
		}

		// A2: a control whose code is still on its way is never dead: the press is kept and replayed,
		// typing is kept, and focus never jumps from where the reader went. Chunks are held 1.5 s.
		if (want('flow-late')) {
			await serve(dirs.flow, { key: WALK_KEY });
			writeFileSync(join(dirs.flow, 'reader/settings.json'), fx('settings.json'));
			// the two chunks a control waits for, by name from the build's manifest (app-7 11: the
			// walk holds the very import, from the start, until after the keystrokes)
			const manifest = JSON.parse(readFileSync(join(k.web, '.svelte-kit/output/client/.vite/manifest.json'), 'utf8')) as Record<string, { file: string }>;
			const chunkOf = (src: string) => manifest[src].file.split('/').pop()!;
			const TARGETS = { select: chunkOf('src/lib/components/ValueSelect.svelte'), zones: chunkOf('src/lib/components/ZoneList.svelte') };
			type Late = { p: Page; held: (c: keyof typeof TARGETS) => boolean; puts: () => number; release: () => Promise<void> };
			const late = async (name: string, fn: (l: Late) => Promise<void>) => {
				const where = `flow-late 390-light ${name}`;
				console.log(where);
				// its own context, the routes set before the first page: no service worker ever
				// registers, so the held chunks can only come over the network
				const ctx = await k.context(browser, 390, 'light');
				try {
					await keyed(ctx);
					const p = await ctx.newPage();
					k.watch(p, where);
					let open_!: () => void;
					const gate = new Promise<void>((r) => (open_ = r));
					const seen = { select: false, zones: false };
					let puts = 0;
					// no service worker here, so every chunk comes over the network
					// a worker that does nothing: it caches nothing and answers nothing
					await ctx.route('**/service-worker.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
					await ctx.route('**/_app/immutable/**', async (r) => {
						const hit = (Object.keys(TARGETS) as (keyof typeof TARGETS)[]).find((c) => r.request().url().endsWith(`/${TARGETS[c]}`));
						if (hit) {
							seen[hit] = true;
							await gate;
						}
						await r.continue().catch(() => {});
					});
					p.on('request', (r) => void (r.method() === 'PUT' && r.url().endsWith('/api/settings') && puts++));
					await p.goto(BASE + '/settings', { waitUntil: 'load' });
					// the page is alive once it has asked for the zones (it does on mount, with the key)
					for (let i = 0; i < 100 && !seen.zones; i++) await p.waitForTimeout(50);
					await fn({ p, held: (c) => seen[c], puts: () => puts, release: async () => { await p.waitForTimeout(300); open_(); } });
					open_();
				} finally {
					await ctx.close();
				}
			};
			await late('depth click', async ({ p, held, release }) => {
				await k.scrollTo(p, '#depth', -60);
				await p.locator('#depth').click();
				await release();
				await p.locator('[role="listbox"]').waitFor({ timeout: 5000 }).catch(() => {});
				claim('A2: one click on the stories control while its code loads opens it when it comes', held('select') && (await p.locator('[role="listbox"]').count()) === 1, 'flow-late depth click', `held: ${held('select')}`);
			});
			await late('depth keys', async ({ p, held, release }) => {
				await k.scrollTo(p, '#depth', -60);
				await p.locator('#depth').focus();
				await p.keyboard.press('ArrowDown');
				await release();
				await p.locator('[role="listbox"]').waitFor({ timeout: 5000 }).catch(() => {});
				claim('A2: ArrowDown on the stories control while its code loads opens it when it comes', held('select') && (await p.locator('[role="listbox"]').count()) === 1, 'flow-late depth keys', `held: ${held('select')}`);
			});
			await late('depth escape', async ({ p, held, release }) => {
				await k.scrollTo(p, '#depth', -60);
				await p.locator('#depth').focus();
				await p.keyboard.press('ArrowDown');
				await p.keyboard.press('Escape');
				await release();
				await p.waitForTimeout(1200);
				claim('app-7 11: ArrowDown then Escape while the code loads: the list does not open when it comes', held('select') && (await p.locator('[role="listbox"]').count()) === 0 && (await p.evaluate(() => document.activeElement?.id)) === 'depth', 'flow-late depth escape', `held: ${held('select')}, focus on ${await p.evaluate(() => document.activeElement?.id)}`);
			});
			// R1 (impeccable app-7): the list that opens late takes focus on its value; keys work, and a pick puts focus back on the field
			const depthNow = (p: Page) => p.locator('#depth').innerText().then((t) => t.trim());
			await late('depth click then keys', async ({ p, held, puts, release }) => {
				await k.scrollTo(p, '#depth', -60);
				const was = await depthNow(p);
				await p.locator('#depth').click();
				await release();
				await p.locator('[role="listbox"]').waitFor({ timeout: 5000 }).catch(() => {});
				await p.waitForTimeout(200);
				const inList = await p.evaluate(() => { const a = document.activeElement; const list = document.querySelector('[role="listbox"]'); const hi = document.querySelector('[role="option"][data-highlighted]')?.textContent?.trim(); const inside = !!a && !!list && (list.contains(a) || !!a.closest('[data-slot="select-content"]')); const onTrigger = a?.id === 'depth' && a.getAttribute('aria-expanded') === 'true'; return (inside || onTrigger) && hi === (document.querySelector('#depth')?.textContent?.trim()) ? 'yes' : `${a?.tagName}.${a?.id} highlighted ${hi}`; });
				await p.keyboard.press('ArrowDown');
				await p.keyboard.press('Enter');
				await p.waitForLoadState('networkidle');
				await p.waitForTimeout(200);
				const at = await p.evaluate(() => document.activeElement?.id);
				claim('R1: a list that opens late takes focus on its value; ArrowDown and Enter pick, once, and focus is back on the field', held('select') && inList === 'yes' && puts() === 1 && at === 'depth' && (await depthNow(p)) !== was, 'flow-late depth click then keys', `held: ${held('select')}, in list: ${inList}, ${puts()} PUTs, focus on ${at}, ${was} -> ${await depthNow(p)}`);
			});
			await late('depth keyboard only', async ({ p, held, puts, release }) => {
				await k.scrollTo(p, '#depth', -60);
				const was = await depthNow(p);
				await p.locator('#depth').focus();
				await p.keyboard.press('ArrowDown');
				await release();
				await p.locator('[role="listbox"]').waitFor({ timeout: 5000 }).catch(() => {});
				await p.waitForTimeout(200);
				await p.keyboard.press('ArrowDown');
				await p.keyboard.press('Enter');
				await p.waitForLoadState('networkidle');
				await p.waitForTimeout(200);
				const at = await p.evaluate(() => document.activeElement?.id);
				claim('R1: by keys alone (focus, ArrowDown, wait, ArrowDown, Enter) a late list picks once, and focus is back on the field', held('select') && puts() === 1 && at === 'depth' && (await depthNow(p)) !== was, 'flow-late depth keyboard only', `held: ${held('select')}, ${puts()} PUTs, focus on ${at}, ${was} -> ${await depthNow(p)}`);
			});
			await late('zone typing', async ({ p, held, release }) => {
				await k.scrollTo(p, '#timezone', -60);
				await p.locator('#timezone').click();
				await p.keyboard.type('berl');
				const early = await p.evaluate(() => ({ id: document.activeElement?.id, value: (document.activeElement as HTMLInputElement | null)?.value }));
				await release();
				await p.locator('[role="option"]').first().waitFor({ timeout: 5000 }).catch(() => {});
				await p.waitForTimeout(200);
				const opts = await p.locator('[role="option"]:visible').allInnerTexts();
				const after = await p.evaluate(() => ({ id: document.activeElement?.id, value: (document.activeElement as HTMLInputElement | null)?.value }));
				claim('A2: the zone panel shows its search field at once and keeps what is typed', held('zones') && early.id === 'zone-find' && early.value === 'berl', 'flow-late zone', `${JSON.stringify(early)}, held: ${held('zones')}`);
				claim('A2: when the list comes it is filtered by what was typed, and the typing is still there', opts.length >= 1 && opts.every((x) => /berl/i.test(x)) && after.id === 'zone-find' && after.value === 'berl', 'flow-late zone', `${JSON.stringify(after)} ${opts.slice(0, 3).join(' | ')}`);
			});
			await late('focus elsewhere', async ({ p, held, puts, release }) => {
				await k.scrollTo(p, '#depth', -60);
				await p.locator('#depth').focus();
				const t = p.locator('.topic:nth-child(1) .topic-open');
				if ((await t.getAttribute('data-state')) !== 'open') await t.click();
				await p.locator('#name-0').click();
				await p.keyboard.press('End');
				await p.keyboard.type(' and more', { delay: 120 });
				await release();
				await p.waitForTimeout(1500);
				const at = await p.evaluate(() => document.activeElement?.id);
				claim('A2: focus on the stories control, then typing in a topic name: no partial name is sent, and focus stays in the name', held('select') && puts() === 0 && at === 'name-0' && (await p.locator('[role="listbox"]').count()) === 0, 'flow-late focus', `${puts()} PUTs, focus on ${at}, held: ${held('select')}`);
			});
		}

		if (want('flow-send')) {
			await serve(dirs.flow, { key: WALK_KEY });
			for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
				const tag = `${w}-${s}`;
				console.log(`flow-send ${tag}`);
				const url = `https://www.interconnects.ai/p/walk-paste-${tag}`;
				await open(w, s, '/rest', `flow-send ${tag}`, async (p) => {
					const where = `flow-send ${tag}`;
					// on a phone the box is folded to "Send a link" (review 4, g)
					const fold = p.locator('.send-open');
					if (w < 1000) {
						claim('paste box: folded to "Send a link" on a phone', (await fold.isVisible()) && !(await p.locator('#send-url').isVisible()), where);
						await fold.click();
					}
					const said0 = await p.locator('#send-said').boundingBox();
					await p.locator('#send-url').fill('ftp://files.example.org/a');
					await p.getByRole('button', { name: 'Send', exact: true }).click();
					await p.waitForTimeout(200);
					claim('paste box: an address that is not a web link is refused beside the field, saying so', /^Stet takes only web links/.test(await p.locator('#send-said').innerText()) && (await p.evaluate(() => document.activeElement?.id)) === 'send-url', where, await p.locator('#send-said').innerText());
					const below = await p.locator('#send-said').boundingBox();
					claim('paste box: the message takes room kept for it; nothing moves (review 4, F14)', !!said0 && !!below && Math.abs(said0.height - below.height) < 0.5, where, `${said0?.height} ${below?.height}`);
					await p.locator('#send-url').fill(url);
					await p.getByRole('button', { name: 'Send', exact: true }).click();
					await p.waitForFunction(() => /^Sent\./.test(document.querySelector('#send-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					const line = links(dirs.flow).map((l) => JSON.parse(l)).find((l) => l.url === url);
					claim('paste box: a link is sent, and appended to the inbox as one valid line', /^Sent\. It waits for the next edition\.$/.test(await p.locator('#send-said').innerText()) && !!line && !validateInboxLink(line).length, where, JSON.stringify(line));
					await check(p, where, { marks: false });
					await shot(p, `send-sent-${tag}`);
					await p.locator('#send-url').fill(url);
					await p.getByRole('button', { name: 'Send', exact: true }).click();
					await p.waitForFunction(() => /^Sent before/.test(document.querySelector('#send-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					claim('paste box: a link sent twice is kept once', links(dirs.flow).filter((l) => l.includes(url)).length === 1, where);
					await p.locator('.runhead-settings').click();
					await p.locator('#links').waitFor();
					const row = await p.locator('.sent-row').first().innerText();
					claim('settings: the link just sent heads the list, waiting', row.includes(url.replace('https://www.', '')) && /Waiting for the next edition\./.test(row), where, row);
				}, { key: true });
				// /share from the share sheet or a shortcut, with the key: opening it sends nothing (Codex finding 7, review 4 F2); Send does
				const shared = `https://www.interconnects.ai/p/walk-share-${tag}`;
				await open(w, s, `/share?url=${encodeURIComponent(shared)}`, `flow-share ${tag}`, async (p) => {
					const where = `flow-share ${tag}`;
					claim('share: opened with the key, nothing is sent until Send', !links(dirs.flow).some((l) => l.includes(shared)), where);
					await p.getByRole('button', { name: 'Send for the next edition' }).click();
					await p.waitForFunction(() => /^Sent\./.test(document.querySelector('.share-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					claim('share: Send sends it, says so, and puts focus on what it says', links(dirs.flow).some((l) => l.includes(shared)) && (await p.evaluate(() => !!document.activeElement?.classList.contains('share-said'))), where);
					await screen(p, where, `share-sent-${tag}`);
				}, { key: true });
				// N15: without JavaScript, Send is a plain form post, and the page says what happened
				if (w === 390) {
					const nojs = `https://www.interconnects.ai/p/walk-nojs-${tag}`;
					const ctx = await k.context(browser, w, s, { js: false });
					try {
						await keyed(ctx);
						const p = await ctx.newPage();
						await p.goto(`${BASE}/share?url=${encodeURIComponent(nojs)}`, { waitUntil: 'load' });
						await p.getByRole('button', { name: 'Send for the next edition' }).click();
						await p.waitForURL(/sent=/, { timeout: 5000 }).catch(() => {});
						claim('N15: without JavaScript, Send posts the form, the link is sent, and the page says so', links(dirs.flow).some((l) => l.includes(nojs)) && /sent=sent/.test(p.url()) && /^Sent\./.test(await p.locator('.share-said').innerText()), `flow-share-nojs ${tag}`, `${p.url()} ${await p.locator('.share-said').innerText().catch(() => '')}`);
					} finally {
						await ctx.close();
					}
				}
				// P2 10: without JavaScript, a wrong key on /share comes back to the page, with the reason and the key field
				if (w === 390) {
					const ctx = await k.context(browser, w, s, { js: false });
					try {
						const p = await ctx.newPage();
						await p.goto(`${BASE}/share?url=${encodeURIComponent('https://example.org/walk-wrong-key')}`, { waitUntil: 'load' });
						// Send first, with no key: the page comes back asking for it
						await p.getByRole('button', { name: 'Send for the next edition' }).click();
						await p.waitForURL(/sent=/, { timeout: 5000 }).catch(() => {});
						const field = p.locator('#share-key');
						if (await field.count()) {
							await field.fill('not-the-walk-key');
							await field.press('Enter');
							await p.waitForURL(/key=/, { timeout: 5000 }).catch(() => {});
						}
						const said = await p.locator('#share-key-said').innerText().catch(() => '');
						claim('P2 10: without JavaScript, a wrong key on /share returns to it with the reason and the key field', /\/share\?/.test(p.url()) && /key=wrong/.test(p.url()) && (await p.locator('#share-key').count()) === 1 && /not right/i.test(said), `flow-share-nojs ${tag}`, `${p.url()} "${said}"`);
					} finally {
						await ctx.close();
					}
				}
				// /share sent here by another site: shown, and sent only when the reader says so
				const cross = `https://www.interconnects.ai/p/walk-cross-${tag}`;
				const other = BASE.replace('127.0.0.1', 'localhost');
				await open(w, s, '/saved', `flow-share-cross ${tag}`, async (p) => {
					const where = `flow-share-cross ${tag}`;
					await p.goto(`${other}/saved`, { waitUntil: 'networkidle' });
					await p.evaluate((u) => (location.href = u), `${BASE}/share?url=${encodeURIComponent(cross)}`);
					await p.locator('.share-url').waitFor({ state: 'attached' });
					await p.waitForTimeout(300);
					claim('share: sent here by another site, nothing is sent until the reader says so', !links(dirs.flow).some((l) => l.includes(cross)) && (await p.locator('.share-do button').count()) === 1, where);
					await p.getByRole('button', { name: 'Send for the next edition' }).click();
					await p.waitForFunction(() => /^Sent\./.test(document.querySelector('.share-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					claim('share: confirmed, it is sent', links(dirs.flow).some((l) => l.includes(cross)), where);
				}, { key: true });
				// /share on a device without the key: the key, then the link
				const nokey = `https://www.interconnects.ai/p/walk-nokey-${tag}`;
				await open(w, s, `/share?url=${encodeURIComponent(nokey)}`, `flow-share-nokey ${tag}`, async (p) => {
					const where = `flow-share-nokey ${tag}`;
					await p.getByRole('button', { name: 'Send for the next edition' }).click();
					await p.locator('#share-key').waitFor({ timeout: 5000 }).catch(() => {});
					claim('share: without the key, it keeps the link on the device, asks for the key, and sends nothing', (await p.locator('#share-key').count()) === 1 && !links(dirs.flow).some((l) => l.includes(nokey)) && /kept here/.test(await p.locator('.share-said').innerText()), where);
					const keyStyle = await p.evaluate(() => { const c = getComputedStyle(document.querySelector('#share-key-said')!); const r = getComputedStyle(document.querySelector('.key .send-row')!); return `${c.marginTop} ${c.fontSize} ${r.display}`; });
					claim('share: the key form is drawn by its own styles (review 4, F9)', keyStyle === '4px 14px flex', where, keyStyle);
					await screen(p, where, `share-nokey-${tag}`);
					await p.locator('#share-key').fill(WALK_KEY);
					await p.getByRole('button', { name: 'Use this key' }).click();
					await p.waitForFunction(() => /^Sent\./.test(document.querySelector('.share-said')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
					claim('share: with the key entered, the link goes', links(dirs.flow).some((l) => l.includes(nokey)), where);
				});
			}
		}

		if (want('flow-saved')) {
			await serve(dirs.flow, { key: WALK_KEY });
			for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
				const tag = `${w}-${s}`;
				console.log(`flow-saved ${tag}`);
				// saved from The rest, read on Saved (on this device, no key)
				await open(w, s, '/rest', `flow-saved ${tag}`, async (p) => {
					const where = `flow-saved ${tag}`;
					const row = p.locator('#videos .ri').first();
					const title = await row.locator('.ri-title').innerText();
					await row.locator('.save').click();
					await p.waitForTimeout(300);
					claim('the rest: Save marks the row saved', (await row.locator('.save').getAttribute('aria-pressed')) === 'true', where);
					await p.locator('.tabs a[href="/saved"]:visible').click();
					await p.locator('.saved-list').waitFor({ timeout: 5000 }).catch(() => {});
					const got = await p.locator('.saved-item .rest-row').first().innerText().catch(() => '');
					claim('Saved: a row of the rest is there, whole, saying where it came from', got.includes(title ?? '@') && /From the rest of No\. 1, 6 December/.test(got.replace(/ /g, ' ')) && /Not transcribed/.test(got), where, got.slice(0, 160));
					claim('Saved: it says, once, that saves are kept on this device', (await p.locator('.saved-kept').count()) === 1 && /^Saves are kept on this device only\./.test(await p.locator('.saved-kept').innerText()), where);
					await screen(p, where, `saved-rest-${tag}`);
				});
			}
		}

		if (want('flow-nav')) {
			await serve(dirs.flow, { key: WALK_KEY });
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
					// N8: Today's layout is the same before and after the other pages' stylesheets came in
					const layout = () => p.evaluate(() => [...document.querySelectorAll('main *')].map((e) => { const r = e.getBoundingClientRect(); return `${e.tagName}${Math.round(r.top + scrollY)}:${Math.round(r.left)}:${Math.round(r.width)}x${Math.round(r.height)}`; }).join('|'));
					const before = await layout();
					const route = ['The rest', 'Saved', 'Settings', 'Today', 'Settings', 'The rest', 'Today', 'Saved', 'The rest', 'Settings', 'Saved', 'Today'];
					for (const to of route) {
						const got = await go(to);
						claim(`nav online: to ${to}`, got === to, where, got);
					}
					await p.evaluate(() => scrollTo(0, 0));
					await p.waitForTimeout(300);
					const after = await layout();
					claim('N8: Today\'s layout is identical after visiting Settings and The rest', before === after, where, before === after ? '' : `${before.length} vs ${after.length}: ${[...before.split('|')].find((x, i) => x !== after.split('|')[i])}`);
					// everything kept, then no connection
					const kept = () => p.evaluate(async () => {
						// pages are kept per build (stet-pages-<version>)
						const names = (await caches.keys()).filter((n) => n.startsWith('stet-pages-'));
						return Promise.all(['/', '/__data.json', '/rest', '/rest/__data.json', '/settings/__data.json'].map(async (k) => (await Promise.all(names.map(async (n) => !!(await (await caches.open(n)).match(k))))).some(Boolean)));
					});
					for (let i = 0; i < 60 && !(await kept()).every(Boolean); i++) await p.waitForTimeout(100);
					claim('offline: Today, The rest and Settings are kept on the device', (await kept()).every(Boolean), where, JSON.stringify(await kept()));
					await ctx.setOffline(true);
					for (const to of route) {
						const got = await go(to);
						const r = await p.evaluate(() => ({ notice: (document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent != null, rows: document.querySelectorAll('.ri').length, off: !!document.querySelector('.set-values') && !document.querySelector('#depth') }));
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
						// B: a device that holds the key is told so offline too, and can still send to the outbox
						const main = await p.locator('main').innerText();
						claim(`B: offline with the key, ${name} never says "Sending needs the owner key"`, !/Sending needs the owner key/.test(main), where);
						if (path === '/rest') {
							const kept = `https://example.org/walk-rest-offline-${tag}`;
							// folded on a phone; open beside the contents on a wide screen
							const fold = p.locator('.send-open');
							const folded = (await fold.count()) === 1 && (await fold.isVisible());
							claim('B: offline with the key, The rest shows the send box', folded || (await p.locator('#send-url').isVisible().catch(() => false)), where);
							if (folded || (await p.locator('#send-url').isVisible().catch(() => false))) {
								if (folded) await fold.click();
								await p.locator('#send-url').fill(kept);
								await p.locator('#send-url').press('Enter');
								await p.waitForTimeout(300);
								const box = await p.evaluate(() => localStorage.getItem('stet:outbox') ?? '');
								claim('B: offline, a link sent from The rest is kept in the outbox and said so', box.includes(kept) && /kept on this device/.test(await p.locator('#send-said').innerText()), where, await p.locator('#send-said').innerText());
							}
						}
					}
					// sharing with no connection: the link is shown, kept on the device, and listed in Settings (review 4, F11)
					if (w === 390) {
						const off = `https://www.interconnects.ai/p/walk-offline-${tag}`;
						await p.goto(`${BASE}/share?url=${encodeURIComponent(off)}`, { waitUntil: 'load' });
						await p.locator('.share-url').waitFor({ state: 'attached', timeout: 6000 }).catch(() => {});
						claim('offline: /share shows the link that came, from its own address', (await p.locator('.share-url').innerText().catch(() => '')) === off, where);
						await p.getByRole('button', { name: 'Send for the next edition' }).click();
						await p.waitForTimeout(300);
						claim('offline: Send keeps the link on the device and says so', /kept on this device/.test(await p.locator('.share-said').innerText()) && !links(dirs.flow).some((l) => l.includes(off)), where, await p.locator('.share-said').innerText());
						await shot(p, `offline-share-${tag}`);
						await ctx.setOffline(false);
						await p.goto(`${BASE}/settings`, { waitUntil: 'networkidle' });
						await p.waitForTimeout(800);
						claim('online again: what was kept is sent', links(dirs.flow).some((l) => l.includes(off)), where);
						await ctx.setOffline(true);
						await p.goto(`${BASE}/nowhere-kept`, { waitUntil: 'load' }).catch(() => {});
						claim('offline: the not-kept page offers The rest too', (await p.locator('.when-rest a[href="/rest"]').isVisible().catch(() => false)), where);
					}
					await ctx.setOffline(false);
					const back = await go('The rest');
					await p.waitForTimeout(300);
					claim('online again: The rest no longer says it is offline', back === 'The rest' && !(await p.evaluate(() => (document.querySelector('.notice--offline') as HTMLElement | null)?.offsetParent != null)), where);
				}, { key: true });
			}
		}
	}

	// ------------------------------------------------------------------ speed at 4x CPU (N2, N3)

	if (want('perf')) {
		await serve(dirs.flow, { key: WALK_KEY });
		for (const [w, s] of [[390, 'light'], [1280, 'dark']] as const) {
			const where = `perf ${w}-${s}`;
			console.log(where);
			await open(w, s, '/', where, async (p, ctx) => {
				const cdp = await ctx.newCDPSession(p);
				await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
				await p.addInitScript(() => {
					(window as never as { __lt: number[] }).__lt = [];
					new PerformanceObserver((l) => { for (const e of l.getEntries()) (window as never as { __lt: number[] }).__lt.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true });
				});
				for (let run = 0; run < 2; run++) {
					await p.goto(BASE + '/settings', { waitUntil: 'networkidle' });
					await p.waitForTimeout(1500);
					const lt = await p.evaluate(() => (window as never as { __lt: number[] }).__lt);
					claim('N3: Settings loads at 4x CPU with no task over 250 ms', Math.max(0, ...lt) <= 250, where, `run ${run}: ${lt.join(' ')} ms`);
					console.log(`  ${where} run ${run}: long tasks ${lt.join(' ') || 'none'} ms`);
				}
				await k.scrollTo(p, '#timezone', -60);
				// open: from the press to the list painted, measured in the page
				const openMs = await p.evaluate(() => new Promise<number>((done) => {
					const t0 = performance.now();
					(document.querySelector('#timezone') as HTMLElement).click();
					const wait = () => (document.querySelector('[role="option"]') ? requestAnimationFrame(() => setTimeout(() => done(performance.now() - t0))) : requestAnimationFrame(wait));
					wait();
				}));
				const first = await p.evaluate(() => ({ n: document.querySelectorAll('[role="option"]').length, top: (document.querySelector('[role="option"]') as HTMLElement | null)?.innerText ?? '', chosen: !!document.querySelector('[role="option"] span[aria-hidden]') }));
				claim('N2: the zone list opens at 4x CPU in under 200 ms', openMs < 200, where, `${Math.round(openMs)} ms`);
				console.log(`  ${where}: zone list open ${Math.round(openMs)} ms`);
				claim('N2: it opens at the current zone, with the common ones, not all 419', first.n > 1 && first.n <= 51 && first.chosen && /Tashkent/.test(first.top), where, JSON.stringify(first));
				await p.waitForTimeout(300);
				const keyMs = await p.evaluate(() => new Promise<number>((done) => {
					const input = document.querySelector('[data-slot="command-input"], [role="combobox"] input, input[aria-label="Find a time zone"]') as HTMLInputElement;
					const before = document.querySelectorAll('[role="option"]').length;
					const t0 = performance.now();
					input.value = 'a';
					input.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'a', inputType: 'insertText' }));
					const wait = () => (document.querySelectorAll('[role="option"]').length !== before ? requestAnimationFrame(() => setTimeout(() => done(performance.now() - t0))) : performance.now() - t0 > 2000 ? done(9999) : requestAnimationFrame(wait));
					wait();
				}));
				const n = await p.locator('[role="option"]').count();
				console.log(`  ${where}: first keystroke ${Math.round(keyMs)} ms, ${n} rows`);
				claim('N2: the first keystroke shows at most 50 matches, at 4x CPU in under 200 ms', keyMs < 200 && n <= 50 && n > 0, where, `${Math.round(keyMs)} ms, ${n} rows`);
				await p.keyboard.press('Escape');
				await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
			}, { key: true });
		}
	}

	if (want('flow')) {
		const wrote = (readdirSync(join(dirs.flow, 'reader')) as string[]).sort();
		claim('writes: the app wrote only inside reader/, mode 700, and left no temp files', outside(dirs.flow) === flowBefore && (statSync(join(dirs.flow, 'reader')).mode & 0o777) === 0o700 && wrote.every((f) => ['links.jsonl', 'settings.json', 'sessions.json', 'install.json', 'writer.lock.db'].includes(f)), 'flow data', wrote.join(' '));
	}

	// ------------------------------------------------------------------ the pipeline's edition: The rest, read only

	if (want('real')) {
		const real = k.realEdition();
		if (real?.rest) {
			await serve(k.realDir);
			for (const [w, s] of [[390, 'light'], [1280, 'dark'], [320, 'light']] as const) {
				const tag = `${w}-${s}`;
				await open(w, s, '/rest', `real rest ${tag}`, async (p) => {
					await screen(p, `real rest ${tag}`, `real-rest-${tag}`);
					claim('real: The rest lists the pipeline\'s rows', (await p.locator('.ri').count()) === real.rest.reduce((n: number, x: Ed) => n + x.items.length, 0), `real rest ${tag}`);
				});
			}
		} else console.log('real: the pipeline\'s edition has no rest yet, skipped');
	}
	void cpSync;
}
