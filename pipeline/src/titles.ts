// Titles and credits a reader sees for things that are not stories (trims, rows of the deeper
// layer), by code from the item itself, never written by a model.
import { sentences } from './stages/judge.ts'
import { metaOf, type ItemRow } from './items.ts'
import type { Source } from './types.ts'

/** A post's opening that says nothing yet: a greeting, an interjection, a teaser. */
const GREETING = /^(good (morning|afternoon|evening|night)|gm\b|hi\b|hello\b|hey\b|tbh\b|wow\b|lol\b|omg\b|ok(ay)?\b|so\b|well\b|whoa\b|huge\b|big news\b|breaking\b|wild\b|this is (wild|huge|big|crazy|insane)|i didn'?t expect|can'?t believe|finally\b|it goes on\b|thread\b|🧵)/i

/** A sentence that needs the one before it. */
const CONTEXT = /^(now (our|we|the|this|that|it|they)\b|this is\b|that'?s\b|here'?s\b|it goes on\b|it\b|they\b|their\b|these\b|those\b|this\b|also\b|and\b|but\b|so\b|like\b|using\b|if\b|specifically\b|we view (these|this|that|those)\b)/i

/** Names that tell a thing apart: a model or product with digits (Qwen4-35B-A3B, GLM-5.4), a capitalised multiword name, inline code, a number with its unit. */
const NAMES = /\b[A-Za-z][A-Za-z.]*\d[\w.]*(?:-[\w.]+)*\b|`[^`]+`|\b[A-Z][\w.]*(?:[- ][A-Z0-9][\w.]*)+\b|\b\d[\d,.]*\s?(%|x|ms|s|GB|GiB|tokens?|tok\/s|points?)\b|\b\d+(?:\.\d+)?[BMKT]\b/

export function namesTheThing(s: string, hints: string[] = []): boolean {
  if (GREETING.test(s.trim()) && s.length < 60) return false
  const low = s.toLowerCase()
  if (hints.some((h) => h.length >= 3 && low.includes(h.toLowerCase()))) return true
  return NAMES.test(s.replace(/^\S+\s/, ' ')) // a capitalised first word alone is not a name
}

/** Cut at a clause boundary or a word, never mid-phrase: whole when it fits. */
export function wholeOrClause(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim().replace(/\.$/, '')
  if (t.length <= max) return t
  const cuts = [...t.matchAll(/[:;,]\s|\s[-–—]\s/g)].map((m) => m.index!).filter((i) => i <= max && i >= 24)
  if (cuts.length) return t.slice(0, cuts.at(-1)).replace(/[\s,;:.\-–—]+$/, '')
  return t.slice(0, max + 1).replace(/\s+\S*$/, '').replace(/\s+(?:the|a|an|of|to|for|with|in|on|and|or)$/i, '')
}

/**
 * A7: a post's title is its first sentence that names an artifact, product or result (a subject of
 * the cluster, or a name the sentence itself carries), never a greeting; else the title of the
 * page it links; else its first sentence. Whole up to max, else cut at a clause.
 */
export function postTitle(text: string, opts: { max: number; hints?: string[]; linkTitle?: string | null; fallback?: string }): string {
  // F7: a heading line and the sentence after it are two sentences; thread counters go
  const lines = String(text ?? '').replace(/https?:\/\/\S+/g, ' ').normalize('NFKC').split(/\n+/).map((l) => l.trim().replace(/^(?:\(?\d{1,2}\s?\/\s?\d{0,2}\)?[\s.:]*|🧵\s*)+/u, '').replace(/\s*🧵\s*$/u, '').trim()).filter(Boolean)
  // a lead-in that only points back ("It goes on:", "Also:") is dropped from the sentence it opens
  for (let i = 0; i < lines.length; i++) lines[i] = lines[i].replace(/^(?:it goes on|also|plus|and|update|more)\s*:\s+(?=\S)/i, '')
  const plain = lines.map((l) => (/[.!?:;]$/.test(l) ? l : `${l}.`)).join(' ').replace(/\s+/g, ' ').trim()
  // a sentence that ends before a handle ("... per task. @Zai_org has ...") ends there
  const ss = sentences(plain).flatMap((x) => x.split(/(?<=[.!?])\s+(?=@\w)/)).map((x) => x.trim()).filter((x) => x.length >= 8)
  const greeting = (x: string) => GREETING.test(x) && x.length < 60
  // F7: a sentence that leans on what came before ("Now our ...", "This is ...", "It goes on:") is skipped for one that names the thing
  const leans = (x: string) => CONTEXT.test(x) || /^[(a-z]/.test(x)
  const named = ss.find((x) => !leans(x) && namesTheThing(x, opts.hints ?? []))
  const pick = named ?? (opts.linkTitle?.trim() || undefined) ?? ss.find((x) => !greeting(x) && !leans(x)) ?? ss.find((x) => !greeting(x)) ?? ss[0] ?? opts.fallback ?? plain
  return wholeOrClause(pick || opts.fallback || 'Untitled', opts.max)
}

/** A7: a release is credited to the repository its URL names (a renamed repository keeps its feed's old name). */
export function repoOf(url: string | null | undefined): string | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/(?:releases|blob|tree|commit)/.exec(url ?? '')
  return m ? `${m[1]}/${m[2]}` : null
}

/** A guest post on a configured host: its author from the URL path where the host names it there (huggingface.co/blog/<author>/...). */
export function guestFromUrl(url: string | null | undefined): string | null {
  const m = /^https:\/\/huggingface\.co\/blog\/([A-Za-z0-9][\w-]{1,60})\/[\w-]+/.exec(url ?? '')
  return m ? m[1] : null
}

/** Who a trim or a row credits, from the item itself: the repository, the guest author, else the source's own name for it. */
export function itemCredit(r: Pick<ItemRow, 'url' | 'meta'>, src: Source, byline?: string | null, sourceName?: string): string {
  const name = sourceName ?? src.name
  const m = metaOf(r as ItemRow)
  if (m.by) return name
  const repo = src.kind === 'release' || /github\.com\/[^/]+\/[^/]+\/releases/.test(r.url ?? '') ? repoOf(r.url) : null
  if (repo) return `${repo} releases`
  const guest = byline && src.org && !byline.toLowerCase().includes(src.org.toLowerCase()) ? byline : guestFromUrl(r.url)
  if (guest && !src.added && src.method !== 'inbox' && src.role !== 'aggregator') return `${guest} on ${src.name}`
  return name
}
