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

/** The instant (ms) at which a local date and "HH:MM" happen in a zone. */
export function localToUtc(date: string, hhmm: string, timeZone: string): number {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = hhmm.split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, hh, mm)
  let t = wall - zoneOffsetMs(wall, timeZone)
  t = wall - zoneOffsetMs(t, timeZone) // once more, for a guess that crossed a DST change
  return t
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10)

export interface Decision {
  due: boolean
  date: string // the reader's local date now
  reason: 'due' | 'not-yet' | 'published' | 'gave-up'
  readyAt: string // when that date's edition should be ready, ISO
}

export function decide(o: { now: Date; time: string; timezone: string; published: Set<string>; attempts?: { date: string; n: number } | null }): Decision {
  const date = localDate(o.now, o.timezone)
  const ready = localToUtc(date, o.time, o.timezone)
  const readyAt = new Date(ready).toISOString()
  if (o.published.has(date)) return { due: false, date, reason: 'published', readyAt }
  if (o.now.getTime() < ready - LEAD_MINUTES * 60e3) return { due: false, date, reason: 'not-yet', readyAt }
  if (o.attempts && o.attempts.date === date && o.attempts.n >= MAX_ATTEMPTS) return { due: false, date, reason: 'gave-up', readyAt }
  return { due: true, date, reason: 'due', readyAt }
}

/** When the next edition is due: the reader's time on the first local date from today without one. */
export function nextDue(now: Date, time: string, timezone: string, published: Set<string>): string {
  let date = localDate(now, timezone)
  for (let i = 0; i < 3 && published.has(date); i++) date = addDays(date, 1)
  return new Date(localToUtc(date, time, timezone)).toISOString()
}
