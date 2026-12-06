// When an edition is due. The reader sets a time and a zone (data/settings.json over
// config/edition.json); the edition should be ready by then, so a run starts from 20 minutes
// before it, and only while that local date has no edition. A failed run is tried again at the
// next tick, at most twice; then the tick gives up for that date and says so in status.json.
import { localDate } from './config.ts'

export const LEAD_MINUTES = 20
export const MAX_ATTEMPTS = 3 // the first run and two retries

/** How far a zone is ahead of UTC at an instant, in ms. */
export function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(instant))
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  )
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
  return asUtc - Math.floor(instant / 1000) * 1000
}

/**
 * The instant (ms) at which a local date and "HH:MM" happen in a zone. On a day the clocks move:
 * a time that does not exist (it falls in the spring gap) is the first instant after the gap; a
 * time that happens twice (the autumn fold) is its first occurrence.
 */
export function localToUtc(date: string, hhmm: string, timeZone: string): number {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = hhmm.split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, hh, mm)
  // the zone's offset a day before and a day after: on an ordinary day they agree
  const before = zoneOffsetMs(wall - 86400e3, timeZone)
  const after = zoneOffsetMs(wall + 86400e3, timeZone)
  const reads = (t: number) => t + zoneOffsetMs(t, timeZone) === wall
  const hits = [wall - before, wall - after].filter(reads).sort((a, b) => a - b)
  if (hits.length) return hits[0]
  // in the gap: the first instant whose offset is the later one, found by halving to the minute
  let lo = wall - before - 86400e3
  let hi = wall - before + 86400e3
  if (zoneOffsetMs(lo, timeZone) === after) return wall - after // not a gap after all
  while (hi - lo > 60e3) {
    const mid = lo + Math.floor((hi - lo) / 120e3) * 60e3
    if (zoneOffsetMs(mid, timeZone) === after) hi = mid
    else lo = mid
  }
  return hi
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10)

export interface Decision {
  due: boolean
  date: string // the edition date the tick is about: today's local date, or tomorrow's once its lead began
  reason: 'due' | 'not-yet' | 'published' | 'gave-up'
  readyAt: string // when that date's edition should be ready, ISO
}

/**
 * Which edition the tick is about, and whether to run it. The date is not the tick's own local
 * date: an edition at 00:10 is due from 23:50 the day before, for the next day's date.
 */
export function decide(o: { now: Date; time: string; timezone: string; published: Set<string>; attempts?: { date: string; n: number } | null }): Decision {
  const today = localDate(o.now, o.timezone)
  const tomorrow = addDays(today, 1)
  const leadStarted = (date: string) => o.now.getTime() >= localToUtc(date, o.time, o.timezone) - LEAD_MINUTES * 60e3
  const date = leadStarted(tomorrow) ? tomorrow : today
  const ready = localToUtc(date, o.time, o.timezone)
  const readyAt = new Date(ready).toISOString()
  if (o.published.has(date)) return { due: false, date, reason: 'published', readyAt }
  if (!leadStarted(date)) return { due: false, date, reason: 'not-yet', readyAt }
  if (o.attempts && o.attempts.date === date && o.attempts.n >= MAX_ATTEMPTS) return { due: false, date, reason: 'gave-up', readyAt }
  return { due: true, date, reason: 'due', readyAt }
}

/**
 * The edition dates a run started at `now` may be for: its local date, and the next one only once
 * that edition's lead has begun (at noon, tomorrow's 07:00 edition is not yet a date to run).
 */
export function allowedDates(now: Date, timezone: string, time = '00:00'): string[] {
  const today = localDate(now, timezone)
  const tomorrow = addDays(today, 1)
  return now.getTime() >= localToUtc(tomorrow, time, timezone) - LEAD_MINUTES * 60e3 ? [today, tomorrow] : [today]
}

export type TickState = { date: string; n: number; lastExit?: number }

/** The tick's saved attempts, or null when absent or not what it should be (never trusted as is). */
export function parseTickState(raw: unknown): TickState | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return null
  if (typeof r.n !== 'number' || !Number.isInteger(r.n) || r.n < 0 || r.n > 100) return null
  if (r.lastExit !== undefined && (typeof r.lastExit !== 'number' || !Number.isInteger(r.lastExit))) return null
  return { date: r.date, n: r.n, ...(r.lastExit !== undefined ? { lastExit: r.lastExit as number } : {}) }
}

/**
 * When the next edition is due: the reader's time on the first local date from the tick's date
 * that has no edition and was not given up. A given-up date is skipped by the edition's own local
 * calendar (never by adding 24 hours, which on a day the clocks move can land on the same date).
 */
export function nextDue(now: Date, time: string, timezone: string, published: Set<string>, gaveUp?: string): string {
  const skip = new Set(published)
  if (gaveUp) skip.add(gaveUp)
  let date = decide({ now, time, timezone, published }).date
  for (let i = 0; i < 4 && skip.has(date); i++) date = addDays(date, 1)
  return new Date(localToUtc(date, time, timezone)).toISOString()
}
