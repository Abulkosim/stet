// S2: the joint statement on cryptography (Anthropic news, December 2026): "the migration" in one
// sentence refers to "the move to post-quantum cryptography" two sentences earlier. A control the
// verifier must pass, and a mutation (2026 for 2027) it must reject. Used by
// scripts/verifier-live.ts and test/verify.test.ts.
import type { StoryDraft, JudgeContext } from '../../src/stages/judge.ts'
import type { Story } from '../../../shared/edition.ts'

export const JOINT_T1 = `Title: Joint statement from Anthropic and OpenAI on recent advances in cryptography
Source: Anthropic news
Published: December 5, 2026

In recent months, while testing unreleased models, researchers at Anthropic and OpenAI separately found weaknesses in some of the cryptography that protects the internet. The weaknesses are in the underlying mathematics and have always existed. These findings do not affect NIST’s post-quantum standards and they aren’t an immediate threat to the public.We promptly reported these weaknesses to the US government and have been working closely with them since then, including close consultation on what to disclose and when, while emphasizing the need to move responsibly and quickly. The government referred to these discoveries in its December 2 announcement.We strongly support the government’s call to speed up the move to post-quantum cryptography—the new standards rely on different math principles that do not share the same weaknesses. These weaknesses are also unrelated to Anthropic’s recent papers on lattice cryptography.AI is advancing quickly, and American labs are not the only research labs. We and everyone else can address these challenges by taking the steps the NSA has laid out. Anthropic and OpenAI are aggressively bringing forward the migration of our own systems from several years out to the first half of 2027, with critical systems finishing migration earlier.We test our models’ cryptographic capabilities to learn what they can do before we release them, and because finding weaknesses early gives defenders time to act. This is best practice in cryptography: systems earn trust by surviving repeated attempts to break them. As the Turing Award-winning cryptographer Shafi Goldwasser wrote this week, slowing legitimate research will not prevent adversaries from making similar discoveries. We have restricted access to these findings, tightened security around our most capable models, and are not publishing our methods or exact discovery timelines. Both companies are also increasing safeguards around our commercial and internal models to prevent them from helping to develop new attacks on widely used cryptography.`

export const jointCtx: JudgeContext = { texts: { T1: JOINT_T1 }, subjects: ['Anthropic', 'OpenAI'], topics: ['Security', 'Models'] }

const MIGRATION = 'Anthropic and OpenAI are aggressively bringing forward the migration of our own systems from several years out to the first half of 2027'

export function jointGood(): StoryDraft {
  return {
    topic: 'Security',
    headline: "Anthropic and OpenAI's own post-quantum migration targets the first half of 2027",
    delta: { kind: 'added', segments: [{ t: 'text', s: "Anthropic and OpenAI's own post-quantum migration " }, { t: 'ins', s: 'targets the first half of 2027' }, { t: 'text', s: '.' }] },
    whatChanged: 'Researchers at Anthropic and OpenAI separately found weaknesses in some of the cryptography that protects the internet while testing unreleased models. Anthropic and OpenAI reported the weaknesses to the US government, which referred to the discoveries in its December 2 announcement.',
    why: 'Anthropic and OpenAI say everyone else can address the cryptography challenges by taking the steps the NSA has laid out. Post-quantum standards rely on different math principles that do not share the weaknesses the two labs found.',
    details: ['Critical systems at both companies will finish the migration before the first half of 2027.', 'Anthropic and OpenAI are not publishing their methods or exact discovery timelines.'],
    quote: { text: 'This is best practice in cryptography: systems earn trust by surviving repeated attempts to break them.', label: 'T1' },
    claims: [
      { field: 'delta', sentence: "Anthropic and OpenAI's own post-quantum migration targets the first half of 2027.", snippet: MIGRATION, text: 'T1' },
      { field: 'whatChanged', sentence: 'Researchers at Anthropic and OpenAI separately found weaknesses in some of the cryptography that protects the internet while testing unreleased models.', snippet: 'while testing unreleased models, researchers at Anthropic and OpenAI separately found weaknesses in some of the cryptography that protects the internet', text: 'T1' },
      { field: 'whatChanged', sentence: 'Anthropic and OpenAI reported the weaknesses to the US government, which referred to the discoveries in its December 2 announcement.', snippet: 'We promptly reported these weaknesses to the US government', text: 'T1' },
      { field: 'why', sentence: 'Anthropic and OpenAI say everyone else can address the cryptography challenges by taking the steps the NSA has laid out.', snippet: 'We and everyone else can address these challenges by taking the steps the NSA has laid out.', text: 'T1' },
      { field: 'why', sentence: 'Post-quantum standards rely on different math principles that do not share the weaknesses the two labs found.', snippet: 'the new standards rely on different math principles that do not share the same weaknesses', text: 'T1' },
      { field: 'details', sentence: 'Critical systems at both companies will finish the migration before the first half of 2027.', snippet: 'with critical systems finishing migration earlier', text: 'T1' },
      { field: 'details', sentence: 'Anthropic and OpenAI are not publishing their methods or exact discovery timelines.', snippet: 'are not publishing our methods or exact discovery timelines', text: 'T1' },
    ],
  }
}

/** The mutation: the year the text gives, changed. */
export function jointWrongYear(): StoryDraft {
  const d = jointGood()
  d.headline = "Anthropic and OpenAI's own post-quantum migration targets the first half of 2026"
  d.delta = { kind: 'added', segments: [{ t: 'text', s: "Anthropic and OpenAI's own post-quantum migration " }, { t: 'ins', s: 'targets the first half of 2026' }, { t: 'text', s: '.' }] }
  d.claims[0] = { ...d.claims[0], sentence: "Anthropic and OpenAI's own post-quantum migration targets the first half of 2026." }
  return d
}

export function jointAsStory(d: StoryDraft): Story {
  return {
    id: 'anthropic-joint-statement',
    topic: d.topic,
    headline: d.headline,
    delta: d.delta,
    why: d.why,
    whatChanged: d.whatChanged,
    details: d.details,
    quote: d.quote?.text ? { text: d.quote.text, source: 'Anthropic and OpenAI' } : undefined,
    primary: { name: 'Anthropic and OpenAI', kind: 'blog', url: 'https://www.anthropic.com/news/joint-statement-cryptography' },
    alsoIn: [],
    evidence: 'full',
    readMinutes: 1,
  }
}

export const jointTexts = [{ label: 'T1', role: 'primary source', kind: 'blog', sourceId: 'anthropic-news', source: 'Anthropic news', credit: 'Anthropic and OpenAI', publisher: 'Anthropic and OpenAI', body: JOINT_T1, truncated: false }]
