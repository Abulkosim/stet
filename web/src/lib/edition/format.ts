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
  if (s.length <= SHORT_CODE) return { code: true, s, nb: true };
  if (/\s/.test(s)) return { code: true, s }; // long code with spaces wraps at its spaces
  // one long token: allow a break after _ / . : so it never overflows a phone
  const parts = s.split(/(?<=[_/.:])(?=.)/);
  return { code: true, s, parts };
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

/** "Saturday 5 December" from YYYY-MM-DD. Calendar dates are not moved by time zones. */
export function longDate(date: string): string {
  const d = ymd(date);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "5 December" from YYYY-MM-DD. */
export function dayMonth(date: string): string {
  const d = ymd(date);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export function weekday(date: string): string {
  return DAYS[ymd(date).getUTCDay()];
}

/** "5 December" for an instant, in UTC. */
export function dayMonthOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "22:04 UTC". Times are given in UTC everywhere, so a cached page never disagrees with itself. */
export function utcTime(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

/** "The 48 hours to 22:04 UTC" */
export function windowLine(w: { from: string; to: string }): string {
  const hours = Math.round((Date.parse(w.to) - Date.parse(w.from)) / 3_600_000);
  return `The ${plural(hours, 'hour', 'hours')} to ${utcTime(w.to)}`;
}

/** How the story's primary text was read, in words. */
export function evidenceLine(e: 'full' | 'partial' | 'listing'): string {
  if (e === 'full') return 'Read in full';
  if (e === 'partial') return 'Read in part';
  return 'From the listing only, not the full text';
}

/** Version-only titles ("v2.4.5", "ai@6.0.343") read as code. */
export function isVersionTitle(title: string): boolean {
  return /^(?:[\w.-]+@)?v?\d+(?:\.\d+)+(?:[-+][\w.]+)?$/.test(title.trim());
}
