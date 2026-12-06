// F1: the consequence tier of a candidate or a story, from its fetched words, never its kind.
//   0  a change the reader must act on: a requirement, a removal, a deprecation, a breaking or
//      default change, an expiry (with or without a date)
//   1  a change in cost, limits or access
//   2  a new capability the reader can use now, shipped by its maker (first-party)
//   3  benchmark results, listings, research, commentary, previews, and anything a relay reports
// Also: first-party (the maker's own channel) and relay (a post reporting another party's work).
import type { Source } from './types.ts'
import { getItem, metaOf, type ItemRow } from './items.ts'
import { readByDigest } from './texts.ts'
import { isPost, itemKind } from './kinds.ts'

export type Tier = 0 | 1 | 2 | 3

const MUST = /\b(deprecat\w*|breaking change\w*|no longer (?:supported|available|works?|accepts?|allowed|runs?)|will (?:stop|be removed|be retired|be deprecated|require)|stops? working|(?:removes?|removed|drops?|dropped|ends?) support|end of life|sunset\w*|shut(?:s|ting)? down|retire[sd]?|retiring|expir(?:e|es|ed|ing|y|ation)|deadline (?:is|of|for)\b|now requires?|requires? (?:all|every|new|expiring|that)|must (?:now|be (?:updated|rotated|migrated)|migrate|update|rotate|re-?authenticate|upgrade)|opt[- ]out|now defaults? to|default (?:is now|changes?|changed)|changes? the default|exits? (?:with )?(?:code )?[1-9]\b|migrate (?:by|before)|cve-\d+|security (?:fix|update|advisory|patch))\b/i
const DATED = /\b(from|on|by|until|before|starting|after) (january|february|march|april|may|june|july|august|september|october|november|december) \d|\b(tomorrow|20\d\d-\d\d-\d\d)\b|\bfirst half of 20\d\d\b/i
const COST = /\b(price[sd]?|pricing|costs?|billing|billed|discount\w*|cheaper|free tier|per 1M|credits?|fees?|free of charge|rate limits?|quotas?|usage limits?|limits? (?:raised|increased|lowered|doubled)|(?:now )?available to (?:all|free|pro|team|enterprise|every)\b|generally available|waitlist)\b|\$\d/i
export const LISTING = /\b(now available (in|on|through) (the )?[A-Z]\S*|is live on|featured model|model picker|adds? (the )?\S+ (model|models)( to)?|joins? (the )?catalog|you can call it on|model string|(pricing|price), context window)\b/i
const RESEARCH = /\b(paper|research|study|studies|benchmark\w*|measured|measures|we propose|arxiv|evaluation|proposal|proposes|opinion|interview|podcast|leaderboard|index|scores? \d+|post-training|fine-tun\w*|reinforcement learning|rlvr|annotated|ablations?)\b/i
const PREVIEW = /\b(preview|beta|early access|experimental|alpha|waitlist)\b/i
/** A post that reports another party's work. */
const RELAY = /\b(the (team|authors|researchers) (found|show|showed|ran|report|reports|tested|measured)|researchers (at|from|tested|found|show|showed|ran)|they suggest|(a|this|new) (paper|study) (from|by|shows|finds|found)|paper (from|by)|according to|via @|h\/t|they (found|show|showed|ran|tested|measured)|new paper|the paper)\b/i
const OWN = /\b(our (paper|study|work|team|model|research)|we (found|ran|show|showed|measured|tested|release|released|propose))\b/i

/** The words a tier is read from: the title and the opening of the fetched text. */
export function tierText(title: string, body: string, whole = false): string {
  const t = body.replace(/^(Title|Source|Published|URL|Version|Sitemap[^:]*):.*$/gm, '').replace(/\s+/g, ' ').trim()
  return `${title}. ${whole ? t : t.slice(0, 700)}`
}

export function consequenceTier(text: string, o: { firstParty: boolean; relay?: boolean; whole?: boolean; entry?: boolean } = { firstParty: true }): Tier {
  if (o.relay) return 3
  if (MUST.test(text)) return 0
  // a listing is what the entry is about: from a release's opening, never one line of its many
  const listing = LISTING.test(o.whole && !o.entry ? text.slice(0, 800) : text)
  // T3: a changelog entry or a release is read whole for a requirement, a default or a cost; "in
  // preview" counts wherever a single changelog entry says it, never from one line of a release's many
  const lead = o.entry ? text : text.slice(0, 240)
  // someone else's measurement of a price or a limit is a benchmark, not a change in what the reader pays
  const research = RESEARCH.test(text.slice(0, 240))
  if (!o.firstParty && (research || listing)) return 3
  const preview = PREVIEW.test(o.entry ? text : text.slice(0, 200))
  if (COST.test(text) && !listing && !preview) return 1
  if (listing || research || PREVIEW.test(lead)) return 3
  return o.firstParty ? 2 : 3
}

/** T3: a changelog entry or a release, whose every line is a change: read whole for its tier. */
export const WHOLE_KINDS = new Set(['changelog', 'release'])
/** Inside a tier, a dated must-act change first. */
export const datedFirst = (text: string) => (MUST.test(text) && DATED.test(text) ? 0 : 1)
export const isMustAct = (text: string) => MUST.test(text)

const THIRD = new Set(['x-links', 'inbox', 'youtube'])
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}
/** The maker's own channels: organisations and hosts of the configured first-party sources. */
export function firstPartyIndex(sourceById: Map<string, Source>) {
  const orgs = new Set<string>()
  const hosts = new Set<string>()
  for (const s of sourceById.values()) {
    if (s.role === 'aggregator' || THIRD.has(s.method) || s.added || !s.org) continue
    orgs.add(s.org.toLowerCase())
    const h = hostOf(s.url)
    if (h && !/github\.com|githubusercontent|youtube|x\.com/.test(h)) hosts.add(h)
  }
  return { orgs, hosts }
}

/** First-party: the maker's own channel (its blog, changelog, releases, or the organisation's own account). */
export function isFirstParty(r: ItemRow, src: Source | undefined, idx = { orgs: new Set<string>(), hosts: new Set<string>() }): boolean {
  if (!src) return false
  if (src.role === 'aggregator') return false
  const m = metaOf(r)
  if (isPost(r)) return !!m.name && idx.orgs.has(String(m.name).toLowerCase())
  if (src.method === 'youtube') return false
  if (src.method === 'inbox' || src.added) return idx.hosts.has(hostOf(r.url))
  return !THIRD.has(src.method)
}

/** A relay: a post (or a recap) that reports another party's work rather than its own. */
export function isRelay(r: ItemRow, src: Source | undefined, text: string): boolean {
  if (src?.role === 'aggregator') return true
  if (!isPost(r)) return false
  return RELAY.test(text) && !OWN.test(text)
}

export interface CandidateFacts {
  tier: Tier
  firstParty: boolean
  relay: boolean
  dated: 0 | 1
}
/** The facts code fixes for a candidate before the editor sees it (F1). */
export function candidateFacts(c: { primary: string; title: string; binding?: { digest: string } | null }, sourceById: Map<string, Source>): CandidateFacts {
  const r = getItem(c.primary)
  const src = r ? sourceById.get(r.source_id) : undefined
  const body = readByDigest(c.binding?.digest) || r?.content_text || r?.summary_text || ''
  const whole = !!r && !!src && WHOLE_KINDS.has(itemKind(r, src))
  const text = tierText(c.title, body, whole)
  const firstParty = !!r && isFirstParty(r, src, firstPartyIndex(sourceById))
  const relay = !!r && isRelay(r, src, body.slice(0, 3000))
  const entry = whole && itemKind(r!, src!) === 'changelog'
  return { tier: consequenceTier(text, { firstParty, relay, whole, entry }), firstParty, relay, dated: datedFirst(text) as 0 | 1 }
}
