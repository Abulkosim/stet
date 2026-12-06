// YouTube ingestion spike for Stet.
//   node src/spike.ts all          discovery + 3 transcript runs 12 min apart + control (~60 min)
//   node src/spike.ts discover     channel ids, feeds, metadata, picks the test set
//   node src/spike.ts transcripts  one transcript run over the frozen test set
//   node src/spike.ts metadata     re-run the per-video metadata step (oEmbed, watch page, chapters)
//   node src/spike.ts control      one pass over 2 old, very popular videos (control group)
//   node src/spike.ts summary      recompute all summaries in results.json from the raw attempts
// Everything measured is appended to results.json. Nothing in there is typed by hand.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Family, httpGet, sleep, now, channelIdFromHtml, channelTitleFromHtml, parseFeed, feedUrl,
  chaptersFromDescription, durationsFromTab, watchProbe, run,
} from "./lib.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS = join(ROOT, "results.json");
const CACHE = join(ROOT, "cache");
const YTDLP = "yt-dlp@2026.11.23";
const YTA = "youtube-transcript-api==1.2.6";
const PAUSE = 6000; // between requests to YouTube
const FAMILIES: Family[] = [4, 6];

// Handles checked by hand on 2026-12-05. "@t3dotgg" resolves to an unrelated
// 15-subscriber channel; Theo's channel is "@theo". Pin ids, not handles.
const CHANNELS = [
  "@anthropic-ai", "@OpenAI", "@GoogleDevelopers", "@GoogleDeepMind", "@aiDotEngineer",
  "@LatentSpacePod", "@Fireship", "@theo", "@matthew_berman", "@aiexplained-official", "@DwarkeshPatel",
];

type Results = { meta: any; discovery?: any; testSet?: any[]; runs: any[]; control?: any; summary?: any };
const load = (): Results => (existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, "utf8")) : { meta: {}, runs: [] });
const save = (r: Results) => writeFileSync(RESULTS, JSON.stringify(r, null, 2) + "\n");
const log = (...a: any[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const hoursAgo = (iso: string) => Math.round(((Date.now() - Date.parse(iso)) / 3600000) * 10) / 10;

// ---------------------------------------------------------------- discovery

async function discover() {
  const res = load();
  const startedAt = now();
  const tools = {
    node: process.version,
    ytdlp: (await run("uvx", [YTDLP, "--version"])).stdout.trim(),
    yta: YTA,
    jsRuntimeOnPath: { deno: (await run("sh", ["-c", "command -v deno || true"])).stdout.trim() || null, node: process.execPath },
  };
  const channels: any[] = [];

  for (const handle of CHANNELS) {
    const ch: any = { handle };
    // 1. handle -> channel id, plain HTTP, both families
    ch.resolve = {};
    for (const f of FAMILIES) {
      const r = await httpGet(`https://www.youtube.com/${handle}`, f);
      ch.resolve[`v${f}`] = {
        status: r.status, error: r.error ?? null, redirects: r.redirects.map((x) => x.replace(/\?.*$/, "?…")),
        finalUrl: r.finalUrl, channelId: channelIdFromHtml(r.body), title: channelTitleFromHtml(r.body), ms: r.ms,
      };
      await sleep(PAUSE);
    }
    ch.channelId = ch.resolve.v4.channelId ?? ch.resolve.v6.channelId;
    ch.title = ch.resolve.v4.title ?? ch.resolve.v6.title;
    log(handle, "->", ch.channelId, ch.title);
    if (!ch.channelId) { channels.push(ch); continue; }

    // 2. feeds: uploads + playlist variants, both families
    ch.feeds = {};
    for (const kind of ["channel", "UULF", "UUSH", "UULV"] as const) {
      for (const f of FAMILIES) {
        const r = await httpGet(feedUrl(kind, ch.channelId), f);
        const parsed = r.status === 200 ? parseFeed(r.body) : null;
        const pubs = parsed?.entries.map((e) => e.published).sort() ?? [];
        ch.feeds[`${kind}_v${f}`] = {
          status: r.status, error: r.error ?? null, remoteAddress: r.remoteAddress ?? null, ms: r.ms, bytes: r.body.length,
          items: parsed?.entries.length ?? null,
          newestHoursAgo: pubs.length ? hoursAgo(pubs[pubs.length - 1]) : null,
          oldestHoursAgo: pubs.length ? hoursAgo(pubs[0]) : null,
          cacheControl: r.headers["cache-control"] ?? null, etag: r.headers["etag"] ?? null,
          lastModified: r.headers["last-modified"] ?? null, date: r.headers["date"] ?? null,
          ids: parsed?.entries.map((e) => e.videoId) ?? [],
        };
        if (kind === "channel" && f === 4 && parsed) ch.entries = parsed.entries;
        await sleep(PAUSE);
      }
    }
    // conditional GET: replay validators if any were sent, else probe with If-Modified-Since
    {
      const first = ch.feeds["channel_v4"];
      const cond: Record<string, string> = {};
      if (first.etag) cond["If-None-Match"] = first.etag;
      cond["If-Modified-Since"] = first.lastModified ?? new Date().toUTCString();
      const r = await httpGet(feedUrl("channel", ch.channelId), 4, cond);
      ch.conditionalGet = { sent: cond, status: r.status, bytes: r.body.length, etag: r.headers["etag"] ?? null, lastModified: r.headers["last-modified"] ?? null };
      await sleep(PAUSE);
    }
    // 3. durations from the /videos and /streams tabs (plain HTTP page, thumbnail badge)
    ch.tabs = {};
    ch.durations = {};
    for (const tab of ["videos", "streams"]) {
      const r = await httpGet(`https://www.youtube.com/channel/${ch.channelId}/${tab}`, 4);
      const d = r.status === 200 ? durationsFromTab(r.body) : {};
      ch.tabs[tab] = { status: r.status, error: r.error ?? null, videos: Object.keys(d).length, withDuration: Object.values(d).filter((x) => x.seconds).length };
      for (const [id, v] of Object.entries(d)) ch.durations[id] ??= { ...v, tab };
      await sleep(PAUSE);
    }
    channels.push(ch);
  }

  // --- pick the test set: newest long-form video per channel, plus a >1h video,
  //     a <24h video and the 2nd newest from official channels, up to 14.
  const pool: any[] = [];
  for (const ch of channels) {
    if (!ch.entries) continue;
    const longForm = new Set(ch.feeds?.["UULF_v4"]?.ids ?? []);
    const live = new Set(ch.feeds?.["UULV_v4"]?.ids ?? []);
    ch.entries.forEach((e: any, rank: number) => {
      const dur = ch.durations[e.videoId];
      pool.push({
        videoId: e.videoId, channel: ch.title, handle: ch.handle, title: e.title, published: e.published,
        hoursAgo: hoursAgo(e.published), rankInChannel: rank,
        kind: longForm.has(e.videoId) ? "long-form" : live.has(e.videoId) ? "live" : ch.feeds?.["UUSH_v4"]?.ids?.includes(e.videoId) ? "short" : "unknown",
        durationSeconds: dur?.seconds ?? null, durationSource: dur ? `channel /${dur.tab} tab badge` : null,
      });
    });
  }
  const eligible = pool.filter((v) => v.kind === "long-form" || v.kind === "live");
  const chosen = new Map<string, any>();
  const add = (v: any, why: string) => { if (v && !chosen.has(v.videoId)) chosen.set(v.videoId, { ...v, why }); };
  for (const ch of channels) add(eligible.filter((v) => v.handle === ch.handle).sort((a, b) => a.hoursAgo - b.hoursAgo)[0], "newest long-form in channel");
  add(eligible.filter((v) => (v.durationSeconds ?? 0) > 3600).sort((a, b) => a.hoursAgo - b.hoursAgo)[0], "longest-type: > 1 hour");
  add(pool.filter((v) => v.hoursAgo < 24 && v.kind !== "short").sort((a, b) => a.hoursAgo - b.hoursAgo)[0], "published < 24 h ago");
  for (const h of ["@GoogleDevelopers", "@anthropic-ai", "@OpenAI"]) {
    if (chosen.size >= 14) break;
    add(eligible.filter((v) => v.handle === h && !chosen.has(v.videoId)).sort((a, b) => a.hoursAgo - b.hoursAgo)[0], "2nd from official channel (likely manual captions)");
  }
  const testSet = [...chosen.values()];

  await metadata(testSet, channels);

  for (const ch of channels) delete ch.entries; // keep results.json small; ids are kept per feed
  res.meta = { ...res.meta, spike: "stet youtube ingestion", host: "datacenter VPS, IPv4 + IPv6", tools, discoveryStartedAt: startedAt };
  res.discovery = { startedAt, finishedAt: now(), channels };
  res.testSet = testSet;
  res.runs = [];
  save(res);
  log(`discovery done: ${channels.length} channels, ${testSet.length} test videos`);
}

// Metadata per test video without an API key: feed fields, chapters parsed from the
// feed description, oEmbed, and the plain watch page (what an anonymous client is told).
async function metadata(testSet: any[], channels: any[]) {
  for (const v of testSet) {
    const ch = channels.find((c) => c.handle === v.handle);
    let e = ch.entries?.find((x: any) => x.videoId === v.videoId) ?? v.feedEntry;
    if (!e) { // standalone re-run: entries are not stored, fetch the feed again
      const r = await httpGet(feedUrl("channel", ch.channelId), 4);
      ch.entries = r.status === 200 ? parseFeed(r.body).entries : [];
      e = ch.entries.find((x: any) => x.videoId === v.videoId);
      await sleep(PAUSE);
      if (!e) { v.metadata = { error: "video no longer in the channel feed" }; continue; }
    }
    v.feedEntry = e; // kept so `metadata` can be re-run alone
    const chapters = chaptersFromDescription(e.description);
    v.metadata = {
      feed: { title: !!e.title, published: e.published, descriptionChars: e.description.length, views: e.views, thumbnail: !!e.thumbnail },
      chaptersFromFeedDescription: chapters ? chapters.length : 0,
      chaptersSample: chapters?.slice(0, 3) ?? null,
    };
    const o = await httpGet(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${v.videoId}`)}&format=json`, 4);
    let oj: any = null; try { oj = JSON.parse(o.body); } catch {}
    v.metadata.oembed = { status: o.status, fields: oj ? Object.keys(oj) : null, title: oj?.title ?? null };
    await sleep(PAUSE);
    v.metadata.watchPage = {};
    for (const f of FAMILIES) {
      const w = await httpGet(`https://www.youtube.com/watch?v=${v.videoId}`, f);
      v.metadata.watchPage[`v${f}`] = { status: w.status, error: w.error ?? null, ...watchProbe(w.body) };
      await sleep(PAUSE);
    }
    log("meta", v.videoId, v.metadata.watchPage.v4.playabilityStatus, v.metadata.watchPage.v6.playabilityStatus, "chapters", v.metadata.chaptersFromFeedDescription);
  }
  for (const ch of channels) delete ch.entries;
}

// ---------------------------------------------------------------- transcripts

async function ytdlp(videoId: string, family: Family, dir: string, variant: "default" | "js-runtime-node") {
  mkdirSync(dir, { recursive: true });
  const args = [
    YTDLP, family === 4 ? "-4" : "-6", "--skip-download", "--write-subs", "--write-auto-subs",
    "--sub-langs", "en,en-US,en-GB,en-orig", "--sub-format", "vtt", "--write-info-json", "--no-progress",
    "-o", "%(id)s.%(ext)s", ...(variant === "js-runtime-node" ? ["--js-runtimes", "node"] : []),
    `https://www.youtube.com/watch?v=${videoId}`,
  ];
  const r = await run("uvx", args, 180000, dir);
  const files = readdirSync(dir).filter((f) => f.startsWith(videoId));
  const subs = files.filter((f) => f.endsWith(".vtt"));
  let chars = 0, info: any = null;
  for (const s of subs) chars = Math.max(chars, readFileSync(join(dir, s), "utf8").length);
  const infoFile = files.find((f) => f.endsWith(".info.json"));
  if (infoFile) {
    const j = JSON.parse(readFileSync(join(dir, infoFile), "utf8"));
    info = {
      title: !!j.title, duration: j.duration ?? null, chapters: j.chapters?.length ?? 0, uploadDate: j.upload_date ?? null,
      manualSubLangs: Object.keys(j.subtitles ?? {}), autoSubEn: Object.keys(j.automatic_captions ?? {}).filter((k) => k.startsWith("en")),
    };
  }
  const lines = (r.stderr + "\n" + r.stdout).split("\n");
  const error = lines.find((l) => l.startsWith("ERROR:")) ?? null;
  const warnings = [...new Set(lines.filter((l) => l.startsWith("WARNING:")).map((l) => l.slice(0, 220)))];
  for (const f of files) rmSync(join(dir, f)); // keep disk use at zero
  return {
    tool: "yt-dlp", variant, family, videoId, ok: subs.length > 0 && chars > 0, exitCode: r.code, timedOut: r.timedOut, ms: r.ms,
    subtitleFiles: subs.map((s) => s.slice(videoId.length + 1)), maxSubChars: chars, info,
    error: error ? error.replace(/ Use --cookies.*$/, " Use --cookies… (rest of yt-dlp hint trimmed)") : null, warnings,
  };
}

async function yta(videoId: string, family: Family) {
  const r = await run("uv", ["run", "--quiet", "--no-project", "--with", YTA, "python", "-I", join(ROOT, "py", "yta_probe.py"), String(family), videoId], 180000);
  try { return { ...JSON.parse(r.stdout.trim().split("\n").pop()!), exitCode: r.code }; }
  catch { return { tool: "youtube-transcript-api", family, videoId, ok: false, errorType: "probe-crash", errorFirstLine: (r.stderr || r.stdout).slice(-400), exitCode: r.code }; }
}

async function transcripts(label?: string) {
  const res = load();
  if (!res.testSet?.length) throw new Error("run `node src/spike.ts discover` first");
  const runNo = res.runs.length + 1;
  const runRec: any = { run: runNo, label: label ?? `run ${runNo}`, startedAt: now(), feedCheck: [], attempts: [] };
  log(`transcript run ${runNo}: ${res.testSet.length} videos x 2 tools x 2 families`);

  // feed reliability: main uploads feed of every channel, both families, once per run
  for (const ch of res.discovery.channels.filter((c: any) => c.channelId)) {
    for (const f of FAMILIES) {
      const r = await httpGet(feedUrl("channel", ch.channelId), f);
      runRec.feedCheck.push({ handle: ch.handle, family: f, remoteAddress: r.remoteAddress ?? null, status: r.status, error: r.error ?? null, items: r.status === 200 ? parseFeed(r.body).entries.length : null, ms: r.ms });
      await sleep(2000);
    }
  }

  let seq = 0;
  for (const v of res.testSet) {
    for (const f of FAMILIES) {
      const a = await ytdlp(v.videoId, f, join(CACHE, `run${runNo}`), "default");
      runRec.attempts.push({ seq: ++seq, at: now(), ...a });
      log(v.videoId, `yt-dlp v${f}`, a.ok ? `OK ${a.maxSubChars} chars` : a.error);
      await sleep(PAUSE);
      const b = await yta(v.videoId, f);
      runRec.attempts.push({ seq: ++seq, at: now(), ...b });
      log(v.videoId, `yta v${f}`, b.ok ? `OK ${b.chars} chars` : `${b.errorType}`);
      await sleep(PAUSE);
    }
  }
  // check: is the refusal caused by the missing JS runtime? one video, yt-dlp with node as the JS runtime
  for (const f of FAMILIES) {
    const a = await ytdlp(res.testSet[0].videoId, f, join(CACHE, `run${runNo}`), "js-runtime-node");
    runRec.attempts.push({ seq: ++seq, at: now(), ...a });
    log(res.testSet[0].videoId, `yt-dlp+node v${f}`, a.ok ? "OK" : a.error);
    await sleep(PAUSE);
  }
  runRec.finishedAt = now();
  runRec.summary = summarise(runRec);
  res.runs.push(runRec);
  res.summary = summariseAll(res);
  save(res);
  log("run summary", JSON.stringify(runRec.summary));
}

// Error text with the video id removed, so identical refusals group together.
const normErr = (a: any) =>
  (a.error ?? `${a.errorType}: ${a.errorReason || a.errorFirstLine}`).replace(/\[youtube\] [\w-]{11}:/, "[youtube] <id>:");
// A scheduled live stream / premiere that has not started has nothing to transcribe yet.
const notYetLive = (a: any) => /live event will begin|Premieres in|will begin in/i.test(a.error ?? a.errorReason ?? a.errorFirstLine ?? "");

function summarise(r: any) {
  const groups: Record<string, { ok: number; n: number; notYetLive: number; errors: Record<string, number> }> = {};
  for (const a of r.attempts) {
    const k = `${a.tool}${a.variant && a.variant !== "default" ? "+" + a.variant : ""} IPv${a.family}`;
    const g = (groups[k] ??= { ok: 0, n: 0, notYetLive: 0, errors: {} });
    if (notYetLive(a)) { g.notYetLive++; continue; } // excluded from n
    g.n++; if (a.ok) g.ok++;
    else { const e = normErr(a); g.errors[e] = (g.errors[e] ?? 0) + 1; }
  }
  const feeds = { ok: r.feedCheck.filter((x: any) => x.status === 200).length, n: r.feedCheck.length };
  // does success depend on position in the run (volume)? first quarter vs last quarter of attempts
  const counted = r.attempts.filter((a: any) => !notYetLive(a));
  const q = Math.floor(counted.length / 4);
  const okRate = (xs: any[]) => (xs.length ? xs.filter((x) => x.ok).length / xs.length : null);
  return { transcripts: groups, feeds, firstQuarterOk: okRate(counted.slice(0, q)), lastQuarterOk: okRate(counted.slice(-q)) };
}

function summariseAll(res: Results) {
  const total: Record<string, { ok: number; n: number; notYetLive: number; perRun: string[]; errors: Record<string, number> }> = {};
  for (const r of res.runs) for (const [k, g] of Object.entries<any>(r.summary.transcripts)) {
    const t = (total[k] ??= { ok: 0, n: 0, notYetLive: 0, perRun: [], errors: {} });
    t.ok += g.ok; t.n += g.n; t.notYetLive += g.notYetLive ?? 0; t.perRun.push(`${g.ok}/${g.n}`);
    for (const [e, c] of Object.entries<number>(g.errors)) t.errors[e] = (t.errors[e] ?? 0) + c;
  }
  const feeds = res.runs.reduce((a, r) => ({ ok: a.ok + r.summary.feeds.ok, n: a.n + r.summary.feeds.n }), { ok: 0, n: 0 });
  const d = res.discovery;
  const disc = { resolveOk: 0, resolveN: 0, feedOk: 0, feedN: 0, feed404EmptyPlaylist: 0, conditionalGet304: 0, conditionalGetN: 0,
    oembedOk: 0, watchPageN: 0, watchPageByStatus: {} as Record<string, number>, watchPageWithDescription: 0, watchPageWithDuration: 0,
    videosWithDescriptionChapters: 0, videosWithAutoChaptersOnWatchPage: 0, videosWithAnyChapters: 0, videosWithDurationFromChannelTab: 0, testVideos: res.testSet?.length ?? 0 };
  for (const ch of d?.channels ?? []) {
    for (const v of Object.values<any>(ch.resolve)) { disc.resolveN++; if (v.channelId) disc.resolveOk++; }
    for (const [k, v] of Object.entries<any>(ch.feeds ?? {})) { disc.feedN++; if (v.status === 200) disc.feedOk++; else if (v.status === 404 && !k.startsWith("channel")) disc.feed404EmptyPlaylist++; }
    if (ch.conditionalGet) { disc.conditionalGetN++; if (ch.conditionalGet.status === 304) disc.conditionalGet304++; }
  }
  for (const v of res.testSet ?? []) {
    if (v.metadata.oembed.status === 200) disc.oembedOk++;
    if (v.metadata.chaptersFromFeedDescription > 0) disc.videosWithDescriptionChapters++;
    const auto = (v.metadata.watchPage?.v6?.chapterPanels ?? []).some((p: any) => p.panel.includes("auto") && p.count > 0);
    const anyWp = (v.metadata.watchPage?.v6?.chapterPanels ?? []).some((p: any) => p.count > 0);
    if (auto) disc.videosWithAutoChaptersOnWatchPage++;
    if (anyWp || v.metadata.chaptersFromFeedDescription > 0) disc.videosWithAnyChapters++;
    if (v.durationSeconds) disc.videosWithDurationFromChannelTab++;
    for (const w of Object.values<any>(v.metadata.watchPage)) {
      disc.watchPageN++; const k = w.playabilityStatus ?? String(w.status); disc.watchPageByStatus[k] = (disc.watchPageByStatus[k] ?? 0) + 1;
      if (w.descriptionChars) disc.watchPageWithDescription++;
      if (w.lengthSeconds) disc.watchPageWithDuration++;
    }
  }
  const all = res.runs.flatMap((r) => r.attempts.filter((a: any) => !notYetLive(a)));
  return {
    runs: res.runs.length,
    spanMinutes: res.runs.length ? Math.round((Date.parse(res.runs.at(-1).finishedAt) - Date.parse(res.runs[0].startedAt)) / 60000) : 0,
    transcriptAttemptsCounted: all.length, transcriptAttemptsOk: all.filter((a: any) => a.ok).length,
    transcripts: total, feedChecksInRuns: feeds, discovery: disc,
    perRunVolume: res.runs.map((r) => ({ run: r.run, firstQuarterOk: r.summary.firstQuarterOk, lastQuarterOk: r.summary.lastQuarterOk })),
    control: res.control ? summariseControl(res.control) : null,
  };
}

// ---------------------------------------------------------------- control
// Old, very popular videos. Not useful for the product; run once to show whether
// the refusal is total for this IP or depends on the video.
const CONTROL = [
  { videoId: "dQw4w9WgXcQ", note: "2009 music video, ~1.7B views" },
  { videoId: "jNQXAC9IVRw", note: "2005, first YouTube upload" },
];

async function control() {
  const res = load();
  const rec: any = { startedAt: now(), videos: CONTROL, attempts: [] };
  for (const v of CONTROL) for (const f of FAMILIES) {
    const a = await ytdlp(v.videoId, f, join(CACHE, "control"), "default");
    rec.attempts.push({ at: now(), ...a }); log("control", v.videoId, `yt-dlp v${f}`, a.ok ? `OK ${a.maxSubChars}` : a.error);
    await sleep(PAUSE);
    const b = await yta(v.videoId, f);
    rec.attempts.push({ at: now(), ...b }); log("control", v.videoId, `yta v${f}`, b.ok ? `OK ${b.chars}` : b.errorType);
    await sleep(PAUSE);
  }
  rec.finishedAt = now();
  res.control = rec;
  res.summary = summariseAll(res);
  save(res);
}

function summariseControl(c: any) {
  const out: Record<string, string> = {};
  for (const a of c.attempts) out[`${a.videoId} ${a.tool} IPv${a.family}`] = a.ok ? `ok (${a.maxSubChars ?? a.chars} chars${a.isGenerated !== undefined ? ", generated=" + a.isGenerated : ""})` : normErr(a);
  return out;
}

function resummarise() {
  const res = load();
  for (const r of res.runs) r.summary = summarise(r);
  res.summary = summariseAll(res);
  save(res);
  console.log(JSON.stringify(res.summary, null, 2));
}

// ---------------------------------------------------------------- main

const cmd = process.argv[2] ?? "all";
if (cmd === "discover") await discover();
else if (cmd === "transcripts") await transcripts(process.argv[3]);
else if (cmd === "metadata") {
  const res = load();
  if (!res.testSet?.length) throw new Error("run discover first");
  await metadata(res.testSet, res.discovery.channels);
  save(res);
}
else if (cmd === "control") await control();
else if (cmd === "summary") resummarise();
else if (cmd === "all") {
  await discover();
  for (let i = 0; i < 3; i++) {
    if (i > 0) { log("waiting 12 min before next run"); await sleep(12 * 60000); }
    await transcripts();
  }
  await control();
  resummarise();
} else { console.error("usage: node src/spike.ts [all|discover|transcripts|control|summary]"); process.exit(2); }
if (existsSync(CACHE) && statSync(CACHE).isDirectory()) rmSync(CACHE, { recursive: true, force: true });
