// N4: the time field never saves a time the reader did not choose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from '../../src/lib/components/ui/time-field/entry.ts';

test('N4: a field left with a part cleared sends nothing and puts the saved time back', () => {
  // from 07:45: Backspace once (07:04 passes through), twice (the minute is empty), Tab
  assert.deepEqual(settle({ kind: 'incomplete' }, '07:45'), { send: null, restore: true });
  assert.deepEqual(settle({ kind: 'time', hhmm: '09:30' }, '07:45'), { send: '09:30', restore: false });
  assert.deepEqual(settle({ kind: 'time', hhmm: '07:45' }, '07:45'), { send: null, restore: false });
  assert.deepEqual(settle({ kind: 'none' }, '07:45'), { send: null, restore: false });
});
