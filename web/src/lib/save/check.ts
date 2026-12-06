// A saved item is read back from the device, where an earlier version of Stet may have
// written it under an earlier contract. Before it is shown whole it passes the same
// validator the edition passed, so no optional part is read without that guarantee.
// Only the Saved page imports this, so Today does not carry the validator.

import { validateEdition, type RestItem, type RestKind, type Story, type Trim } from '../../../../shared/edition.ts';

function check(stories: unknown[], trims: unknown[], rest?: unknown[]): boolean {
  const n = stories.length + trims.length;
  const e = {
    schemaVersion: 1,
    number: 1,
    date: '2000-01-01',
    generatedAt: '2000-01-01T00:00:00Z',
    window: { from: '2000-01-01T00:00:00Z', to: '2000-01-01T00:00:00Z' },
    counts: { sourcesRead: 1, itemsSeen: n, routine: 0, kept: stories.length, cut: trims.length, merged: 0 },
    stories,
    trims,
    noise: [],
    ...(rest ? { rest } : {}),
  };
  return validateEdition(e).length === 0;
}

// The page's copy of an edition leaves out what only the server uses (see `slim` in
// source.server.ts): a story's reading time and each source's kind. They are supplied
// for the check and never shown.
const asSource = (x: unknown) => (x && typeof x === 'object' ? { kind: 'post', ...x } : x);

/** The saved story, if it is whole and valid; otherwise null, and the item is shown by its headline. */
export function checkedStory(s: unknown): Story | null {
  if (!s || typeof s !== 'object') return null;
  const x = s as Record<string, unknown>;
  const full = { readMinutes: 1, ...x, primary: asSource(x.primary), alsoIn: Array.isArray(x.alsoIn) ? x.alsoIn.map(asSource) : x.alsoIn };
  return check([full], []) ? (s as Story) : null;
}

/** The saved cut item, if it is whole and valid. Saved items lost their `kind` when slimmed for the page, so it is supplied. */
export function checkedTrim(t: unknown): Trim | null {
  if (!t || typeof t !== 'object') return null;
  return check([], [{ kind: 'post', ...(t as object) }]) ? (t as Trim) : null;
}

/** A saved row of the rest, if it is whole and valid, with the section it was in. Its story link is not shown on Saved. */
export function checkedRest(r: unknown): { item: RestItem; section: RestKind } | null {
  if (!r || typeof r !== 'object') return null;
  const { section, storyId: _s, ...item } = r as Record<string, unknown>;
  if (typeof section !== 'string' || !['threads', 'videos', 'changelogs', 'repos'].includes(section)) return null;
  return check([], [], [{ kind: section, items: [item], more: 0 }]) ? { item: item as unknown as RestItem, section: section as RestKind } : null;
}
