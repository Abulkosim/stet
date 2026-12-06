// The editor's marks in the page. Each block that carries marks ([data-marks="<key>"])
// holds an empty <svg class="marks"> rendered by the server; this module measures the
// words the marks point at, per line, and fills the svg. Text never moves: the svg is
// absolutely positioned and takes no space.
//
// This code runs as a classic script inlined at the end of the page (see boot.ts and
// hooks.server.ts), so the marks are drawn before the first paint: the first painted
// state is final. The one exception is the opener on a reader's first look at an
// edition, which is painted empty and drawn by the pencil (see `drawOn`). The app's
// components reach the same engine through `window.__stetMarks`.
//
// Redraws come from a ResizeObserver (width, text size, wrapping) and from font
// loading; there are no scroll listeners. Without JavaScript, CSS shows a printed
// strike and caret instead (see app.css).

import { plan, toLines, type Line, type Run, type Stroke } from './geometry.ts';

const NS = 'http://www.w3.org/2000/svg';

interface Host {
  svg: SVGSVGElement;
  key: string;
  size: string;
  sig: string;
}

export interface Engine {
  observe(host: HTMLElement): () => void;
  draw(host: HTMLElement): Stroke[];
  redrawAll(): void;
}

const hosts = new Map<HTMLElement, Host>();
const ascents = new Map<string, number>();
let ro: ResizeObserver | null = null;
let probe: { span: HTMLSpanElement; foot: HTMLSpanElement } | null = null;

/** Distance from the top of an inline box to its baseline, for this element's font. */
function ascent(el: Element): number {
  const cs = getComputedStyle(el);
  const key = `${cs.fontStyle}|${cs.fontWeight}|${cs.fontSize}|${cs.fontFamily}|${cs.fontStretch}|${document.fonts?.status}`;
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
      probe = { span, foot };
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
  return asc;
}

/** The element's own text, per line fragment, with baselines; skips screen-reader-only text. */
export function runsOf(el: Element, o: DOMRect): Run[] {
  const out: Run[] = [];
  const rg = document.createRange();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
    const parent = t.parentElement;
    if (!parent || parent.closest('.vh')) continue;
    const a = t.data.search(/\S/);
    if (a < 0) continue;
    const b = t.data.length - (/\s*$/.exec(t.data)?.[0].length ?? 0);
    rg.setStart(t, a);
    rg.setEnd(t, b);
    const asc = ascent(parent);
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

/** Measures one block: its struck, inserted and standing phrases, in document order. */
export function measure(host: HTMLElement) {
  const o = host.getBoundingClientRect();
  const dels: { lines: Line[]; fs: number }[] = [];
  const inss: { lines: Line[]; fs: number }[] = [];
  const keeps: { lines: Line[]; fs: number }[] = [];
  for (const el of host.querySelectorAll<HTMLElement>('[data-mark]')) {
    const m = el.dataset.mark;
    if (m === 'strike') dels.push(linesOf(el, o));
    else if (m === 'caret') inss.push(linesOf(el, o));
    else if (m === 'stet') keeps.push(linesOf(el, o));
  }
  return { o, m: { dels, inss, keeps } };
}

// strike, then its loop, then the caret: about half a second in all
const TIMING: Record<Stroke['kind'], [number, number]> = { strike: [0, 260], loop: [230, 190], caret: [390, 170], dots: [0, 260] };

function render(svg: SVGSVGElement, strokes: Stroke[], animate: boolean) {
  const old = [...svg.children] as SVGPathElement[];
  if (!animate && old.length === strokes.length && old.every((p, i) => p.classList.contains(strokes[i].kind))) {
    // same marks, new places: move them without restarting a drawing in progress
    strokes.forEach((s, i) => {
      old[i].setAttribute('d', s.d);
      old[i].setAttribute('stroke-width', String(s.width));
    });
    return;
  }
  const paths = strokes.map((s) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', s.d);
    p.setAttribute('stroke-width', String(s.width));
    p.setAttribute('class', s.kind);
    if (animate) {
      p.setAttribute('pathLength', '1');
      p.classList.add('draw');
      p.style.animationDelay = `${TIMING[s.kind][0]}ms`;
      p.style.animationDuration = `${TIMING[s.kind][1]}ms`;
    }
    return p;
  });
  svg.replaceChildren(...paths);
}

/** The opener draws once per edition per device, and only where motion is welcome. */
function drawOn(host: HTMLElement): boolean {
  const id = host.dataset.drawOn;
  if (!id) return false;
  try {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    if (localStorage.getItem('stet:drawn') === id) return false;
    localStorage.setItem('stet:drawn', id);
    return true;
  } catch {
    return false;
  }
}

export function draw(host: HTMLElement, animate = false): Stroke[] {
  const h = hosts.get(host);
  const svg = h?.svg ?? host.querySelector<SVGSVGElement>(':scope > svg.marks');
  if (!svg) return [];
  const { o, m } = measure(host);
  const strokes = plan(m, h?.key ?? host.dataset.marks ?? host.id ?? '');
  const sig = strokes.map((s) => s.d).join('|');
  const size = `${Math.round(o.width)}x${Math.round(o.height)}`;
  if (h && h.sig === sig && h.size === size && host.hasAttribute('data-drawn')) return strokes;
  svg.setAttribute('width', String(Math.round(o.width)));
  svg.setAttribute('height', String(Math.round(o.height)));
  render(svg, strokes, animate);
  host.setAttribute('data-drawn', '');
  if (h) {
    h.size = size;
    h.sig = sig;
  }
  return strokes;
}

export function redrawAll() {
  for (const host of hosts.keys()) {
    if (host.isConnected) draw(host);
  }
}

function observer(): ResizeObserver {
  if (ro) return ro;
  ro = new ResizeObserver((entries) => {
    // ResizeObserver runs after layout and before paint, so marks land in the same frame
    for (const e of entries) {
      const host = e.target as HTMLElement;
      if (hosts.has(host)) draw(host);
    }
  });
  document.fonts?.addEventListener('loadingdone', redrawAll);
  return ro;
}

/** Draws the marks in a block now and keeps them on their words. Returns a stop function. */
export function observe(host: HTMLElement): () => void {
  const stop = () => {
    hosts.delete(host);
    ro?.unobserve(host);
  };
  if (hosts.has(host)) return stop;
  const svg = host.querySelector<SVGSVGElement>(':scope > svg.marks');
  if (!svg) return () => {};
  hosts.set(host, { svg, key: host.dataset.marks || host.id || '', size: '', sig: '' });
  draw(host, drawOn(host));
  observer().observe(host);
  return stop;
}

/**
 * Until the faces have loaded, checks the marks once per frame, before the frame is
 * painted: a face that arrives in its short block period changes the words' widths,
 * and the marks follow in the same frame. Stops when the fonts are settled.
 */
function settle(until: number) {
  const tick = () => {
    redrawAll();
    if (document.fonts?.status !== 'loaded' && performance.now() < until) requestAnimationFrame(tick);
    else requestAnimationFrame(redrawAll);
  };
  requestAnimationFrame(tick);
}

export function install(): Engine {
  const w = window as unknown as { __stetMarks?: Engine };
  if (w.__stetMarks) return w.__stetMarks;
  const engine: Engine = { observe, draw: (h) => draw(h), redrawAll };
  w.__stetMarks = engine;
  for (const host of document.querySelectorAll<HTMLElement>('[data-marks]')) observe(host);
  settle(performance.now() + 3000);
  return engine;
}
