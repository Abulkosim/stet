// The editor's marks as geometry. Pure functions: they take measured line boxes
// (in the coordinates of the block that holds the marks) and return SVG paths.
// The DOM side (measuring, observing, drawing) is in dom.ts.

/** A measured piece of text on one line: its box and its baseline. */
export interface Run {
  left: number;
  right: number;
  top: number;
  bottom: number;
  base: number;
}

/** All of an element's text on one line, merged. */
export type Line = Run;

export interface Stroke {
  /** strike: one per struck line; loop: the dele that closes a struck phrase; caret: one per insert; dots: one row per line that stands */
  kind: 'strike' | 'loop' | 'caret' | 'dots';
  d: string;
  width: number;
}

/**
 * The room the marks take, in ems of the text they mark. The layout (app.css) gives the
 * struck and the inserted phrase this much space between them, so the loop and the caret
 * never touch each other or a letter. The walk measures the result.
 */
export const LOOP_REACH = 0.24; // the loop's furthest point right of the last struck letter
export const CARET_AT = 0.29; // the caret's apex, left of the first inserted letter
export const CARET_HALF = 0.15; // half the caret's spread

/** Strike sits this far above the baseline, in ems: through the middle of the lowercase. */
export const STRIKE_RISE = 0.29;

const n = (v: number) => Math.round(v * 100) / 100;

/** A small seeded generator, so each mark keeps its own hand from draw to draw. */
export function hand(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

const jitter = (r: () => number, amount: number) => (r() - 0.5) * amount;

/**
 * Pencil weight for a font size: in proportion to the type, so a mark on the opener
 * relates to its words as a mark on a story does to its own; never hairline, and capped
 * only on display sizes past what any page sets.
 */
export function weight(fs: number): number {
  return n(Math.max(1.25, Math.min(4, fs * 0.068)));
}

/**
 * Groups runs into lines by baseline. Runs on one line share a baseline (code and
 * words sit on the same one); a new line is at least half an em lower.
 */
export function toLines(runs: Run[], fs: number): Line[] {
  const rs = runs
    .filter((r) => r.right - r.left > 0.5 && r.bottom - r.top > 0.5)
    .sort((a, b) => a.base - b.base || a.left - b.left);
  const out: Line[] = [];
  for (const r of rs) {
    const l = out.find((x) => Math.abs(x.base - r.base) < fs * 0.5);
    if (l) {
      l.left = Math.min(l.left, r.left);
      l.right = Math.max(l.right, r.right);
      l.top = Math.min(l.top, r.top);
      l.bottom = Math.max(l.bottom, r.bottom);
    } else out.push({ ...r });
  }
  return out.sort((a, b) => a.base - b.base);
}

export interface StrikeGeom {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  loop: boolean;
}

/**
 * The strike through one line of struck words: slightly rising; it starts on the first
 * struck letter (never in the space before it, where it would read as striking the space)
 * and runs a little past the last.
 */
export function strikeGeom(line: Line, fs: number, r: () => number, last: boolean): StrikeGeom {
  const y = line.base - fs * STRIKE_RISE;
  const x0 = line.left + fs * (r() * 0.03);
  const x1 = line.right + fs * (0.03 + r() * 0.03);
  const y0 = y + fs * (0.035 + r() * 0.03);
  const y1 = y - fs * (0.02 + r() * 0.03);
  const cx = (x0 + x1) / 2 + jitter(r, fs * 0.6);
  const cy = (y0 + y1) / 2 - fs * (0.01 + r() * 0.025);
  return { x0, y0, x1, y1, cx, cy, loop: last };
}

export function strikePath(g: StrikeGeom): string {
  return `M${n(g.x0)} ${n(g.y0)}Q${n(g.cx)} ${n(g.cy)} ${n(g.x1)} ${n(g.y1)}`;
}

/**
 * The dele: the pencil runs on from the end of the strike, doubles back over the last
 * letters in a small loop, and leaves through the line. Drawn as its own stroke, so it
 * follows the strike. It reaches at most LOOP_REACH em past the last letter.
 */
export function loopPath(g: StrikeGeom, fs: number): string {
  // a small hand: a quarter smaller than the first build's, so it stays clear of the
  // punctuation that follows it
  const s = fs * 0.64;
  return (
    `M${n(g.x1)} ${n(g.y1)}` +
    `c${n(0.13 * s)} ${n(-0.02 * s)} ${n(0.24 * s)} ${n(-0.14 * s)} ${n(0.2 * s)} ${n(-0.3 * s)}` +
    `c${n(-0.04 * s)} ${n(-0.17 * s)} ${n(-0.34 * s)} ${n(-0.2 * s)} ${n(-0.41 * s)} ${n(-0.03 * s)}` +
    `c${n(-0.05 * s)} ${n(0.13 * s)} ${n(0.15 * s)} ${n(0.24 * s)} ${n(0.42 * s)} ${n(0.19 * s)}`
  );
}

export interface CaretGeom {
  /** apex, on the baseline */
  ax: number;
  ay: number;
  lx: number;
  ly: number;
  rx: number;
  ry: number;
}

/**
 * Where the caret goes: just before the first inserted letter, in the room the layout
 * keeps for it, whether the insert follows struck words, plain words, or starts a line.
 */
export function caretX(first: Line, fs: number): number {
  return first.left - fs * CARET_AT;
}

/** How far the caret's apex rises above the baseline, in ems: it reads as attached to the first inserted word. */
export const CARET_RISE = 0.17;

/** The caret: at the point of insertion, its apex raised above the baseline, its legs in the descender room. */
export function caretGeom(x: number, base: number, fs: number, r: () => number, spread = fs): CaretGeom {
  const h = fs * 0.34;
  const w = spread * (CARET_HALF - 0.02);
  const ax = x + jitter(r, spread * 0.02);
  const ay = base - fs * (CARET_RISE + jitter(r, 0.03));
  return {
    ax,
    ay,
    lx: ax - w - r() * spread * 0.015,
    ly: ay + h,
    rx: ax + w + r() * spread * 0.02,
    ry: ay + h - fs * (0.02 + r() * 0.03),
  };
}

export function caretPath(g: CaretGeom): string {
  const h = g.ly - g.ay;
  const w = g.ax - g.lx;
  return (
    `M${n(g.lx)} ${n(g.ly)}Q${n(g.lx + w * 0.55)} ${n(g.ay + h * 0.42)} ${n(g.ax)} ${n(g.ay)}` +
    `Q${n(g.ax + w * 0.4)} ${n(g.ay + h * 0.45)} ${n(g.rx)} ${n(g.ry)}`
  );
}

/**
 * Stet dots: a proofreader's row of round pencil dots under words that stand, about
 * six tenths of an em apart and clear of the descenders, so they read as the editor's
 * dots and not as a dotted underline. Each dot is a zero-length stroke with a round cap.
 */
export const DOT_STEP = 0.6;
export function dotsPath(line: Line, fs: number, r: () => number): string {
  const step = fs * DOT_STEP;
  // the row sits within the words, a little in from each end
  const inset = fs * 0.12;
  const width = Math.max(0, line.right - line.left - 2 * inset);
  const gaps = Math.round(width / step);
  const count = gaps + 1;
  const gap = gaps ? width / gaps : 0;
  let d = '';
  for (let i = 0; i < count; i++) {
    const x = (gaps ? line.left + inset + i * gap : (line.left + line.right) / 2) + jitter(r, fs * 0.04);
    const y = line.base + fs * (0.3 + jitter(r, 0.03));
    d += `M${n(x)} ${n(y)}h0.01`;
  }
  return d;
}

export interface Measured {
  /** each struck phrase, its lines in reading order */
  dels: { lines: Line[]; fs: number }[];
  /** each inserted phrase */
  inss: { lines: Line[]; fs: number }[];
  /** each phrase that stands */
  keeps?: { lines: Line[]; fs: number }[];
  /** the screen's left edge, in the block's coordinates: a caret hanging in the gutter stays right of it */
  minX?: number;
}

/**
 * Plans every stroke for one block: one strike per line of struck words and one loop
 * after the last; one caret per inserted phrase; a row of dots under each line that
 * stands. Nothing in the margin.
 */
export function plan(m: Measured, key: string): Stroke[] {
  const r = hand(key);
  const out: Stroke[] = [];
  for (const del of m.dels) {
    del.lines.forEach((line, i) => {
      const g = strikeGeom(line, del.fs, r, i === del.lines.length - 1);
      out.push({ kind: 'strike', d: strikePath(g), width: weight(del.fs) });
      if (g.loop) out.push({ kind: 'loop', d: loopPath(g, del.fs), width: weight(del.fs) });
    });
  }
  for (const ins of m.inss) {
    const first = ins.lines[0];
    if (!first) continue;
    // An insert that starts a line hangs its caret in the gutter. At a large text size the
    // gutter is narrower than the caret: the caret is drawn narrower (as tall), so it stays
    // on the screen and clear of the first letter.
    const room = m.minX === undefined ? Infinity : first.left - m.minX;
    const spread = Math.min(ins.fs, room / (CARET_AT + CARET_HALF + 0.04));
    const g = caretGeom(first.left - spread * CARET_AT, first.base, ins.fs, r, spread);
    out.push({ kind: 'caret', d: caretPath(g), width: weight(ins.fs) });
  }
  for (const keep of m.keeps ?? []) {
    for (const line of keep.lines) out.push({ kind: 'dots', d: dotsPath(line, keep.fs, r), width: Math.max(2.4, keep.fs * 0.13) });
  }
  return out;
}
