// Checks for the files the pipeline writes for Settings: data/catalog.json,
// data/status.json and data/inbox/state.json. shared/settings.ts gives their types but no
// validators, so the app checks their shape here before it reads a field. A file that
// fails is "damaged" and Settings says so; nothing in it is shown.

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIso = (v: unknown) => isStr(v) && !Number.isNaN(Date.parse(v));
const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

export function validateCatalog(c: unknown): string[] {
  if (!isObj(c)) return ['catalog: not an object'];
  const out: string[] = [];
  if (!isIso(c.generatedAt)) out.push('catalog.generatedAt: must be an ISO date');
  if (!Array.isArray(c.limits) || !c.limits.every(isStr)) out.push('catalog.limits: must be a list of sentences');
  if (!Array.isArray(c.sources)) return [...out, 'catalog.sources: must be a list'];
  if (c.sources.length > 2000) out.push('catalog.sources: more than 2000');
  const ids = new Set<string>();
  c.sources.forEach((s: unknown, i: number) => {
    const p = `catalog.sources[${i}]`;
    if (!isObj(s)) return out.push(`${p}: not an object`);
    if (!isStr(s.id)) out.push(`${p}.id: missing`);
    else if (ids.has(s.id)) out.push(`${p}.id: duplicate`);
    else ids.add(s.id);
    for (const k of ['name', 'type', 'kind']) if (!isStr(s[k])) out.push(`${p}.${k}: missing`);
    if (s.org !== undefined && typeof s.org !== 'string') out.push(`${p}.org: must be text`);
    if (typeof s.on !== 'boolean') out.push(`${p}.on: must be true or false`);
    if (typeof s.added !== 'boolean') out.push(`${p}.added: must be true or false`);
    if (s.lastOk !== undefined && !isIso(s.lastOk)) out.push(`${p}.lastOk: must be an ISO date`);
    if (s.lastError !== undefined && !isStr(s.lastError)) out.push(`${p}.lastError: must be a code`);
    if (!Number.isInteger(s.itemsInWindow) || (s.itemsInWindow as number) < 0) out.push(`${p}.itemsInWindow: must be a non-negative integer`);
    if (s.health !== undefined && s.health !== 'failing' && s.health !== 'quiet') out.push(`${p}.health: must be failing or quiet`);
    if (s.failures !== undefined && (!Number.isInteger(s.failures) || (s.failures as number) < 0)) out.push(`${p}.failures: must be a non-negative integer`);
  });
  return out;
}

export function validateRunStatus(s: unknown): string[] {
  if (!isObj(s)) return ['status: not an object'];
  const out: string[] = [];
  if (!isIso(s.startedAt)) out.push('status.startedAt: must be an ISO date');
  if (s.finishedAt !== undefined && !isIso(s.finishedAt)) out.push('status.finishedAt: must be an ISO date');
  if (typeof s.ok !== 'boolean') out.push('status.ok: must be true or false');
  if (!isDay(s.date)) out.push('status.date: must be YYYY-MM-DD');
  if (s.number !== undefined && (!Number.isInteger(s.number) || (s.number as number) < 1)) out.push('status.number: must be a positive integer');
  if (s.error !== undefined && !isStr(s.error)) out.push('status.error: must be a code');
  if (s.nextDue !== undefined && !isIso(s.nextDue)) out.push('status.nextDue: must be an ISO date');
  if (s.runId !== undefined && !isStr(s.runId)) out.push('status.runId: must be text');
  if (s.warnings !== undefined && (!Array.isArray(s.warnings) || !s.warnings.every(isStr))) out.push('status.warnings: must be a list of codes');
  if (s.attempts !== undefined && (!Number.isInteger(s.attempts) || (s.attempts as number) < 1)) out.push('status.attempts: must be a positive integer');
  if (s.gaveUp !== undefined && typeof s.gaveUp !== 'boolean') out.push('status.gaveUp: must be true or false');
  return out;
}

export function validateInboxState(s: unknown): string[] {
  if (!isObj(s) || !isObj(s.links)) return ['inbox state: needs links, an object keyed by URL'];
  const out: string[] = [];
  for (const [url, v] of Object.entries(s.links)) {
    const p = `inbox state.links[${JSON.stringify(url).slice(0, 80)}]`;
    if (!isObj(v)) {
      out.push(`${p}: not an object`);
      continue;
    }
    if (!['waiting', 'read', 'failed'].includes(v.status as string)) out.push(`${p}.status: must be waiting, read or failed`);
    if (v.error !== undefined && !isStr(v.error)) out.push(`${p}.error: must be a code`);
    if (v.edition !== undefined && !isStr(v.edition)) out.push(`${p}.edition: must be text`);
    if (v.where !== undefined && !['story', 'cut', 'rest'].includes(v.where as string)) out.push(`${p}.where: must be story, cut or rest`);
    if (v.storyId !== undefined && !isStr(v.storyId)) out.push(`${p}.storyId: must be text`);
    if (v.trimId !== undefined && !isStr(v.trimId)) out.push(`${p}.trimId: must be text`);
  }
  return out;
}
