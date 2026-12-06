// When an edition is due (src/schedule.ts) and what the tick does about it (scripts/tick.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.STET_DATA_DIR = mkdtempSync(join(tmpdir(), 'stet-schedule-'))
const sch = await import('../src/schedule.ts')

test('a local time in a zone is the right instant, across zones and a DST change', () => {
  assert.equal(new Date(sch.localToUtc('2026-12-07', '07:00', 'Asia/Tashkent')).toISOString(), '2026-12-07T02:00:00.000Z')
  assert.equal(new Date(sch.localToUtc('2026-12-07', '07:00', 'UTC')).toISOString(), '2026-12-07T07:00:00.000Z')
  assert.equal(new Date(sch.localToUtc('2026-07-01', '07:00', 'Europe/Berlin')).toISOString(), '2026-07-01T05:00:00.000Z')
  assert.equal(new Date(sch.localToUtc('2026-12-07', '07:00', 'Europe/Berlin')).toISOString(), '2026-12-07T06:00:00.000Z')
  assert.equal(new Date(sch.localToUtc('2026-12-07', '00:10', 'America/Los_Angeles')).toISOString(), '2026-12-07T08:10:00.000Z')
})

test('due: from 20 minutes before the reader\'s time, in the reader\'s zone, while that date has no edition', () => {
  const o = { time: '07:00', timezone: 'Asia/Tashkent', published: new Set<string>() }
  assert.deepEqual(sch.decide({ ...o, now: new Date('2026-12-07T01:39:00Z') }), { due: false, date: '2026-12-07', reason: 'not-yet', readyAt: '2026-12-07T02:00:00.000Z' })
  assert.equal(sch.decide({ ...o, now: new Date('2026-12-07T01:40:00Z') }).due, true)
  assert.equal(sch.decide({ ...o, now: new Date('2026-12-07T15:00:00Z') }).due, true, 'late is still due')
  const done = sch.decide({ ...o, now: new Date('2026-12-07T03:00:00Z'), published: new Set(['2026-12-07']) })
  assert.equal(done.due, false)
  assert.equal(done.reason, 'published')
  // the reader's date: 21:00 UTC on the 6th is already the 7th in Tashkent
  assert.equal(sch.decide({ ...o, time: '01:30', now: new Date('2026-12-06T21:00:00Z') }).date, '2026-12-07')
})

test('a failed run is tried again at the next tick at most twice, then given up and recorded', () => {
  const o = { time: '07:00', timezone: 'UTC', published: new Set<string>(), now: new Date('2026-12-07T08:00:00Z') }
  assert.equal(sch.decide({ ...o, attempts: { date: '2026-12-07', n: 2 } }).due, true)
  const out = sch.decide({ ...o, attempts: { date: '2026-12-07', n: 3 } })
  assert.equal(out.due, false)
  assert.equal(out.reason, 'gave-up')
  // attempts of another date do not count
  assert.equal(sch.decide({ ...o, attempts: { date: '2026-12-06', n: 3 } }).due, true)
})

test('the next edition is due at the reader\'s time on the first date without one', () => {
  assert.equal(sch.nextDue(new Date('2026-12-07T03:00:00Z'), '07:00', 'Asia/Tashkent', new Set(['2026-12-07'])), '2026-12-08T02:00:00.000Z')
  assert.equal(sch.nextDue(new Date('2026-12-07T01:00:00Z'), '07:00', 'Asia/Tashkent', new Set(['2026-12-06'])), '2026-12-07T02:00:00.000Z')
})

// ---------- review 2026-12-06 finding 16 ----------
test('finding 16: an edition at 00:10 is due from 23:50 the day before, for the next date, even with today published', () => {
  const o = { time: '00:10', timezone: 'UTC', published: new Set(['2026-12-07']) }
  const d = sch.decide({ ...o, now: new Date('2026-12-07T23:50:00Z') })
  assert.deepEqual(d, { due: true, date: '2026-12-08', reason: 'due', readyAt: '2026-12-08T00:10:00.000Z' })
  assert.equal(sch.decide({ ...o, now: new Date('2026-12-07T23:49:00Z') }).reason, 'published', 'before the lead: today, already published')
  assert.equal(sch.decide({ ...o, now: new Date('2026-12-08T00:05:00Z'), published: new Set(['2026-12-08']) }).reason, 'published')
  assert.equal(sch.nextDue(new Date('2026-12-07T23:55:00Z'), '00:10', 'UTC', new Set(['2026-12-07'])), '2026-12-08T00:10:00.000Z')
  assert.deepEqual(sch.allowedDates(new Date('2026-12-07T23:55:00Z'), 'UTC'), ['2026-12-07', '2026-12-08'])
})

test('finding 16: a time in the spring gap runs at the first instant after it, in every zone; a repeated time at its first occurrence', () => {
  // 2026-03-08 New York: 02:00 EST jumps to 03:00 EDT (07:00Z); 02:30 does not exist
  assert.equal(new Date(sch.localToUtc('2026-03-08', '02:30', 'America/New_York')).toISOString(), '2026-03-08T07:00:00.000Z')
  // 2026-03-29 Berlin: 02:00 CET jumps to 03:00 CEST (01:00Z)
  assert.equal(new Date(sch.localToUtc('2026-03-29', '02:30', 'Europe/Berlin')).toISOString(), '2026-03-29T01:00:00.000Z')
  // the hours around it are ordinary
  assert.equal(new Date(sch.localToUtc('2026-03-08', '03:30', 'America/New_York')).toISOString(), '2026-03-08T07:30:00.000Z')
  assert.equal(new Date(sch.localToUtc('2026-03-08', '01:30', 'America/New_York')).toISOString(), '2026-03-08T06:30:00.000Z')
  // 2026-11-01 New York: 01:30 happens at 05:30Z (EDT) and again at 06:30Z (EST): the first
  assert.equal(new Date(sch.localToUtc('2026-11-01', '01:30', 'America/New_York')).toISOString(), '2026-11-01T05:30:00.000Z')
  // 2026-10-25 Berlin: 02:30 at 00:30Z (CEST) and 01:30Z (CET)
  assert.equal(new Date(sch.localToUtc('2026-10-25', '02:30', 'Europe/Berlin')).toISOString(), '2026-10-25T00:30:00.000Z')
})

// ---------- review 2026-12-06 finding 17 ----------
test('finding 17: the saved attempt count is checked, never added to as text', () => {
  assert.equal(sch.parseTickState({ date: '2026-12-07', n: '1' }), null)
  assert.equal(sch.parseTickState({ date: '07.12.2026', n: 1 }), null)
  assert.equal(sch.parseTickState({ date: '2026-12-07', n: 1.5 }), null)
  assert.equal(sch.parseTickState(null), null)
  assert.deepEqual(sch.parseTickState({ date: '2026-12-07', n: 2, lastExit: 1 }), { date: '2026-12-07', n: 2, lastExit: 1 })
})
