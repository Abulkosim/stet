// Wall-clock time in a zone, shared by the schedule (pipeline) and Settings (app) so
// both name the same instant. No dependencies.

/** How far a zone is ahead of UTC at an instant, in ms. */
export function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(instant))
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>;
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant (ms) at which a local date ("YYYY-MM-DD") and "HH:MM" happen in a zone.
 * On a day the clocks move: a time that does not exist (the spring gap) is the first
 * instant after the gap; a time that happens twice (the autumn fold) is its first
 * occurrence.
 */
export function localToUtc(date: string, hhmm: string, timeZone: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  // the zone's offset a day before and a day after: on an ordinary day they agree
  const before = zoneOffsetMs(wall - 86400e3, timeZone);
  const after = zoneOffsetMs(wall + 86400e3, timeZone);
  const reads = (t: number) => t + zoneOffsetMs(t, timeZone) === wall;
  const hits = [wall - before, wall - after].filter(reads).sort((a, b) => a - b);
  if (hits.length) return hits[0];
  // in the gap: the first instant whose offset is the later one, found by halving to the minute
  let lo = wall - before - 86400e3;
  let hi = wall - before + 86400e3;
  if (zoneOffsetMs(lo, timeZone) === after) return wall - after; // not a gap after all
  while (hi - lo > 60e3) {
    const mid = lo + Math.floor((hi - lo) / 120e3) * 60e3;
    if (zoneOffsetMs(mid, timeZone) === after) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The local date ("YYYY-MM-DD") of an instant in a zone. */
export function localDateIn(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
}
