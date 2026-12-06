// Text helpers shared by the server and the client. No DOM, no dependencies.

/** A piece of code between two places a line may break; `nb`: it never breaks inside (a flag, "--cloud"). */
export interface CodePart {
  s: string;
  /** a flag ("--cloud"): never breaks */
  nb?: true;
  /** a piece with an inner hyphen ("llama-server"): breaks only when it cannot fit its line */
  unit?: true;
}

/** A run of inline text: plain words or inline code (written between backticks). */
export interface Inline {
  code: boolean;
  s: string;
  /** For code: keep it on one line. Short code never breaks. */
  nb?: boolean;
  /** For code: the pieces between which a line may break, and the flags that never break. */
  parts?: CodePart[];
}

const SHORT_CODE = 24;

/** Splits text on backticks into plain and code runs. An unmatched backtick stays as text. */
export function inline(text: string): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  while (rest.length) {
    const a = rest.indexOf('`');
    const b = a < 0 ? -1 : rest.indexOf('`', a + 1);
    if (a < 0 || b < 0) {
      out.push({ code: false, s: rest });
      break;
    }
    if (a > 0) out.push({ code: false, s: rest.slice(0, a) });
    const s = rest.slice(a + 1, b);
    if (s) out.push(codeRun(s));
    rest = rest.slice(b + 1);
  }
  return out;
}

// a flag: one or two dashes and its word, after a space or at the start
const FLAG = /(?<=^|\s)-{1,2}[A-Za-z][\w-]*/g;
// code may break after _ / . : and between the humps of camelCase
// (a dot between digits is part of a version number: "1.0" never splits)
const BREAK = /(?<=\S[_/:])(?=\S)|(?<=\S\.)(?=[^\s\d])|(?<=[a-z])(?=[A-Z])/;

function codeRun(s: string): Inline {
  // Code may break after _ / . : and between the humps of camelCase, so it never
  // overflows a phone or splits mid-word; and at its own spaces, as words do. A flag
  // ("--cloud", "-p") is one piece that never breaks, so its dashes stay with its word.
  const parts: CodePart[] = [];
  const plain = (x: string) => {
    // a word with an inner hyphen ("llama-server") is kept whole unless it cannot fit (app.css .unit)
    for (const p of x.split(BREAK)) {
      let text = '';
      for (const w of p.split(/(\s+)/)) {
        if (!/\w-\w/.test(w)) {
          text += w;
          continue;
        }
        if (text) parts.push({ s: text });
        text = '';
        parts.push({ s: w, unit: true });
      }
      if (text) parts.push({ s: text });
    }
  };
  let at = 0;
  for (const m of s.matchAll(FLAG)) {
    if (m.index! > at) plain(s.slice(at, m.index));
    parts.push({ s: m[0], nb: true });
    at = m.index! + m[0].length;
  }
  if (at < s.length) plain(s.slice(at));
  const split = parts.length > 1 || parts.some((p) => p.nb || p.unit) ? { parts } : {};
  // short code stays on one line, except at large text sizes (see app.css)
  if (s.length <= SHORT_CODE) return { code: true, s, nb: true, ...split };
  return { code: true, s, ...split }; // long code wraps at its spaces, or at its break points
}

/** Plain text of a string with backticks removed, for labels and titles. */
export function plain(text: string): string {
  return text.replace(/`/g, '');
}

/** Sentences of a paragraph. Splits after . ! ? when the next sentence starts with a capital or code. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '`') inCode = !inCode;
    if (inCode || !'.!?'.includes(c)) continue;
    const m = /^\s+(?=[A-Z`"“(])/.exec(text.slice(i + 1));
    if (!m) continue;
    out.push(text.slice(start, i + 1));
    start = i + 1 + m[0].length;
    i = start - 1;
  }
  const last = text.slice(start).trim();
  if (last) out.push(last);
  return out;
}

/** The part of `why` shown collapsed (one sentence, or two when they are short together) and the rest. */
export function splitWhy(why: string, budget = 200): { lead: string; rest: string } {
  const s = sentences(why.trim());
  let n = 1;
  if (s.length > 1 && s[0].length + s[1].length + 1 <= budget) n = 2;
  return { lead: s.slice(0, n).join(' '), rest: s.slice(n).join(' ') };
}

/** "123 items": a number and its noun, joined by a no-break space so a line never parts them. */
let numbers: Intl.NumberFormat | null = null;
export function plural(n: number, one: string, many: string): string {
  // one formatter for every count: toLocaleString makes a new one each time (A3)
  return `${(numbers ??= new Intl.NumberFormat('en-GB')).format(n)}\u00A0${n === 1 ? one : many}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function ymd(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** "Saturday 5 December" from YYYY-MM-DD. A calendar date is already in the edition's zone. */
export function longDate(date: string): string {
  const d = ymd(date);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "5 December" from YYYY-MM-DD. */
export function dayMonth(date: string): string {
  const d = ymd(date);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

// ------------------------------------------------------------------ instants, in the edition's zone

/** The zone every time on screen is shown in: the edition's, or UTC. */
export function zoneOf(e: { timezone?: string } | null | undefined): string {
  const z = e?.timezone;
  if (!z) return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: z });
    return z;
  } catch {
    return 'UTC';
  }
}

const fmts = new Map<string, Intl.DateTimeFormat>();
// an instant's parts, kept: a page asks for the same few instants many times while it is built (A3)
const seenParts = new Map<string, Record<string, string>>();
function parts(iso: string, zone: string): Record<string, string> {
  const k = `${zone} ${iso}`;
  const had = seenParts.get(k);
  if (had) return had;
  if (seenParts.size > 2000) seenParts.clear();
  const out = partsOf(iso, zone);
  seenParts.set(k, out);
  return out;
}
function partsOf(iso: string, zone: string): Record<string, string> {
  let f = fmts.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    });
    fmts.set(zone, f);
  }
  const out: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(iso))) out[p.type] = p.value;
  return out;
}

/** The zone's short name at that instant: "UTC", "GMT+5", "EST". */
export function zoneName(iso: string, zone: string): string {
  return parts(iso, zone).timeZoneName ?? zone;
}

/** "5 December" for an instant, in the zone. */
export function dayMonthOf(iso: string, zone = 'UTC'): string {
  const p = parts(iso, zone);
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]}`;
}

/** "07:02" for an instant, in the zone, without the zone's name. */
export function clock(iso: string, zone = 'UTC'): string {
  const p = parts(iso, zone);
  return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

/** "07:02 GMT+5": a time with its zone, for the one place in a line where a time appears. */
export function zonedTime(iso: string, zone = 'UTC'): string {
  return `${clock(iso, zone)} ${zoneName(iso, zone)}`;
}

export function windowHours(w: { from: string; to: string }): number {
  return Math.round((Date.parse(w.to) - Date.parse(w.from)) / 3_600_000);
}

/** "News from the 48 hours to 07:00 GMT+5": the edition's cutoff, said as one. */
export function windowLine(w: { from: string; to: string }, zone = 'UTC'): string {
  return `News from the ${plural(windowHours(w), 'hour', 'hours')} to ${zonedTime(w.to, zone)}`;
}

/** How much of the story's primary text was read, in words. */
export function evidenceLine(e: 'full' | 'partial' | 'listing'): string {
  if (e === 'full') return 'Full text read';
  if (e === 'partial') return 'Part of the text read';
  return 'From the listing only';
}

/** Version-only titles ("v2.4.5", "ai@6.0.343") read as code. */
export function isVersionTitle(title: string): boolean {
  return /^(?:[\w.-]+@)?v?\d+(?:\.\d+)+(?:[-+][\w.]+)?$/.test(title.trim());
}

/**
 * Text split before its last word, for joining a mark to that word. Code between
 * backticks is one word, so the split never falls inside it.
 */
export function tail(text: string): { head: string; last: string } {
  let inCode = false;
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '`') inCode = !inCode;
    else if (!inCode && /\s/.test(c) && i + 1 < text.length && !/\s/.test(text[i + 1])) at = i + 1;
  }
  // an unmatched backtick: split as plain words
  if (inCode) at = Math.max(0, text.search(/\S+$/));
  // a long "word" (a title in a script without spaces, a bare address) is not held on one
  // line, where it would be clipped: only its last two characters go with the mark
  const last = text.slice(at);
  if (last.startsWith('`')) return last.length > 24 ? { head: text, last: '' } : { head: text.slice(0, at), last };
  if (last.length > 16) {
    const chars = Array.from(last);
    const keep = chars.slice(-2).join('');
    return { head: text.slice(0, text.length - keep.length), last: keep };
  }
  return { head: text.slice(0, at), last };
}

/** A story's discussion line, or null when it is missing or not whole. */
export function discussionOf(d: unknown): { url: string; line: string } | null {
  if (typeof d !== 'object' || d === null) return null;
  const { points, comments, url } = d as Record<string, unknown>;
  if (!Number.isInteger(points) || !Number.isInteger(comments) || typeof url !== 'string' || !/^https?:\/\//.test(url)) return null;
  return { url, line: `${plural(points as number, 'point', 'points')}, ${plural(comments as number, 'comment', 'comments')}` };
}

/**
 * Every item seen, accounted for, as short lines, each a number and its noun: "122 items",
 * then "6 kept", "37 cut with a reason", "76 routine releases", "3 repeats of the same
 * news". Parts that are none are left out; the lines always add up to the total.
 */
export function accountLines(c: { itemsSeen: number; kept: number; routine: number; merged?: number }, trims: number): { total: string; lines: string[] } {
  const merged = c.merged ?? 0;
  const lines = [
    plural(c.kept, 'kept', 'kept'),
    trims ? plural(trims, 'cut with a reason', 'cut with a reason') : '',
    c.routine ? plural(c.routine, 'routine release', 'routine releases') : '',
    merged ? plural(merged, 'repeat of the same news', 'repeats of the same news') : '',
  ].filter(Boolean);
  return { total: plural(c.itemsSeen, 'item', 'items'), lines };
}

/** A reason shared by more rows than this shows the first SHOW_FIRST, then "Show N more". */
export const SHOW_ALL_UP_TO = 8;
export const SHOW_FIRST = 5;

/** The smallest number of rows that share a reason for them to be listed under it once. */
export const GROUP_AT = 3;

/**
 * Cut items in blocks: those whose reason is shared by GROUP_AT or more come together
 * under it, where the first of them stood; the others stand alone, each with its own.
 */
export function groupTrims<T extends { id: string; why: string }>(trims: T[], at = GROUP_AT): { key: string; why: string; trims: T[] }[] {
  const norm = (w: string) => w.trim().toLowerCase();
  const n = new Map<string, number>();
  for (const t of trims) n.set(norm(t.why), (n.get(norm(t.why)) ?? 0) + 1);
  const out: { key: string; why: string; trims: T[] }[] = [];
  const groups = new Map<string, { key: string; why: string; trims: T[] }>();
  for (const t of trims) {
    const k = norm(t.why);
    if ((n.get(k) ?? 0) < at) {
      out.push({ key: t.id, why: t.why, trims: [t] });
      continue;
    }
    let g = groups.get(k);
    if (!g) {
      g = { key: `why:${k}`, why: t.why.trim(), trims: [] };
      groups.set(k, g);
      out.push(g);
    }
    g.trims.push(t);
  }
  return out;
}
