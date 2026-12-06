// Who a story is about: the names a delta sentence may lead with (amendment 1).
// titleNames finds product and model names in a title (used for reporting and tests).
import type { Source } from './types.ts'

const NOT_NAMES = new Set(
  'a an the and or of to in on for with from by is are now new our we you your at as its it this that how what why into via vs about update updates introducing announcing announces release released releases launch launches launching joint statement statements today here meet welcome building build using use guide part day week news changelog blog post notes more than all'.split(' '),
)

export function titleNames(title: string): string[] {
  const out = new Set<string>()
  const words = title.replace(/[“”"'’:;,!?()[\]|]/g, ' ').split(/\s+/).filter(Boolean)
  let run: string[] = []
  const flush = () => {
    if (run.length) {
      out.add(run.join(' '))
      if (run.length > 1) out.add(run[0])
    }
    run = []
  }
  for (const w of words) {
    const isName = (/^[A-Z]/.test(w) || /\d/.test(w) || /^[a-z]+[A-Z]/.test(w)) && !NOT_NAMES.has(w.toLowerCase())
    if (isName) run.push(w.replace(/\.$/, ''))
    else flush()
  }
  flush()
  return [...out].filter((s) => s.length >= 2 && !/^\d+$/.test(s))
}

/**
 * The names a delta may open with (amendment 1, and the design review): the organisation and the
 * product of the cluster's own sources, the names a reader recognises. A product's first word
 * also counts when it is a name on its own ("Gemini" from "Gemini API", "Claude" from "Claude
 * Code"), so "Gemini Interactions API" opens with an allowed name and "Interactions API" does not.
 */
export function subjectsFor(members: { source: Source }[]): string[] {
  const out = new Set<string>()
  for (const m of members) {
    if (!m.source || m.source.role === 'aggregator') continue
    out.add(m.source.org)
    const p = m.source.productName
    if (p) {
      out.add(p)
      const first = p.split(' ')[0]
      if (p.includes(' ') && first.length >= 3 && /^[A-Z]/.test(first) && !NOT_NAMES.has(first.toLowerCase())) out.add(first)
    }
  }
  return [...out]
}
