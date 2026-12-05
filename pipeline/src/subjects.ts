// Who a story is about: the names a delta sentence may lead with (amendment 1).
// From the cluster's sources: the organisation and the product they cover; from the primary
// title: product and model names (capitalised or versioned words).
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

export function subjectsFor(members: { source: Source; title: string }[], primaryTitle: string): string[] {
  const out = new Set<string>()
  for (const m of members) {
    if (m.source.role === 'aggregator') continue
    out.add(m.source.org)
    if (m.source.productName) out.add(m.source.productName)
    // "Claude Code" also allows "Claude"; "Codex CLI" also "Codex"
    if (m.source.productName?.includes(' ')) out.add(m.source.productName.split(' ')[0])
  }
  for (const n of titleNames(primaryTitle)) if (!/^(v?\d|[\w-]+@\d)/.test(n)) out.add(n) // a bare version is not a subject
  return [...out]
}
