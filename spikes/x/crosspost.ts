// Do high-signal AI accounts on X also publish somewhere we can read freely?
// Checks Bluesky (public AppView, no auth) and a candidate RSS/Atom feed per account.
// Also checks the Latent Space AI News feed (aggregator that cites X posts).
// Run: node spikes/x/crosspost.ts      (about 50 requests). Writes spikes/x/crosspost.json.
// Threads, Mastodon and LinkedIn are not checked live (Threads/LinkedIn need login to read; see REPORT.md).

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const UA = 'Mozilla/5.0 (compatible; stet-spike/0.1)';
const BSKY = 'https://public.api.bsky.app/xrpc';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DAY = 86400000;
const now = Date.now();

// x handle, Bluesky search query, expected Bluesky handle (null = take a search hit only if the display name matches),
// candidate first-party feed (blog/newsletter/changelog) picked by hand; null = none known.
const ACCOUNTS: [string, string, string | null, string | null][] = [
  ['AnthropicAI', 'Anthropic', null, 'https://www.anthropic.com/news/rss.xml'],
  ['claudeai', 'Claude', null, 'https://claude.com/blog/rss.xml'],
  ['OpenAI', 'OpenAI', null, 'https://openai.com/news/rss.xml'],
  ['OpenAIDevs', 'OpenAI Developers', null, 'https://developers.openai.com/changelog/rss.xml'],
  ['cursor_ai', 'Cursor', null, 'https://cursor.com/changelog/rss.xml'],
  ['GoogleDeepMind', 'Google DeepMind', null, 'https://deepmind.google/blog/rss.xml'],
  ['karpathy', 'Andrej Karpathy', null, 'https://karpathy.bearblog.dev/feed/'],
  ['simonw', 'Simon Willison', 'simonwillison.net', 'https://simonwillison.net/atom/everything/'],
  ['swyx', 'swyx', null, 'https://www.latent.space/feed'],
  ['bcherny', 'Boris Cherny', null, null],
  ['OfficialLoganK', 'Logan Kilpatrick', null, null],
  ['_philschmid', 'Philipp Schmid', null, 'https://www.philschmid.de/rss'],
  ['rasbt', 'Sebastian Raschka', 'sebastianraschka.com', 'https://magazine.sebastianraschka.com/feed'],
  ['theo', 'Theo t3.gg', null, 'https://t3.gg/rss.xml'],
  ['steipete', 'Peter Steinberger', null, 'https://steipete.me/rss.xml'],
];

async function getJson(url: string) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15000) });
    return { status: r.status, body: r.ok ? await r.json() : null };
  } catch (e: any) { return { status: 0, body: null }; }
}

async function bluesky(query: string, expected: string | null) {
  const s = await getJson(`${BSKY}/app.bsky.actor.searchActors?q=${encodeURIComponent(query)}&limit=5`);
  const actors: any[] = s.body?.actors ?? [];
  const token = query.split(' ')[0].toLowerCase();
  const hit = expected ? actors.find((a) => a.handle === expected)
    : actors.find((a) => (a.displayName ?? '').toLowerCase().includes(token) && (a.verification?.verifiedStatus === 'valid' || !a.handle.endsWith('.bsky.social')));
  if (!hit) return { found: false, candidates: actors.map((a) => `${a.handle} (${a.displayName ?? ''})`) };
  await sleep(300);
  const p = await getJson(`${BSKY}/app.bsky.actor.getProfile?actor=${hit.did}`);
  await sleep(300);
  const f = await getJson(`${BSKY}/app.bsky.feed.getAuthorFeed?actor=${hit.did}&limit=30&filter=posts_no_replies`);
  const own = (f.body?.feed ?? []).filter((x: any) => !x.reason);
  const dates = own.map((x: any) => x.post?.indexedAt).filter(Boolean).sort();
  const last = dates.at(-1) ?? null;
  const last30 = own.filter((x: any) => now - Date.parse(x.post.indexedAt) < 30 * DAY).length;
  // Bridges/mirrors re-post X content (brid.gy bridges Mastodon<->Bluesky; *.xmirror.bot etc. copy X). Not first-party.
  const mirror = /xmirror|brid\.gy|mirr|zpravobot|\.bot$/i.test(hit.handle);
  return { found: true, mirror, handle: hit.handle, displayName: hit.displayName, verified: hit.verification?.verifiedStatus ?? null,
    followers: p.body?.followersCount ?? null, posts: p.body?.postsCount ?? null, lastPost: last, postsLast30dInFirst30: last30,
    activeLast30d: !!last && now - Date.parse(last) < 30 * DAY };
}

async function feed(url: string | null) {
  if (!url) return { url: null, ok: false };
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    const body = await r.text();
    const isFeed = /<rss|<feed/i.test(body.slice(0, 2000));
    const dates = [...body.matchAll(/<(?:pubDate|updated|published)>([^<]+)</g)].map((m) => Date.parse(m[1])).filter((n) => !isNaN(n)).sort();
    const last = dates.length ? new Date(dates.at(-1)!).toISOString() : null;
    return { url, status: r.status, ok: r.ok && isFeed, items: (body.match(/<item[\s>]|<entry[\s>]/g) ?? []).length, last,
      activeLast30d: !!last && now - Date.parse(last) < 30 * DAY };
  } catch (e: any) { return { url, status: 0, ok: false, error: String(e?.cause?.code ?? e?.name) }; }
}

const rows: any[] = [];
for (const [x, q, exp, feedUrl] of ACCOUNTS) {
  const b = await bluesky(q, exp);
  const f = await feed(feedUrl);
  rows.push({ x, bluesky: b, feed: f });
  console.log(x, '| bsky:', b.found ? `${b.handle}${b.mirror ? ' [mirror]' : ''} active30d=${b.activeLast30d}` : 'none', '| feed:', f.ok ? `ok last=${f.last}` : `no (${(f as any).status ?? '-'})`);
  await sleep(400);
}
const n = rows.length;
const summary = {
  accounts: n,
  blueskyFirstPartyFound: rows.filter((r) => r.bluesky.found && !r.bluesky.mirror).length,
  blueskyFirstPartyActive30d: rows.filter((r) => r.bluesky.activeLast30d && !r.bluesky.mirror).length,
  blueskyMirrorOfXActive30d: rows.filter((r) => r.bluesky.activeLast30d && r.bluesky.mirror).length,
  feedOk: rows.filter((r) => r.feed.ok).length,
  feedActive30d: rows.filter((r) => r.feed.activeLast30d).length,
  eitherFirstPartyActive30d: rows.filter((r) => (r.bluesky.activeLast30d && !r.bluesky.mirror) || r.feed.activeLast30d).length,
};
// Aggregator that distils X daily: Latent Space "AI News" (formerly news.smol.ai).
async function aggregator(url: string) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
    const body = await r.text();
    const items = body.split(/<item>/).slice(1);
    const dates = [...body.matchAll(/<pubDate>([^<]+)</g)].map((m) => Date.parse(m[1])).filter((n) => !isNaN(n)).sort();
    const xLinks = (t: string) => new Set([...t.matchAll(/https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status\/(\d+)/g)].map((m) => m[0]));
    const all = xLinks(body);
    const authors = new Set([...all].map((u) => u.split('/')[3].toLowerCase()));
    return { url, status: r.status, items: items.length, newest: dates.length ? new Date(dates.at(-1)!).toISOString() : null,
      oldest: dates.length ? new Date(dates[0]).toISOString() : null,
      uniqueXPostLinks: all.size, xLinksPerItem: items.map((t) => xLinks(t).size),
      ourAccountsCited: ACCOUNTS.filter(([x]) => authors.has(x.toLowerCase())).map(([x]) => x) };
  } catch (e: any) { return { url, status: 0, error: String(e?.cause?.code ?? e?.name) }; }
}
const aggregators = [await aggregator('https://latent.space/feeds/news.xml'), await aggregator('https://news.smol.ai/rss.xml')];
for (const a of aggregators) console.log(a.url, a.status, 'items', (a as any).items, 'newest', (a as any).newest, 'xlinks', (a as any).uniqueXPostLinks, 'ours', (a as any).ourAccountsCited?.length);
writeFileSync(join(HERE, 'crosspost.json'), JSON.stringify({ at: new Date().toISOString(), summary, rows, aggregators }, null, 1));
console.log(summary);
