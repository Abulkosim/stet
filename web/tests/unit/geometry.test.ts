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

test('the strike crosses the words at mid lowercase and overshoots both ends a little', () => {
  const fs = 26;
  const line = run(40, 220, 100, fs);
  const g = strikeGeom(line, fs, hand('k'), false);
  assert.ok(g.x0 < 40 && g.x0 > 40 - fs * 0.15, `starts just before the first letter: ${g.x0}`);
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
  // apex on the baseline, legs below it
  const g = caretGeom(x, 30, fs, hand('c'));
  assert.ok(Math.abs(g.ay - 30) < fs * 0.05);
  assert.ok(g.ly > 30 && g.ry > 30);
});

/** The x extent of a path's points (control points included, so an upper bound). */
function extent(d: string): [number, number] {
  const xs: number[] = [];
  let x = 0;
  let y = 0;
  for (const [, cmd, args] of d.matchAll(/([MQcCh])([^MQcCh]*)/g)) {
    const v = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (cmd === 'M') [x, y] = v;
    else if (cmd === 'Q') {
      xs.push(v[0]);
      [x, y] = [v[2], v[3]];
    } else if (cmd === 'c') {
      xs.push(x + v[0], x + v[2]);
      [x, y] = [x + v[4], y + v[5]];
    } else if (cmd === 'h') x += v[0];
    xs.push(x);
  }
  void y;
  return [Math.min(...xs), Math.max(...xs)];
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
  assert.ok(dots.length >= 6, `${dots.length} dots`);
  for (const [x, y] of dots) {
    assert.ok(x > -fs * 0.1 && x < 120 + fs * 0.1);
    assert.ok(y > 30 && y < 30 + fs * 0.35, 'just under the baseline');
  }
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
