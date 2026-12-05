// The editor's marks in the page. Each block that carries marks ([data-marks]) holds an
// empty <svg class="marks"> rendered by the server; this module measures the words the
// marks point at, per line, and fills the svg. Text never moves: the svg is absolutely
// positioned and takes no space. Redraws come from a ResizeObserver (width, text size,
// wrapping) and from font loading; there are no scroll listeners.
//
// Without JavaScript, or before the first draw, CSS shows a line-through and a caret
// (see app.css). The first draw sets data-drawn on the block, which switches the CSS
// marks off in the same frame the pencil marks appear.

import { plan, toLines, type Line, type Run, type Stroke } from './geometry.ts';

const NS = 'http://www.w3.org/2000/svg';

interface Host {
  svg: SVGSVGElement;
  key: string;
  animate: boolean;
  size: string;
}

const hosts = new Map<HTMLElement, Host>();
const ascents = new Map<string, number>();
let ro: ResizeObserver | null = null;
let probe: { box: HTMLDivElement; span: HTMLSpanElement; foot: HTMLSpanElement } | null = null;

/** Distance from the top of an inline box to its baseline, for this element's font. */
function ascent(el: Element): { asc: number; fs: number } {
  const cs = getComputedStyle(el);
  const fs = parseFloat(cs.fontSize);
  const key = `${cs.fontStyle}|${cs.fontWeight}|${cs.fontSize}|${cs.fontFamily}|${cs.fontStretch}`;
  let asc = ascents.get(key);
  if (asc === undefined) {
    if (!probe) {
      const box = document.createElement('div');
      box.setAttribute('aria-hidden', 'true');
      box.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;contain:layout style;white-space:nowrap';
      const span = document.createElement('span');
      const foot = document.createElement('span');
      foot.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      span.append('x', foot);
      box.append(span);
      document.body.append(box);
      probe = { box, span, foot };
    }
    const s = probe.span.style;
    s.fontStyle = cs.fontStyle;
    s.fontWeight = cs.fontWeight;
    s.fontSize = cs.fontSize;
    s.fontFamily = cs.fontFamily;
    s.fontStretch = cs.fontStretch;
    asc = probe.foot.getBoundingClientRect().top - probe.span.getBoundingClientRect().top;
    ascents.set(key, asc);
  }
  return { asc, fs };
}

const range = () => document.createRange();

/** The element's own text, per line fragment, with baselines; skips screen-reader-only text. */
export function runsOf(el: Element, o: DOMRect): Run[] {
  const out: Run[] = [];
  const rg = range();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
    const parent = t.parentElement;
    if (!parent || parent.closest('.vh')) continue;
    const a = t.data.search(/\S/);
    if (a < 0) continue;
    const b = t.data.length - (/\s*$/.exec(t.data)?.[0].length ?? 0);
    rg.setStart(t, a);
    rg.setEnd(t, b);
    const { asc } = ascent(parent);
    for (const r of rg.getClientRects()) {
      out.push({ left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top, base: r.top - o.top + asc });
    }
  }
  return out;
}

function linesOf(el: Element, o: DOMRect): { lines: Line[]; fs: number } {
  const fs = parseFloat(getComputedStyle(el).fontSize);
  return { lines: toLines(runsOf(el, o), fs), fs };
}

/** Measures one block: its struck and inserted phrases, in document order. */
export function measure(host: HTMLElement) {
  const o = host.getBoundingClientRect();
  const marked = [...host.querySelectorAll<HTMLElement>('del[data-mark], ins[data-mark]')];
  const dels: { lines: Line[]; fs: number }[] = [];
  const inss: { lines: Line[]; fs: number; after: number | null }[] = [];
  let lastDel: number | null = null;
  for (const el of marked) {
    if (el.tagName === 'DEL') {
      dels.push(linesOf(el, o));
      lastDel = dels.length - 1;
    } else {
      inss.push({ ...linesOf(el, o), after: lastDel });
      lastDel = null;
    }
  }
  return { o, m: { dels, inss } };
}

function render(svg: SVGSVGElement, strokes: Stroke[], animate: boolean) {
  const paths = strokes.map((s, i) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', s.d);
    p.setAttribute('stroke-width', String(s.width));
    p.setAttribute('class', s.kind);
    if (animate) {
      p.setAttribute('pathLength', '1');
      p.classList.add('draw');
      // strikes first, then the caret
      p.style.animationDelay = `${s.kind === 'caret' ? 300 : i * 120}ms`;
    }
    return p;
  });
  svg.replaceChildren(...paths);
}

export function draw(host: HTMLElement, animate = false): Stroke[] {
  const h = hosts.get(host);
  const svg = h?.svg ?? host.querySelector<SVGSVGElement>(':scope > svg.marks');
  if (!svg) return [];
  const { o, m } = measure(host);
  const strokes = plan(m, h?.key ?? host.id ?? '');
  svg.setAttribute('width', String(Math.round(o.width)));
  svg.setAttribute('height', String(Math.round(o.height)));
  render(svg, strokes, animate);
  host.setAttribute('data-drawn', '');
  if (h) h.size = `${Math.round(o.width)}x${Math.round(o.height)}`;
  return strokes;
}

function redrawAll() {
  for (const host of hosts.keys()) draw(host);
}

function observer(): ResizeObserver {
  if (ro) return ro;
  ro = new ResizeObserver((entries) => {
    // ResizeObserver runs after layout and before paint, so marks land in the same frame
    for (const e of entries) {
      const host = e.target as HTMLElement;
      const h = hosts.get(host);
      if (!h) continue;
      const box = e.borderBoxSize[0];
      const size = `${Math.round(box.inlineSize)}x${Math.round(box.blockSize)}`;
      if (size === h.size) continue;
      const first = !host.hasAttribute('data-drawn');
      draw(host, first && h.animate);
    }
  });
  document.fonts?.addEventListener('loadingdone', redrawAll);
  return ro;
}

/** Starts drawing marks in a block and keeps them on their words. Returns a stop function. */
export function observe(host: HTMLElement, opts: { key?: string; animate?: boolean } = {}): () => void {
  const svg = host.querySelector<SVGSVGElement>(':scope > svg.marks');
  if (!svg) return () => {};
  hosts.set(host, { svg, key: opts.key ?? host.id ?? '', animate: !!opts.animate, size: '' });
  observer().observe(host);
  return () => {
    hosts.delete(host);
    ro?.unobserve(host);
  };
}
