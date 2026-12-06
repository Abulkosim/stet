// N4, app-6 A1: the time is one text field. It takes a whole time in the ways people type
// one, and nothing else: anything else puts the saved time back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTime, settleTime } from '../../src/lib/settings/time.ts';

test('A1: a whole time, typed as people type it', () => {
  for (const [typed, hhmm] of [['0930', '09:30'], ['9:30', '09:30'], ['09:30', '09:30'], [' 9:30 ', '09:30'], ['930', '09:30'], ['2359', '23:59'], ['0:00', '00:00'], ['7.45', '07:45']])
    assert.equal(readTime(typed), hhmm, typed);
});

test('A1: anything that is not a whole valid time is no time', () => {
  for (const typed of ['', '07:', ':45', '7', '07', '2400', '24:00', '9:60', '12:3', '1:2:3', 'nine', '09:30pm', '-1:00', '0930 1'])
    assert.equal(readTime(typed), null, typed);
});

test('A1: leaving the field: a new whole time is sent once; the same time sends nothing; anything else restores', () => {
  assert.deepEqual(settleTime('09:30', '07:45'), { send: '09:30', restore: false });
  assert.deepEqual(settleTime('0930', '07:45'), { send: '09:30', restore: false });
  assert.deepEqual(settleTime('07:45', '07:45'), { send: null, restore: false });
  assert.deepEqual(settleTime('7:45', '07:45'), { send: null, restore: false, });
  // the minute cleared, the hour cleared, junk: nothing is sent, the saved time comes back
  assert.deepEqual(settleTime('07:', '07:45'), { send: null, restore: true });
  assert.deepEqual(settleTime(':45', '07:45'), { send: null, restore: true });
  assert.deepEqual(settleTime('', '07:45'), { send: null, restore: true });
});

test('app-7 4: a paste is judged whole: "09:30pm" puts the saved time back, and the field cuts nothing short first', async () => {
  const { readFileSync } = await import('node:fs');
  assert.equal(settleTime('09:30pm', '07:45').send, null);
  assert.equal(settleTime('09:30pm', '07:45').restore, true);
  assert.equal(settleTime('09:30 ', '07:45').send, '09:30');
  // a maxlength would cut "09:30pm" to "09:30" before it is judged
  const src = readFileSync(new URL('../../src/lib/components/TimeInput.svelte', import.meta.url), 'utf8');
  assert.ok(!/maxlength/i.test(src.replace(/<!--[\s\S]*?-->|\/\/.*$/gm, '')), 'no maxlength on the field');
});
