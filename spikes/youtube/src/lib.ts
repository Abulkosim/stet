// Small, dependency-free helpers for the YouTube ingestion spike.
// Plain HTTPS with a forced IP family, no cookies, generic User-Agent.
import https from "node:https";
import { spawn } from "node:child_process";

export type Family = 4 | 6;

export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export interface HttpResult {
  url: string;
  finalUrl: string;
  status: number | null;
  redirects: string[];
  headers: Record<string, string>;
  body: string;
  ms: number;
  remoteAddress?: string;
  error?: string;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const now = () => new Date().toISOString();

// GET with forced IP family. Follows redirects (YouTube's EU consent redirect
// chain ends on the real page with ?ucbcb=1). Never stores or sends cookies.
export async function httpGet(
  url: string,
  family: Family,
  extraHeaders: Record<string, string> = {},
  maxRedirects = 5,
): Promise<HttpResult> {
  const t0 = Date.now();
  const redirects: string[] = [];
  let current = url;
  for (let i = 0; i <= maxRedirects; i++) {
    const r = await once(current, family, extraHeaders);
    if (r.error) return { url, finalUrl: current, status: null, redirects, headers: {}, body: "", ms: Date.now() - t0, error: r.error };
    const loc = r.headers["location"];
    if (r.status && r.status >= 300 && r.status < 400 && loc) {
      redirects.push(`${r.status} ${loc}`);
      current = new URL(loc, current).toString();
      continue;
    }
    return { url, finalUrl: current, status: r.status, redirects, headers: r.headers, body: r.body, ms: Date.now() - t0, remoteAddress: r.remoteAddress };
  }
  return { url, finalUrl: current, status: null, redirects, headers: {}, body: "", ms: Date.now() - t0, error: "too many redirects" };
}

function once(url: string, family: Family, extraHeaders: Record<string, string>) {
  return new Promise<{ status: number | null; headers: Record<string, string>; body: string; remoteAddress?: string; error?: string }>((resolve) => {
    const req = https.get(
      url,
      { family, headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", ...extraHeaders }, timeout: 30000 },
      (res) => {
        const remoteAddress = res.socket?.remoteAddress;
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) headers[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
          resolve({ status: res.statusCode ?? null, headers, body: Buffer.concat(chunks).toString("utf8"), remoteAddress });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout after 30s")));
    req.on("error", (e) => resolve({ status: null, headers: {}, body: "", error: `${(e as NodeJS.ErrnoException).code ?? ""} ${e.message}`.trim() }));
  });
}

// ---------- channel discovery ----------

export function channelIdFromHtml(html: string): string | null {
  const m = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/);
  return m ? m[1] : null;
}
export function channelTitleFromHtml(html: string): string | null {
  const m = html.match(/<meta property="og:title" content="([^"]*)"/);
  return m ? decodeEntities(m[1]) : null;
}

// ---------- Atom feed ----------

export interface FeedEntry {
  videoId: string;
  title: string;
  published: string;
  updated: string;
  description: string;
  views: number | null;
  thumbnail: string | null;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

const tag = (s: string, name: string) => {
  const m = s.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decodeEntities(m[1]) : "";
};

export function parseFeed(xml: string): { title: string; entries: FeedEntry[] } {
  const head = xml.split("<entry>")[0];
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
    videoId: tag(e, "yt:videoId"),
    title: tag(e, "title"),
    published: tag(e, "published"),
    updated: tag(e, "updated"),
    description: tag(e, "media:description"),
    views: (() => { const m = e.match(/<media:statistics views="(\d+)"/); return m ? Number(m[1]) : null; })(),
    thumbnail: (() => { const m = e.match(/<media:thumbnail url="([^"]+)"/); return m ? m[1] : null; })(),
  }));
  return { title: tag(head, "title"), entries };
}

export const feedUrl = (kind: "channel" | "UULF" | "UUSH" | "UULV", channelId: string) =>
  kind === "channel"
    ? `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`
    : `https://www.youtube.com/feeds/videos.xml?playlist_id=${kind}${channelId.slice(2)}`;

// ---------- chapters from description (YouTube's own rule: first stamp 0:00, >= 3 stamps, ascending) ----------

export interface Chapter { start: number; title: string }

export function chaptersFromDescription(desc: string): Chapter[] | null {
  const out: Chapter[] = [];
  for (const line of desc.split("\n")) {
    const m = line.match(/^\s*[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*(?:[-–—:|]\s*)?(.+?)\s*$/);
    if (!m) continue;
    const parts = m[1].split(":").map(Number);
    const start = parts.reduce((a, b) => a * 60 + b, 0);
    out.push({ start, title: m[2] });
  }
  if (out.length < 3 || out[0].start !== 0) return null;
  for (let i = 1; i < out.length; i++) if (out[i].start <= out[i - 1].start) return null;
  return out;
}

// ---------- channel tab pages (durations from the thumbnail badge) ----------

export function initialData(html: string): any | null {
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}
export function initialPlayerResponse(html: string): any | null {
  const m = html.match(/var ytInitialPlayerResponse = (\{.*?\});(?:var |<\/script>)/s);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

function* walk(o: any): Generator<any> {
  if (o && typeof o === "object") {
    yield o;
    for (const v of Array.isArray(o) ? o : Object.values(o)) yield* walk(v);
  }
}

export function parseClock(s: string): number | null {
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(s)) return null;
  return s.split(":").map(Number).reduce((a, b) => a * 60 + b, 0);
}

export function durationsFromTab(html: string): Record<string, { seconds: number | null; badge: string | null }> {
  const d = initialData(html);
  const out: Record<string, { seconds: number | null; badge: string | null }> = {};
  if (!d) return out;
  for (const o of walk(d)) {
    const l = o.lockupViewModel;
    if (!l || l.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO" || !l.contentId) continue;
    let badge: string | null = null;
    for (const p of walk(l.contentImage)) {
      if (p.thumbnailBadgeViewModel?.text) { badge = p.thumbnailBadgeViewModel.text; break; }
    }
    out[l.contentId] = { badge, seconds: badge ? parseClock(badge) : null };
  }
  return out;
}

// ---------- watch page probe (plain HTTP, what YouTube tells an anonymous client) ----------

export function watchProbe(html: string) {
  const pr = initialPlayerResponse(html);
  const d = initialData(html);
  const ps = pr?.playabilityStatus ?? null;
  let description: string | null = null;
  let dateText: string | null = null;
  const chapterPanels: { panel: string; chapters: Chapter[] }[] = [];
  if (d) {
    for (const o of walk(d)) {
      if (description === null && o.attributedDescription?.content) description = o.attributedDescription.content;
      if (dateText === null && o.dateText?.simpleText) dateText = o.dateText.simpleText;
      const ep = o.engagementPanelSectionListRenderer;
      if (ep?.panelIdentifier?.includes("macro-markers")) {
        const chapters: Chapter[] = [];
        for (const x of walk(ep.content)) {
          const r = x.macroMarkersListItemRenderer;
          if (!r?.title?.simpleText) continue;
          const start = Number(r.onTap?.watchEndpoint?.startTimeSeconds ?? 0);
          if (!chapters.some((c) => c.start === start && c.title === r.title.simpleText)) chapters.push({ start, title: r.title.simpleText });
        }
        chapterPanels.push({ panel: ep.panelIdentifier, chapters });
      }
    }
  }
  const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
  return {
    playabilityStatus: ps?.status ?? null,
    playabilityReason: ps?.reason ?? null,
    hasVideoDetails: !!pr?.videoDetails,
    lengthSeconds: pr?.videoDetails?.lengthSeconds ? Number(pr.videoDetails.lengthSeconds) : null,
    captionTracks: tracks ? tracks.map((t: any) => ({ lang: t.languageCode, kind: t.kind ?? "manual" })) : null,
    descriptionChars: description?.length ?? null,
    dateText,
    hasTranscriptPanel: html.includes("engagement-panel-searchable-transcript"),
    chapterPanels: chapterPanels.map((p) => ({ panel: p.panel, count: p.chapters.length, sample: p.chapters.slice(0, 3) })),
  };
}

// ---------- child processes ----------

export function run(cmd: string, args: string[], timeoutMs = 180000, cwd?: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; ms: number; timedOut: boolean }>((resolve) => {
    const t0 = Date.now();
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/KEY|TOKEN|SECRET|PASSWORD|COOKIE|PROXY/i.test(k)));
    const p = spawn(cmd, args, { cwd, env });
    let stdout = "", stderr = "", timedOut = false;
    p.stdout.on("data", (c) => (stdout += c));
    p.stderr.on("data", (c) => (stderr += c));
    const t = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, timeoutMs);
    p.on("close", (code) => { clearTimeout(t); resolve({ code, stdout, stderr, ms: Date.now() - t0, timedOut }); });
  });
}
