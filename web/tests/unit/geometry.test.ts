import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toLines, strikeGeom, caretX, caretGeom, plan, hand, weight, STRIKE_RISE, LOOP_REACH, CARET_AT, CARET_HALF, type Run } from '../../src/lib/marks/geometry.ts';

const run = (left: number, right: number, base: number, fs = 20): Run => ({ left, right, top: base - fs * 0.9, bottom: base + fs * 0.3, base });

test('runs on one baseline merge into a line; a wrapped phrase gives one line per row', () => {
  const lines = toLines([run(200, 260, 30), run(10, 120, 58), run(260, 300, 30), run(120, 150, 58.4)], 20);
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[0].left, lines[0].right], [200, 300]);
  assert.deepEqual([lines[1].left, lines[1].right], [10, 150]);
  // empty rects (collapsed spaces) are ignored
  assert.equal(toLines([run(5, 5.2, 30)], 20).length, 0);
});

test('code on the same line shares the baseline and joins the line', () => {
  const words: Run = run(0, 80, 30);
  const code: Run = { left: 84, right: 160, top: 14, bottom: 34, base: 30.2 };
  assert.equal(toLines([words, code], 20).length, 1);
});

test('the strike crosses the words at mid lowercase, starts at the first struck letter and runs just past the last', () => {
  const fs = 26;
  const line = run(40, 220, 100, fs);
  for (const key of ['k', 'l', 'm', 'n', 'o', 'p']) {
    const g = strikeGeom(line, fs, hand(key), false);
    // review N8: not in the word space before it, where it reads as striking the space
    assert.ok(g.x0 >= 40 - fs * 0.02 && g.x0 <= 40 + fs * 0.04, `${key}: starts at the first struck letter: ${(g.x0 - 40) / fs} em`);
  }
  const g = strikeGeom(line, fs, hand('k'), false);
  assert.ok(g.x1 > 220 && g.x1 < 220 + fs * 0.1, `ends just after the last: ${g.x1}`);
  const mid = 100 - fs * STRIKE_RISE;
  for (const y of [g.y0, g.y1]) assert.ok(Math.abs(y - mid) < fs * 0.07, `near mid lowercase: ${y} vs ${mid}`);
  assert.ok(g.y0 > line.top && g.y1 < line.bottom);
});

test('the caret sits just before the first new letter, wherever the insert starts', () => {
  const fs = 20;
  const ins = run(108, 200, 30, fs);
  const x = caretX(ins, fs);
  assert.ok(Math.abs(x - (108 - fs * CARET_AT)) < 0.01, `${x}`);
  // raised so it reads as attached to the first inserted word: the apex well above the
  // baseline, the legs ending in the descender room, not on the line below
  for (const key of ['c', 'd', 'e', 'f']) {
    const g = caretGeom(x, 30, fs, hand(key));
    assert.ok(g.ay <= 30 - fs * 0.12 && g.ay >= 30 - fs * 0.24, `${key}: apex ${(30 - g.ay) / fs} em above the baseline`);
    assert.ok(g.ly > 30 && g.ry > 30 && Math.max(g.ly, g.ry) <= 30 + fs * 0.25, `${key}: legs end ${(Math.max(g.ly, g.ry) - 30) / fs} em below the baseline`);
  }
});

/** The x extent of a path's points (control points included, so an upper bound). */
function extent(d: string, axis: 'x' | 'y' = 'x'): [number, number] {
  const xs: number[] = [];
  const ys: number[] = [];
  let x = 0;
  let y = 0;
  for (const [, cmd, args] of d.matchAll(/([MQcCh])([^MQcCh]*)/g)) {
    const v = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (cmd === 'M') [x, y] = v;
    else if (cmd === 'Q') {
      xs.push(v[0]);
      ys.push(v[1]);
      [x, y] = [v[2], v[3]];
    } else if (cmd === 'c') {
      xs.push(x + v[0], x + v[2]);
      ys.push(y + v[1], y + v[3]);
      [x, y] = [x + v[4], y + v[5]];
    } else if (cmd === 'h') x += v[0];
    xs.push(x);
    ys.push(y);
  }
  const a = axis === 'x' ? xs : ys;
  return [Math.min(...a), Math.max(...a)];
}

test('the loop and the caret fit the room the layout keeps between the two phrases', () => {
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
    for (const fs of [17, 21, 26, 32, 52]) {
      const del = run(10, 100, 30, fs);
      const ins = run(200, 300, 30, fs);
      const strokes = plan({ dels: [{ fs, lines: [del] }], inss: [{ fs, lines: [ins] }] }, key);
      const loop = strokes.find((s) => s.kind === 'loop')!;
      const caret = strokes.find((s) => s.kind === 'caret')!;
      const [, loopRight] = extent(loop.d);
      const [caretLeft, caretRight] = extent(caret.d);
      assert.ok(loopRight - del.right <= fs * LOOP_REACH, `${key} ${fs}: loop reaches ${(loopRight - del.right) / fs} em`);
      assert.ok(ins.left - caretRight >= fs * 0.08, `${key} ${fs}: caret ${(ins.left - caretRight) / fs} em from the insert`);
      assert.ok(ins.left - caretLeft <= fs * (CARET_AT + CARET_HALF + 0.02), `${key} ${fs}: caret spreads ${(ins.left - caretLeft) / fs} em`);
    }
  }
});

test('the closing loop is a small hand: about a quarter smaller than the first build drew it', () => {
  // the first build's loop spanned about 0.42 em each way; a quarter less is about 0.32
  for (const key of ['a', 'b', 'c', 'd']) {
    for (const fs of [17, 21, 26, 36]) {
      const strokes = plan({ dels: [{ fs, lines: [run(10, 100, 30, fs)] }], inss: [] }, key);
      const loop = strokes.find((s) => s.kind === 'loop')!;
      const [x0, x1] = extent(loop.d, 'x');
      const [y0, y1] = extent(loop.d, 'y');
      assert.ok((x1 - x0) / fs <= 0.33 && (y1 - y0) / fs <= 0.33, `${key} ${fs}: loop ${((x1 - x0) / fs).toFixed(2)} x ${((y1 - y0) / fs).toFixed(2)} em`);
    }
  }
});

test('one gesture per change: a strike per struck line, one loop at the end, one caret', () => {
  const fs = 21;
  const strokes = plan(
    {
      dels: [{ fs, lines: [run(200, 300, 30, fs), run(0, 90, 58, fs)] }],
      inss: [{ fs, lines: [run(100, 200, 58, fs)] }],
    },
    'story',
  );
  assert.deepEqual(strokes.map((s) => s.kind), ['strike', 'strike', 'loop', 'caret']);
  for (const s of strokes) assert.doesNotMatch(s.d, /NaN|undefined/);
});

test('words that stand get a row of dots under each line, and nothing else', () => {
  const fs = 20;
  const strokes = plan({ dels: [], inss: [], keeps: [{ fs, lines: [run(0, 120, 30, fs), run(0, 40, 58, fs)] }] }, 'k');
  assert.deepEqual(strokes.map((s) => s.kind), ['dots', 'dots']);
  const dots = [...strokes[0].d.matchAll(/M([\d.-]+) ([\d.-]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  // a proofreader's dots under the words: round, spaced, clear of the descenders; not a
  // dotted underline (review, pencil precision)
  assert.ok(dots.length >= 3, `${dots.length} dots`);
  for (const [x, y] of dots) {
    assert.ok(x > -fs * 0.1 && x < 120 + fs * 0.1);
    assert.ok(y >= 30 + fs * 0.2 && y < 30 + fs * 0.45, `under the words: ${(y - 30) / fs} em below the baseline`);
  }
  const xs = dots.map(([x]) => x).sort((a, b) => a - b);
  for (let i = 1; i < xs.length; i++) assert.ok((xs[i] - xs[i - 1]) / fs >= 0.45 && (xs[i] - xs[i - 1]) / fs <= 0.85, `spaced: ${((xs[i] - xs[i - 1]) / fs).toFixed(2)} em apart`);
  assert.ok(strokes[0].width / fs >= 0.1, `round dots, not specks: ${(strokes[0].width / fs).toFixed(3)} em`);
});

test('marks keep their hand from draw to draw, and differ between blocks', () => {
  const m = { dels: [{ fs: 20, lines: [run(0, 100, 30)] }], inss: [] };
  assert.equal(plan(m, 'a')[0].d, plan(m, 'a')[0].d);
  assert.notEqual(plan(m, 'a')[0].d, plan(m, 'b')[0].d);
});

test('pencil weight stays between hairline and marker', () => {
  assert.equal(weight(10), 1.25);
  assert.equal(weight(80), 4);
  assert.ok(weight(26) > 1.25 && weight(26) < 2.1);
  // the opener's mark relates to its words as a story's does to its own
  assert.ok(Math.abs(weight(36) / 36 - weight(26) / 26) < 0.002);
  assert.ok(Math.abs(weight(52) / 52 - weight(26) / 26) < 0.002);
});

test('an insert with nothing measured draws nothing', () => {
  assert.deepEqual(plan({ dels: [], inss: [{ fs: 20, lines: [] }] }, 'x'), []);
});

test('a caret that hangs in the gutter stays on the screen, at any text size', () => {
  for (const fs of [24, 48, 72]) {
    const strokes = plan({ dels: [], inss: [{ fs, lines: [run(0, 100, fs * 2, fs)] }], minX: -24 + 2 }, 'gutter');
    const [min, max] = extent(strokes[0].d, 'x');
    assert.ok(min >= -22, `fs ${fs}: caret reaches ${min.toFixed(1)}, the screen edge is at -24`);
    assert.ok(max <= 0, `fs ${fs}: caret stays left of the first letter (${max.toFixed(1)})`);
  }
});
