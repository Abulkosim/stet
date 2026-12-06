// The writer for `--dry`: no model. The editor takes the candidates in the order given; the
// writer copies sentences out of the primary text; the verifier answers "supported" for every
// sentence. The judge, the assembly, the verifier stage and the contract are exercised end to end
// without a model call. Recorded answers for tests come from RecordedWriter.
import type { Writer, WriterCall } from './writer.ts'
import { sentences } from '../stages/judge.ts'

export class FakeWriter implements Writer {
  name = 'dry'
  calls: WriterCall[] = []
  private depth: number
  constructor(depth: number) {
    this.depth = depth
  }
  async complete(_system: string, prompt: string, schema: any, label = 'call'): Promise<object> {
    this.calls.push({ label, ms: 0, ok: true, model: 'dry', attempts: 1 })
    const msg = JSON.parse(prompt)
    if (schema.properties.picks) {
      const ids: string[] = schema.properties.picks.items.properties.id.enum
      return { picks: ids.slice(0, this.depth).map((id) => ({ id })), cuts: ids.slice(this.depth).map((id) => ({ id, reason: 'below-cut', duplicate_of: '', overlap: '' })), closest_cut: { id: ids[this.depth] ?? ids[0], why_it_lost: 'dry run' }, tiers: (msg.candidates ?? []).map((c: any) => ({ id: c.id, tier: c.consequence_tier ?? 2, lowered_because: '' })) }
    }
    if (schema.properties.checks) {
      return { checks: msg.items.map((x: any) => ({ id: x.id, reason: 'dry run', established: 'yes' })) }
    }
    if (schema.properties.verdicts) {
      return { verdicts: msg.sentences.map((s: any) => ({ i: s.i, verdict: 'supported', reason: 'dry run' })), why_explains_headline: { reason: 'dry run', verdict: 'yes' }, why_adds_to_headline: { reason: 'dry run', verdict: 'yes' }, headline_reads_cleanly: { reason: 'dry run', verdict: 'yes' }, headline_consistent_with_body: { reason: 'dry run', verdict: 'yes' }, why_is_consequence: { reason: 'dry run', verdict: 'yes' }, delta_stands_alone: { reason: 'dry run', verdict: 'yes' } }
    }
    if (!schema.properties.topic && msg.untrusted_story) {
      // the headline-and-why rewrite: the same two fields again, with their claims
      const t1: string = msg.texts?.[0]?.untrusted_content ?? ''
      const title = t1.match(/^Title: (.*)$/m)?.[1] ?? 'Untitled'
      const st = msg.untrusted_story
      const subject: string = msg.untrusted_subject_names?.[0] ?? 'It'
      const pubLine = t1.match(/^Published: .*$/m)?.[0] ?? ''
      const delta = schema.properties.delta ? { delta: { kind: 'added', segments: [{ t: 'text', s: `${subject} ` }, { t: 'ins', s: 'published an update' }, { t: 'text', s: '.' }] } } : {}
      const deltaClaim = schema.properties.delta ? [{ field: 'delta', sentence: `${subject} published an update.`, snippet: pubLine || `Title: ${title}`.slice(0, 200), text: 'T1' }] : []
      // a different why each time: the next two body sentences the story does not use yet
      const used = new Set([...sentences(st.whatChanged ?? ''), ...sentences(st.why ?? ''), ...(st.details ?? []).flatMap((d: string) => sentences(d))])
      const pool = sentences(t1.split('\n\n').slice(1).join(' ').replace(/\n+/g, ' ')).filter((x) => x.length > 30 && x.length < 200 && /^[A-Z]/.test(x) && /[.]$/.test(x) && !/—|\s–\s|!/.test(x) && !/^(This|These|That|Those|It|Its|They|Their|Here)\b/.test(x) && !used.has(x))
      const why = pool.length >= 2 ? pool.slice(0, 2).join(' ') : sentences(st.why ?? '').reverse().join(' ')
      return { ...delta, why, claims: [...deltaClaim, ...sentences(why).map((x) => ({ field: 'why', sentence: x, snippet: x, text: 'T1' }))] }
    }
    const topics: string[] = schema.properties.topic.enum
    const subject: string = msg.untrusted_subject_names?.[0] ?? 'It'
    const t1: string = msg.texts?.[0]?.untrusted_content ?? ''
    const title = t1.match(/^Title: (.*)$/m)?.[1] ?? 'Untitled'
    const pubLine = t1.match(/^Published: .*$/m)?.[0] ?? ''
    const body = t1.split('\n\n').slice(1).join('\n\n')
    const pool = sentences(body.replace(/\n+/g, ' ')).filter((s) => s.length > 30 && s.length < 200 && /^[A-Z]/.test(s) && /[.]$/.test(s) && !/—|\s–\s|!/.test(s) && !/^(This|These|That|Those|It|Its|They|Their|Here)\b/.test(s))
    const take = (n: number) => pool.splice(0, n)
    // a brief (src/stages/verify.ts tryBrief): one sentence of what changed, one of why, no details
    const brief = msg.form === 'brief'
    const what = take(brief ? 1 : 2)
    const why = take(brief ? 1 : 2)
    const details = brief ? [] : take(2)
    const delta = { kind: 'added', segments: [{ t: 'text', s: `${subject} ` }, { t: 'ins', s: 'published an update' }, { t: 'text', s: '.' }] }
    const claim = (field: string, sentence: string, snippet = sentence) => ({ field, sentence, snippet, text: 'T1' })
    return {
      topic: topics[0],
      delta,
      whatChanged: what.join(' '),
      why: why.join(' '),
      details,
      quote: { text: '', label: '' },
      claims: [
        claim('delta', `${subject} published an update.`, pubLine || `Title: ${title}`.slice(0, 200)),
        ...what.map((s) => claim('whatChanged', s)),
        ...why.map((s) => claim('why', s)),
        ...details.map((s) => claim('details', s)),
      ],
    }
  }
}

/** A writer that replays answers recorded from a real model, by label prefix. For offline tests. */
export class RecordedWriter implements Writer {
  name: string
  calls: WriterCall[] = []
  private answers: { match: (system: string, prompt: string, label: string) => boolean; output: object; model?: string }[]
  constructor(name: string, answers: RecordedWriter['answers']) {
    this.name = name
    this.answers = answers
  }
  async complete(system: string, prompt: string, _schema: object, label = 'call'): Promise<object> {
    const a = this.answers.find((x) => x.match(system, prompt, label))
    if (!a) {
      this.calls.push({ label, ms: 0, ok: false, attempts: 1, error: 'no-recording' })
      throw Object.assign(new Error(`no recorded answer for ${label}`), { code: 'no-recording' })
    }
    this.calls.push({ label, ms: 0, ok: true, model: a.model ?? 'recorded', attempts: 1 })
    return structuredClone(a.output)
  }
}
