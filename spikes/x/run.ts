// Live feasibility tests for reading X posts without an X account or API key.
// Run: node spikes/x/run.ts            (Node 24, no dependencies)
// Writes spikes/x/results.json and trimmed raw responses under spikes/x/raw/.
// Every request is unauthenticated. About 190 requests in total, paced; takes ~5 minutes.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RAW = join(HERE, 'raw');
const samples = JSON.parse(readFileSync(join(HERE, 'samples.json'), 'utf8'));

const UA_API = 'Mozilla/5.0 (compatible; stet-spike/0.1)';
const UA_BROWSER =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const BOT_UAS: Record<string, string> = {
  browser: UA_BROWSER,
  twitterbot: 'Twitterbot/1.0',
  facebook: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  slack: 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
  telegram: 'TelegramBot (like TwitterBot)',
  discord: 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let requestCount = 0;

type Resp = { url: string; status: number; ms: number; bytes: number; type: string; body: string; error?: string };

async function get(url: string, ua = UA_API, timeoutMs = 20000): Promise<Resp> {
  requestCount++;
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers: { 'user-agent': ua, accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    const body = await r.text();
    return { url, status: r.status, ms: Date.now() - t0, bytes: body.length, type: r.headers.get('content-type') ?? '', body };
  } catch (e: any) {
    return { url, status: 0, ms: Date.now() - t0, bytes: 0, type: '', body: '', error: String(e?.cause?.code ?? e?.name ?? e) };
  }
}

function save(section: string, name: string, r: Resp, max = 30000) {
  const dir = join(RAW, section);
  mkdirSync(dir, { recursive: true });
  const ext = r.type.includes('json') ? 'json' : r.type.includes('xml') ? 'xml' : r.type.includes('html') ? 'html' : 'txt';
  const head = `<!-- GET ${r.url}\n status=${r.status} ms=${r.ms} bytes=${r.bytes} type=${r.type} at=${new Date().toISOString()}${r.error ? ' error=' + r.error : ''} -->\n`;
  const body = r.body.length > max ? r.body.slice(0, max) + `\n…[trimmed ${r.body.length - max} chars]` : r.body;
  writeFileSync(join(dir, `${name}.${ext}`), (ext === 'json' ? '' : head) + body);
  if (ext === 'json') writeFileSync(join(dir, `${name}.meta.txt`), head);
}

const json = (s: string) => { try { return JSON.parse(s); } catch { return null; } };
const idOf = (u: string) => u.split('/').pop()!;
const userOf = (u: string) => u.split('/')[3];
const stripTags = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim();

// react-tweet token formula (vercel/react-tweet, packages/react-tweet/src/api/fetch-tweet.ts)
const synToken = (id: string) => ((Number(id) / 1e15) * Math.PI).toString(6 ** 2).replace(/(0+|\.)/g, '');

const results: any = { startedAt: new Date().toISOString(), host: 'Hetzner datacenter IP (not residential)', sections: {} };

// ---------- 1. syndication tweet-result (single post) ----------
async function syndicationPosts() {
  const out: any[] = [];
  for (const p of samples.posts) {
    const id = idOf(p.url);
    const r = await get(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${synToken(id)}`);
    save('syndication-post', id, r);
    const j = json(r.body);
    out.push({
      url: p.url, label: p.label, status: r.status, ms: r.ms,
      ok: r.status === 200 && j?.__typename === 'Tweet',
      textLen: j?.text?.length ?? null,
      hasNoteTweetRef: !!j?.note_tweet,
      noteTextIncluded: !!(j?.note_tweet?.note_tweet_results || j?.note_tweet?.text),
      quotedPost: !!j?.quoted_tweet, quotedTextLen: j?.quoted_tweet?.text?.length ?? null,
      media: j?.mediaDetails?.length ?? 0,
      card: !!j?.card,
      inReplyTo: j?.in_reply_to_status_id_str ?? null,
      parentIncluded: !!j?.parent,
      conversationCount: j?.conversation_count ?? null,
      outboundLinks: (j?.entities?.urls ?? []).map((u: any) => u.expanded_url),
      createdAt: j?.created_at ?? null,
    });
    await sleep(400);
  }
  return out;
}

// ---------- 2. FxTwitter API (single post + thread) ----------
function fxLinks(s: any): string[] {
  return (s?.raw_text?.facets ?? []).filter((f: any) => f.type === 'url').map((f: any) => f.replacement);
}
async function fxPosts() {
  const out: any[] = [];
  for (const p of samples.posts) {
    const id = idOf(p.url);
    const r = await get(`https://api.fxtwitter.com/2/thread/${id}`);
    save('fxtwitter-thread', id, r);
    const j = json(r.body);
    const s = j?.status;
    const thread: any[] = j?.thread ?? [];
    out.push({
      url: p.url, label: p.label, status: r.status, ms: r.ms, ok: r.status === 200 && !!s?.text,
      textLen: s?.text?.length ?? null, isNoteTweet: s?.is_note_tweet ?? null, fullText: s?.text ?? null,
      quotedPost: !!s?.quote, quotedTextLen: s?.quote?.text?.length ?? null, quotedIsNote: s?.quote?.is_note_tweet ?? null,
      media: s?.media?.all?.length ?? 0, card: !!s?.card, article: !!s?.article,
      quotedArticleTextLen: s?.quote?.article?.content?.blocks ? s.quote.article.content.blocks.map((b: any) => b.text).join('\n').length : null,
      replyingTo: s?.replying_to?.status ?? null,
      outboundLinks: fxLinks(s),
      threadLen: thread.length,
      threadIds: thread.map((t: any) => t.id),
      threadSameAuthor: thread.every((t: any) => t.author?.screen_name === s?.author?.screen_name),
      threadIncludesRequested: thread.some((t: any) => t.id === id),
      author: s?.author?.screen_name ?? null, createdAt: s?.created_at ?? null,
    });
    await sleep(400);
  }
  return out;
}

// ---------- 3. vxTwitter API ----------
async function vxPosts() {
  const out: any[] = [];
  for (const p of samples.posts.slice(0, 6)) {
    const id = idOf(p.url);
    const r = await get(`https://api.vxtwitter.com/${userOf(p.url)}/status/${id}`);
    save('vxtwitter', id, r);
    const j = json(r.body);
    out.push({ url: p.url, label: p.label, status: r.status, ms: r.ms, ok: r.status === 200 && !!j?.text,
      textLen: j?.text?.length ?? null, quotedPost: !!j?.qrt, media: j?.mediaURLs?.length ?? 0,
      likes: j?.likes ?? null, fetchedOnEpoch: j?.fetched_on ?? null, dateEpoch: j?.date_epoch ?? null });
    await sleep(400);
  }
  return out;
}

// ---------- 4. oEmbed ----------
async function oembed(fx: any[]) {
  const out: any[] = [];
  for (const p of samples.posts.slice(0, 6)) {
    const r = await get(`https://publish.twitter.com/oembed?url=${encodeURIComponent(p.url)}&omit_script=1&dnt=true`);
    save('oembed', idOf(p.url), r);
    const j = json(r.body);
    out.push({ url: p.url, label: p.label, status: r.status, ok: r.status === 200 && !!j?.html,
      author: j?.author_name ?? null, textLen: j?.html ? stripTags(j.html).length : null,
      isLong: !!fx.find((x) => x.url === p.url)?.isNoteTweet,
      truncated: !!j?.html && /…\s*<a href="https:\/\/t\.co|…<\/p>/.test(j.html) });
    await sleep(400);
  }
  return out;
}

// ---------- 5. x.com HTML with different User-Agents ----------
function meta(html: string, prop: string) {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)="${prop}"[^>]+content="([^"]*)"`, 'i'))
    ?? html.match(new RegExp(`<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="${prop}"`, 'i'));
  return m ? m[1] : null;
}
async function xHtml(fx: any[]) {
  const out: any[] = [];
  for (const p of samples.posts.slice(0, 3)) {
    for (const [name, ua] of Object.entries(BOT_UAS)) {
      const r = await get(p.url, ua);
      save('x-html', `${idOf(p.url)}-${name}`, r, 8000);
      const desc = meta(r.body, 'og:description');
      out.push({ url: p.url, ua: name, status: r.status, bytes: r.bytes,
        ogTitle: meta(r.body, 'og:title'), ogDescriptionLen: desc?.length ?? null,
        hasPostText: !!desc && desc.length > 20,
        isLong: !!fx.find((x) => x.url === p.url)?.isNoteTweet, fullTextLen: fx.find((x) => x.url === p.url)?.textLen ?? null });
      await sleep(500);
    }
  }
  return out;
}

// ---------- 5b. data x.com embeds in pages for logged-out visitors (what RSSHub reads since 2026-11-24) ----------
const norm = (s: string) => s.replace(/https?:\/\/\S+/g, '').replace(/[^A-Za-z0-9]/g, '');
const unescapeBody = (b: string) => b.replace(/\\+n/g, ' ').replace(/\\+"/g, '"').replace(/\\+u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
async function xEmbedded(fx: any[]) {
  const posts: any[] = [];
  for (const p of samples.posts) {
    const f = fx.find((x) => x.url === p.url);
    const r = await get(p.url, UA_BROWSER);
    save('x-embedded-post', idOf(p.url), r, 4000);
    const body = norm(unescapeBody(r.body));
    const fullText: string = f?.fullText ?? '';
    const tail = norm(fullText).slice(-40);
    const ids = new Set([...r.body.matchAll(/rest_id\\*":\\*"(\d{15,20})/g)].map((m) => m[1]));
    posts.push({ url: p.url, label: p.label, status: r.status, bytes: r.bytes, isLong: !!f?.isNoteTweet,
      fullTextTailPresent: tail.length >= 20 ? body.includes(tail) : null,
      threadPostsPresent: `${(f?.threadIds ?? []).filter((i: string) => ids.has(i)).length}/${f?.threadIds?.length ?? 0}` });
    await sleep(800);
  }
  const profiles: any[] = [];
  for (const a of samples.accounts) {
    const r = await get(`https://x.com/${a}`, UA_BROWSER);
    save('x-embedded-profile', a, r, 4000);
    const ids = new Set([...r.body.matchAll(new RegExp(`${a}/status/(\\d+)`, 'gi'))].map((m) => m[1]));
    const ms = [...r.body.matchAll(/created_at_ms\\*":(\d{13})/g)].map((m) => Number(m[1])).filter((n) => n > Date.parse('2020-01-01'));
    profiles.push({ account: a, status: r.status, bytes: r.bytes, postIds: ids.size,
      newest: ms.length ? new Date(Math.max(...ms)).toISOString() : null, oldest: ms.length ? new Date(Math.min(...ms)).toISOString() : null,
      collapsedNotes: (r.body.match(/is_expandable\\*":true/g) ?? []).length });
    await sleep(800);
  }
  return { posts, profiles };
}

// ---------- 6. syndication embedded profile timeline ----------
async function syndicationTimeline() {
  const out: any[] = [];
  for (const a of samples.accounts.slice(0, 5)) {
    const r = await get(`https://syndication.twitter.com/srv/timeline-profile/screen-name/${a}`, UA_BROWSER);
    save('syndication-timeline', a, r, 20000);
    const m = r.body.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
    const nd = m ? json(m[1]) : null;
    const entries: any[] = nd?.props?.pageProps?.timeline?.entries ?? [];
    const dates = entries.map((e: any) => e?.content?.tweet?.created_at).filter(Boolean).map((d: string) => new Date(d).toISOString());
    out.push({ account: a, status: r.status, bodyStart: r.body.slice(0, 60), posts: entries.length,
      newest: dates.length ? dates.slice().sort().at(-1) : null, oldest: dates.length ? dates.slice().sort()[0] : null,
      sortedNewestFirst: dates.length ? dates.every((d, i) => i === 0 || d <= dates[i - 1]) : null });
    await sleep(1500);
  }
  return out;
}

// ---------- 7. FxTwitter profile statuses (timeline) + RSS ----------
async function fxTimelines() {
  const out: any[] = [];
  for (let round = 1; round <= 3; round++) {
    for (const a of samples.accounts) {
      const r = await get(`https://api.fxtwitter.com/2/profile/${a}/statuses`);
      if (round === 1) save('fxtwitter-statuses', a, r, 20000);
      const j = json(r.body);
      const res: any[] = j?.results ?? [];
      const own = res.filter((s) => !s.reposted_by);
      const dates = own.map((s) => new Date(s.created_timestamp * 1000).toISOString());
      out.push({ round, account: a, status: r.status, code: j?.code ?? null, posts: res.length, ownPosts: own.length,
        reposts: res.length - own.length, notePosts: own.filter((s) => s.is_note_tweet).length,
        replies: own.filter((s) => s.replying_to).length,
        longestNoteTextLen: Math.max(0, ...own.filter((s) => s.is_note_tweet).map((s) => s.text?.length ?? 0)),
        newest: dates.length ? dates.slice().sort().at(-1) : null, oldest: dates.length ? dates.slice().sort()[0] : null,
        hasCursor: !!j?.cursor?.bottom });
      await sleep(700);
    }
  }
  const feeds: any[] = [];
  for (const a of samples.accounts) {
    for (const host of ['fxtwitter.com']) {
      const r = await get(`https://${host}/${a}/feed.xml`, UA_BROWSER);
      save('fxtwitter-feed', `${host}-${a}`, r, 10000);
      feeds.push({ host, account: a, status: r.status, items: (r.body.match(/<item>/g) ?? []).length });
      await sleep(500);
    }
  }
  return { statuses: out, feeds };
}

// ---------- 8. Nitter ----------
async function nitter() {
  const st = await get('https://status.d420.de/api/v1/instances');
  save('nitter', 'status-d420', st, 200000);
  const list: any[] = json(st.body)?.hosts ?? [];
  const summary = { listed: list.length, healthy: list.filter((h) => h.healthy).length, healthyWithRss: list.filter((h) => h.healthy && h.rss).length,
    lastUpdate: json(st.body)?.last_update ?? null };
  const hosts = [...new Set(['xcancel.com', 'nitter.net', 'nitter.poast.org', ...list.filter((h) => h.healthy && h.rss).map((h) => h.domain)])];
  const tests: any[] = [];
  for (const h of hosts) {
    for (const a of samples.accounts.slice(0, 4)) {
      const r = await get(`https://${h}/${a}/rss`, UA_API, 15000);
      save('nitter', `${h}-${a}`, r, 6000);
      const items = (r.body.match(/<item>/g) ?? []).length;
      const dates = [...r.body.matchAll(/<pubDate>([^<]+)<\/pubDate>/g)].map((m) => new Date(m[1]).toISOString()).sort();
      tests.push({ host: h, account: a, status: r.status, error: r.error ?? null, items, newest: dates.at(-1) ?? null,
        isRss: r.body.includes('<rss'), maxItemTextLen: Math.max(0, ...[...r.body.matchAll(/<description><!\[CDATA\[(.*?)\]\]><\/description>/gs)].slice(1).map((m) => stripTags(m[1]).length)), whitelistOrChallenge: /whitelist|not.*allowed|challenge|anubis|captcha|cloudflare/i.test(r.body.slice(0, 3000)) });
      await sleep(500);
    }
  }
  return { summary, tests };
}

// ---------- 9. RSSHub ----------
async function rsshub() {
  const out: any[] = [];
  for (const a of ['AnthropicAI', 'simonw']) {
    const r = await get(`https://rsshub.app/twitter/user/${a}`, UA_API);
    save('rsshub', a, r, 6000);
    out.push({ account: a, status: r.status, items: (r.body.match(/<item>/g) ?? []).length, snippet: stripTags(r.body).slice(0, 200) });
    await sleep(800);
  }
  return out;
}

// ---------- 10. "links" path: best-effort fetch of one post URL ----------
// Order: FxTwitter thread (full text, quote, media, thread) -> vxTwitter -> syndication (truncates long posts).
async function linksPath(fx: any[], syn: any[]) {
  return samples.posts.map((p: any) => {
    const f = fx.find((x) => x.url === p.url);
    const s = syn.find((x) => x.url === p.url);
    const viaFx = f?.ok;
    // Long posts: syndication returns only the first ~280 chars plus a note_tweet id (no note text).
    const synTruncated = !!(s?.ok && s.hasNoteTweetRef && !s.noteTextIncluded);
    return { url: p.url, label: p.label, fetchedBy: viaFx ? 'fxtwitter' : s?.ok ? 'syndication' : 'none',
      fullText: viaFx ? true : s?.ok ? !s.hasNoteTweetRef : false,
      author: viaFx ? f.author : null, date: viaFx ? f.createdAt : s?.createdAt ?? null,
      media: viaFx ? f.media : s?.media ?? 0, outboundLinks: (viaFx ? f.outboundLinks : s?.outboundLinks ?? []).length,
      quoted: viaFx ? f.quotedPost : s?.quotedPost ?? false, threadPosts: viaFx ? f.threadLen : null,
      syndicationTruncated: !!synTruncated, fxTextLen: f?.textLen ?? null, synTextLen: s?.textLen ?? null };
  });
}

function rate(arr: any[], key = 'ok') { return `${arr.filter((x) => x[key]).length}/${arr.length}`; }

async function main() {
  const S = results.sections;
  console.log('syndication tweet-result…'); S.syndicationPost = await syndicationPosts();
  console.log('fxtwitter thread…'); S.fxtwitterThread = await fxPosts();
  console.log('vxtwitter…'); S.vxtwitter = await vxPosts();
  console.log('oembed…'); S.oembed = await oembed(S.fxtwitterThread);
  console.log('x.com html…'); S.xHtml = await xHtml(S.fxtwitterThread);
  console.log('x.com embedded data…'); S.xEmbedded = await xEmbedded(S.fxtwitterThread);
  console.log('syndication timeline…'); S.syndicationTimeline = await syndicationTimeline();
  console.log('fxtwitter timelines…'); S.fxtwitterTimeline = await fxTimelines();
  console.log('nitter…'); S.nitter = await nitter();
  console.log('rsshub…'); S.rsshub = await rsshub();
  S.linksPath = await linksPath(S.fxtwitterThread, S.syndicationPost);

  const fxT = S.fxtwitterTimeline.statuses;
  results.summary = {
    syndicationPostOk: rate(S.syndicationPost),
    syndicationLongPostsTruncated: `${S.linksPath.filter((x: any) => x.syndicationTruncated).length}/${S.fxtwitterThread.filter((x: any) => x.isNoteTweet).length} long posts`,
    oembedLongPostsTruncated: `${S.oembed.filter((x: any) => x.truncated).length}/${S.oembed.filter((x: any) => x.isLong).length} long posts`,
    xHtmlLongPostsTruncated: `${S.xHtml.filter((x: any) => x.isLong && x.ogDescriptionLen !== null && x.ogDescriptionLen > 0 && x.ogDescriptionLen < x.fullTextLen - 20).length}/${S.xHtml.filter((x: any) => x.isLong && x.ogDescriptionLen > 0).length} long-post fetches with og text`,
    syndicationParentChainUpOnly: 'syndication has no child/next-post field; a self-thread can only be walked upward from its last post',
    syndicationParentIncluded: rate(S.syndicationPost.filter((x: any) => x.inReplyTo), 'parentIncluded') + ' replies',
    fxtwitterThreadOk: rate(S.fxtwitterThread),
    fxtwitterThreadMultiPost: `${S.fxtwitterThread.filter((x: any) => x.threadLen > 1).length}/${S.fxtwitterThread.length}`,
    vxtwitterOk: rate(S.vxtwitter),
    oembedOk: rate(S.oembed),
    xHtmlWithPostText: rate(S.xHtml, 'hasPostText'),
    xEmbeddedPostFullText: `${S.xEmbedded.posts.filter((x: any) => x.fullTextTailPresent).length}/${S.xEmbedded.posts.length} (long: ${S.xEmbedded.posts.filter((x: any) => x.isLong && x.fullTextTailPresent).length}/${S.xEmbedded.posts.filter((x: any) => x.isLong).length})`,
    xEmbeddedProfilesWithPosts: `${S.xEmbedded.profiles.filter((x: any) => x.postIds > 0).length}/${S.xEmbedded.profiles.length}, posts per page: ${S.xEmbedded.profiles.map((x: any) => x.postIds).join(',')}`,
    syndicationTimelineWithPosts: `${S.syndicationTimeline.filter((x: any) => x.posts > 0).length}/${S.syndicationTimeline.length}`,
    fxtwitterTimelineOk: `${fxT.filter((x: any) => x.status === 200 && x.posts > 0).length}/${fxT.length}`,
    fxtwitterFeedOk: `${S.fxtwitterTimeline.feeds.filter((x: any) => x.status === 200 && x.items > 0).length}/${S.fxtwitterTimeline.feeds.length}`,
    nitterInstancesListedHealthy: `${S.nitter.summary.healthy}/${S.nitter.summary.listed} (rss: ${S.nitter.summary.healthyWithRss})`,
    nitterRssWorking: `${S.nitter.tests.filter((x: any) => x.isRss && x.items > 0).length}/${S.nitter.tests.length} host-account pairs`,
    rsshubPublicOk: `${S.rsshub.filter((x: any) => x.status === 200 && x.items > 0).length}/${S.rsshub.length}`,
    linksPathFullText: `${S.linksPath.filter((x: any) => x.fullText).length}/${S.linksPath.length}`,
    requests: requestCount,
  };
  results.finishedAt = new Date().toISOString();
  writeFileSync(join(HERE, 'results.json'), JSON.stringify(results, null, 1));
  console.log(results.summary);
}

main();
