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
  kind: 'strike' | 'caret';
  d: string;
  width: number;
}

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

/** Pencil weight for a font size: heavier on large type, never hairline. */
export function weight(fs: number): number {
  return n(Math.max(1.25, Math.min(2.1, fs * 0.068)));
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

/** The strike through one line of struck words: slightly rising, overshooting both ends. */
export function strikeGeom(line: Line, fs: number, r: () => number, last: boolean): StrikeGeom {
  const y = line.base - fs * STRIKE_RISE;
  const x0 = line.left - fs * (0.08 + r() * 0.05);
  const x1 = line.right + fs * (0.05 + r() * 0.04);
  const y0 = y + fs * (0.035 + r() * 0.03);
  const y1 = y - fs * (0.02 + r() * 0.03);
  const cx = (x0 + x1) / 2 + jitter(r, fs * 0.6);
  const cy = (y0 + y1) / 2 - fs * (0.01 + r() * 0.025);
  return { x0, y0, x1, y1, cx, cy, loop: last };
}

export function strikePath(g: StrikeGeom, fs: number): string {
  let d = `M${n(g.x0)} ${n(g.y0)}Q${n(g.cx)} ${n(g.cy)} ${n(g.x1)} ${n(g.y1)}`;
  if (g.loop) {
    // the dele: the pencil runs on, doubles back over the last letters in a loop, and leaves through the line
    const s = fs;
    d +=
      `c${n(0.14 * s)} ${n(-0.02 * s)} ${n(0.26 * s)} ${n(-0.14 * s)} ${n(0.22 * s)} ${n(-0.3 * s)}` +
      `c${n(-0.04 * s)} ${n(-0.17 * s)} ${n(-0.36 * s)} ${n(-0.2 * s)} ${n(-0.43 * s)} ${n(-0.03 * s)}` +
      `c${n(-0.05 * s)} ${n(0.13 * s)} ${n(0.16 * s)} ${n(0.24 * s)} ${n(0.45 * s)} ${n(0.19 * s)}`;
  }
  return d;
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
 * Where the caret goes. After struck words on the same line: in the gap between them
 * and the new words. Otherwise just before the first new letter, in the word space.
 */
export function caretX(first: Line, before: Line | null, fs: number): number {
  if (before && Math.abs(before.base - first.base) < fs * 0.5 && before.right <= first.left + 1) {
    return (before.right + first.left) / 2 + fs * 0.03;
  }
  return first.left - fs * (before ? 0.04 : 0.13);
}

/** The caret: under the line at the point of insertion, its apex on the baseline. */
export function caretGeom(x: number, base: number, fs: number, r: () => number): CaretGeom {
  const h = fs * 0.34;
  const w = fs * 0.15;
  const ax = x + jitter(r, fs * 0.03);
  const ay = base - fs * 0.02;
  return {
    ax,
    ay,
    lx: ax - w - r() * fs * 0.02,
    ly: ay + h,
    rx: ax + w + r() * fs * 0.03,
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

export interface Measured {
  /** each struck phrase, its lines in reading order */
  dels: { lines: Line[]; fs: number }[];
  /** each inserted phrase with the struck phrase right before it, if any */
  inss: { lines: Line[]; fs: number; after: number | null }[];
}

/**
 * Plans every stroke for one block: one strike per line of struck words, the last
 * ending in the dele loop; one caret per inserted phrase. Nothing in the margin.
 */
export function plan(m: Measured, key: string): Stroke[] {
  const r = hand(key);
  const out: Stroke[] = [];
  for (const del of m.dels) {
    del.lines.forEach((line, i) => {
      const g = strikeGeom(line, del.fs, r, i === del.lines.length - 1);
      out.push({ kind: 'strike', d: strikePath(g, del.fs), width: weight(del.fs) });
    });
  }
  for (const ins of m.inss) {
    const first = ins.lines[0];
    if (!first) continue;
    const before = ins.after == null ? null : (m.dels[ins.after]?.lines.at(-1) ?? null);
    const g = caretGeom(caretX(first, before, ins.fs), first.base, ins.fs, r);
    out.push({ kind: 'caret', d: caretPath(g), width: weight(ins.fs) });
  }
  return out;
}
