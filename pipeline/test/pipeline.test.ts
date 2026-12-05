import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inWindow } from '../src/run.ts'
import { editionNumber } from '../src/stages/publish.ts'
import { cleanReason } from '../src/stages/edit.ts'
import { cleanEnv, claudeArgs } from '../src/writer/claudeCli.ts'
import { localDate } from '../src/config.ts'
import { titleNames, subjectsFor } from '../src/subjects.ts'
import { topicHits } from '../src/stages/rank.ts'
import { checkSources } from '../src/stages/sources.ts'
import { loadSources } from '../src/config.ts'

const w = { from: new Date('2026-12-04T00:00:00Z'), to: new Date('2026-12-06T00:00:00Z') }

test('window: times, whole days, and undated items only when new to us', () => {
  const seen = '2026-12-05T12:00:00Z'
  assert.equal(inWindow({ published: '2026-12-05T10:00:00Z', date_precision: 'time', first_seen: seen }, null, w), true)
  assert.equal(inWindow({ published: '2026-12-03T23:59:00Z', date_precision: 'time', first_seen: seen }, null, w), false)
  // a day-precision date covers its whole day
  assert.equal(inWindow({ published: '2026-12-03T00:00:00.000Z', date_precision: 'day', first_seen: seen }, null, { from: new Date('2026-12-03T23:00:00Z'), to: w.to }), true)
  // month precision and no date: only when first seen in the window on a later fetch
  assert.equal(inWindow({ published: '2026-12-01T00:00:00.000Z', date_precision: 'month', first_seen: seen }, '2026-12-05T12:00:00Z', w), false)
  assert.equal(inWindow({ published: null, date_precision: null, first_seen: seen }, '2026-12-01T00:00:00Z', w), true)
  assert.equal(inWindow({ published: null, date_precision: null, first_seen: seen }, null, w), false)
})

test('the edition date is the reader\'s local date', () => {
  assert.equal(localDate(new Date('2026-12-05T23:00:00Z'), 'Asia/Tashkent'), '2026-12-06')
  assert.equal(localDate(new Date('2026-12-05T18:00:00Z'), 'Asia/Tashkent'), '2026-12-05')
})

test('edition numbers count up from stored editions; a second run on the same day keeps its number', () => {
  assert.equal(editionNumber('2026-12-06', []), 1)
  assert.equal(editionNumber('2026-12-07', [{ date: '2026-12-06', number: 1 }]), 2)
  assert.equal(editionNumber('2026-12-06', [{ date: '2026-12-06', number: 1 }]), 1)
})

test('cut reasons are short and plain', () => {
  assert.equal(cleanReason('Patch release — bug fixes only.'), 'Patch release, bug fixes only')
  assert.equal(cleanReason('A powerful launch'), 'not chosen by the editor')
  assert.ok(cleanReason('x '.repeat(80)).length <= 80)
})

test('the writer runs with no tools, no settings, no session, and no tokens from our environment', () => {
  process.env.GH_TOKEN = 'secret-value'
  const env = cleanEnv()
  assert.equal(env.GH_TOKEN, undefined)
  assert.ok(!Object.values(env).includes('secret-value'))
  assert.equal(env.CLAUDE_CODE_SESSION_ORIGIN, 'claude_ai_chat')
  assert.ok(!Object.keys(env).some((k) => k.startsWith('CLAUDE_CODE_') && k !== 'CLAUDE_CODE_SESSION_ORIGIN'))
  const a = claudeArgs('sys', { type: 'object' }, 'opus')
  const at = (f: string) => a[a.indexOf(f) + 1]
  assert.equal(at('--tools'), '')
  assert.equal(at('--setting-sources'), '')
  assert.equal(at('--output-format'), 'json')
  assert.equal(at('--model'), 'opus')
  assert.ok(a.includes('--no-session-persistence') && a.includes('--strict-mcp-config'))
})

test('subjects come from the cluster and the title', () => {
  assert.deepEqual(titleNames('Welcome Qwen4-35B-A3B on Vercel AI Gateway'), ['Qwen4-35B-A3B', 'Vercel AI Gateway', 'Vercel'])
  const src = { id: 's', name: 'n', type: 'github-releases', method: 'github-api', url: 'https://x', kind: 'release', org: 'Anthropic', productName: 'Claude Code' } as any
  assert.deepEqual(subjectsFor([{ source: src, title: 'v2.1.337' }], 'v2.1.337'), ['Anthropic', 'Claude Code', 'Claude'])
})

test('topic keywords match on word starts', () => {
  const topics = [{ name: 'APIs & SDKs', keywords: ['api', 'sdk'] }]
  assert.deepEqual(topicHits('The Gemini API adds steps', topics), ['api'])
  assert.deepEqual(topicHits('rapid progress', topics), [])
})

test('config/sources.json passes its own checks', () => {
  assert.deepEqual(checkSources(loadSources()), [])
})
