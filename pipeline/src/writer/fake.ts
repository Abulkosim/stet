// The writer for `--dry`: no model. The editor takes the candidates in rank order; the writer
// copies sentences out of the primary text, so the judge, the assembly and the contract are
// exercised end to end without a model call.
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
    if (schema.properties.picks) {
      const ids: string[] = schema.properties.picks.items.properties.id.enum
      return { picks: ids.slice(0, this.depth).map((id) => ({ id, reason: 'dry run: rank order' })), cuts: ids.slice(this.depth).map((id) => ({ id, why: 'dry run: ranked lower' })) }
    }
    const topics: string[] = schema.properties.topic.enum
    const subject = prompt.match(/^Subject names the delta may open with: ([^;\n]+)/m)?.[1] ?? 'It'
    const t1 = prompt.match(/<<<T1>>>\n([\s\S]*?)\n<<<END T1>>>/)?.[1] ?? ''
    const title = t1.match(/^Title: (.*)$/m)?.[1] ?? 'Untitled'
    const body = t1.split('\n\n').slice(1).join('\n\n')
    const pool = sentences(body.replace(/\n+/g, ' ')).filter((s) => s.length > 30 && s.length < 200 && /^[A-Z]/.test(s) && /[.!?]$/.test(s) && !/—|\s–\s/.test(s))
    const take = (n: number) => pool.splice(0, n)
    const what = take(2)
    const why = take(2)
    const details = take(2)
    const delta = { kind: 'added', segments: [{ t: 'text', s: `${subject} ` }, { t: 'ins', s: 'published an update' }, { t: 'text', s: '.' }] }
    const claim = (field: string, sentence: string, snippet = sentence) => ({ field, sentence, snippet, text: 'T1', advice: false })
    return {
      topic: topics[0],
      headline: title.slice(0, 70),
      delta,
      whatChanged: what.join(' '),
      why: why.join(' '),
      details,
      quote: { text: '', source: '' },
      claims: [
        claim('headline', title.slice(0, 70), `Title: ${title}`.slice(0, 80)),
        claim('delta', `${subject} published an update.`, `Title: ${title}`.slice(0, 80)),
        ...what.map((s) => claim('whatChanged', s)),
        ...why.map((s) => claim('why', s)),
        ...details.map((s) => claim('details', s)),
      ],
    }
  }
}
