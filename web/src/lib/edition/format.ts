// Text helpers shared by the server and the client. No DOM, no dependencies.

/** A run of inline text: plain words or inline code (written between backticks). */
export interface Inline {
  code: boolean;
  s: string;
  /** For code: keep it on one line. Short code never breaks. */
  nb?: boolean;
  /** For long code: the pieces between which a line may break. */
  parts?: string[];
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

function codeRun(s: string): Inline {
  // code may break after _ / . : and between the humps of camelCase, so it never
  // overflows a phone or splits mid-word; and at its own spaces, as words do
  const parts = s.split(/(?<=\S[_/.:])(?=\S)|(?<=[a-z])(?=[A-Z])/);
  const split = parts.length > 1 ? { parts } : {};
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

export function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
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
function parts(iso: string, zone: string): Record<string, string> {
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
