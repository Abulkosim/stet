import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toLines, strikeGeom, caretX, caretGeom, plan, hand, weight, STRIKE_RISE, type Run } from '../../src/lib/marks/geometry.ts';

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

test('the caret sits in the gap after struck words, or before the first new letter', () => {
  const fs = 20;
  const del = run(10, 100, 30, fs);
  const ins = run(108, 200, 30, fs);
  const x = caretX(ins, del, fs);
  assert.ok(x > 100 && x < 108 + fs * 0.05, `in the gap: ${x}`);
  // the new words start the next line: caret at their first letter
  const insNext = run(0, 80, 58, fs);
  assert.ok(Math.abs(caretX(insNext, del, fs) - 0) < fs * 0.1);
  // no struck words: in the word space before the insert
  const lone = caretX(ins, null, fs);
  assert.ok(lone < 108 && lone > 108 - fs * 0.2, `${lone}`);
  // apex on the baseline, legs below it
  const g = caretGeom(x, 30, fs, hand('c'));
  assert.ok(Math.abs(g.ay - 30) < fs * 0.05);
  assert.ok(g.ly > 30 && g.ry > 30);
});

test('one gesture per change: a strike per struck line (loop on the last), one caret, nothing else', () => {
  const fs = 21;
  const strokes = plan(
    {
      dels: [{ fs, lines: [run(200, 300, 30, fs), run(0, 90, 58, fs)] }],
      inss: [{ fs, lines: [run(100, 200, 58, fs)], after: 0 }],
    },
    'story',
  );
  assert.deepEqual(strokes.map((s) => s.kind), ['strike', 'strike', 'caret']);
  assert.ok(!strokes[0].d.includes('c'), 'first strike has no loop');
  assert.ok(strokes[1].d.includes('c'), 'the last strike ends in the dele loop');
  for (const s of strokes) assert.doesNotMatch(s.d, /NaN|undefined/);
});

test('marks keep their hand from draw to draw, and differ between blocks', () => {
  const m = { dels: [{ fs: 20, lines: [run(0, 100, 30)] }], inss: [] };
  assert.equal(plan(m, 'a')[0].d, plan(m, 'a')[0].d);
  assert.notEqual(plan(m, 'a')[0].d, plan(m, 'b')[0].d);
});

test('pencil weight stays between hairline and marker', () => {
  assert.equal(weight(10), 1.25);
  assert.equal(weight(80), 2.1);
  assert.ok(weight(26) > 1.25 && weight(26) < 2.1);
});

test('an insert with nothing measured draws nothing', () => {
  assert.deepEqual(plan({ dels: [], inss: [{ fs: 20, lines: [], after: null }] }, 'x'), []);
});
