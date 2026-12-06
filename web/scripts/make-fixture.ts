// Converts the design edition (design/edition/2026-12-05.json) to the contract in
// shared/edition.ts and writes web/tests/fixtures/edition.json; and writes the deltas of
// the kinds the edition does not use (a removal, words that stand) to
// web/tests/fixtures/kinds.json, which the walk sets on two of its stories.
// The facts are unchanged. Two things are edited, as the review asked:
// - each delta is rewritten subject first (amendment 1), as segments;
// - the sentences of `why` are reordered so the one a reader acts on comes first,
//   as in the approved comp.
// Run: node scripts/make-fixture.ts

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { validateEdition, type Delta, type DeltaSegment, type Edition } from '../../shared/edition.ts';
import { validateSettings, validateInboxLink } from '../../shared/settings.ts';
import { validateCatalog, validateRunStatus, validateInboxState } from '../src/lib/settings/files.ts';
import { rest, catalog, status, failedStatus, links, inboxState, settings } from './rest-fixture.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = JSON.parse(readFileSync(resolve(here, '../../design/edition/2026-12-05.json'), 'utf8'));

const T = (s: string): DeltaSegment => ({ t: 'text', s });
const K = (s: string): DeltaSegment => ({ t: 'keep', s });
const D = (s: string): DeltaSegment => ({ t: 'del', s });
const I = (s: string): DeltaSegment => ({ t: 'ins', s });

// Subject first; reading the sentence without the struck words gives the new state.
// An insertion is a whole phrase that starts with its verb (amendment 8).
const deltas: Record<string, { kind: 'changed' | 'added'; segments: DeltaSegment[] }> = {
  'openai-anthropic-cryptography': {
    kind: 'changed',
    segments: [T('OpenAI and Anthropic moved their own post-quantum migration '), D('from several years out'), T(' '), I('to the first half of 2027'), T('.')],
  },
  'claude-code-2-1-337': {
    kind: 'added',
    segments: [T('Claude Code 2.1.337 '), I('now exits 1 with `is_error: true`'), T(' in `claude -p` and SDK runs when auto mode could not check an action.')],
  },
  'gemini-mid-conversation-instructions': {
    kind: 'changed',
    segments: [T('Gemini API '), D('invalidates the cache'), T(' '), I('keeps earlier turns cached'), T(' when instructions or tools change mid-session.')],
  },
  'codex-cli-0-174-0': {
    kind: 'added',
    segments: [T('Codex CLI 0.174.0 '), I('can now start a Cloud chat with `codex --cloud`'), T(' and reopen one with `codex resume --cloud`.')],
  },
  'qwen4-35b-a3b': {
    kind: 'added',
    segments: [T('Alibaba '), I('released Qwen4-35B-A3B'), T(', the first open-weight Qwen4 model, under Apache 2.0.')],
  },
  'ai-sdk-7-1': {
    kind: 'changed',
    segments: [T('In AI SDK 7.1, a user who spots a problem mid-run '), D('waits until the end of the turn'), T(' '), I('can correct the agent with `steer()`'), T('.')],
  },
};

// Sentence order for `why`, by index into the original sentences.
const whyOrder: Record<string, number[]> = {
  'openai-anthropic-cryptography': [1, 0, 2],
  'gemini-mid-conversation-instructions': [1, 0, 2],
};

function sentences(s: string): string[] {
  return s.split(/(?<=[.!?])\s+(?=[A-Z`])/);
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

const edition: Edition = {
  schemaVersion: 1,
  number: src.edition.number,
  date: src.edition.date,
  // the design edition's times are UTC; London is on UTC in December, and has a zone name
  timezone: 'Europe/London',
  generatedAt: src.edition.window.to,
  window: src.edition.window,
  counts: {
    sourcesRead: src.edition.counts.sourcesRead,
    itemsSeen: src.edition.counts.itemsSeen,
    routine: src.edition.counts.releaseNoise,
    kept: src.stories.length,
    cut: src.trims.length + src.edition.counts.releaseNoise,
    // every other item seen was another report of a story or a cut item, folded into it
    merged: src.edition.counts.itemsSeen - src.stories.length - src.trims.length - src.edition.counts.releaseNoise,
  },
  stories: src.stories.map((s: any) => {
    const order = whyOrder[s.id];
    const parts = sentences(s.whyItMatters);
    if (order && order.length !== parts.length) throw new Error(`why of ${s.id} has ${parts.length} sentences`);
    return {
      id: s.id,
      topic: s.topic,
      headline: s.headline,
      delta: deltas[s.id],
      why: order ? order.map((i) => parts[i]).join(' ') : s.whyItMatters,
      whatChanged: s.whatChanged,
      details: s.details,
      ...(s.quote ? { quote: s.quote } : {}),
      primary: s.primary,
      alsoIn: s.alsoIn,
      ...(s.discussion
        ? { discussion: { points: s.discussion.hnPoints, comments: s.discussion.hnComments, url: s.discussion.hnUrl } }
        : {}),
      evidence: s.evidence,
      readMinutes: s.readMinutes,
    };
  }),
  trims: src.trims.map((t: any, i: number) => ({
    id: `trim-${slug(`${t.source} ${t.title}`)}-${i + 1}`,
    title: t.title,
    source: t.source,
    kind: t.kind,
    url: t.url,
    ...(t.published ? { published: t.published } : {}),
    why: t.why,
  })),
  noise: src.noise,
  rest,
};

// The kinds the edition does not use, on the stories whose facts they state. A struck
// phrase is always gone (shared/edition.ts), so the removal is written to read whole
// without it: Codex 0.174.0 dropped the exception, `codex exec` now honours the
// configured approvals in new chats too (whatChanged of codex-cli-0-174-0).
const kinds: Record<string, Delta> = {
  'codex-cli-0-174-0': {
    kind: 'removed',
    segments: [T('Codex CLI 0.174.0 applies your approval settings to `codex exec`'), D(', except in new chats'), T('.')],
  },
  'qwen4-35b-a3b': {
    kind: 'stands',
    segments: [T("Alibaba's Qwen4-35B-A3B "), K('stays under Apache 2.0'), T(', like the Qwen models before it.')],
  },
};

const problems = validateEdition(edition);
const withKinds = { ...edition, stories: edition.stories.map((s) => (kinds[s.id] ? { ...s, delta: kinds[s.id] } : s)) };
problems.push(...validateEdition(withKinds).map((p) => `with the kinds: ${p}`));
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
// the files the pipeline and the app write beside the edition (data/catalog.json and so on)
const config = (f: string) => JSON.parse(readFileSync(resolve(here, '../../config', f), 'utf8'));
const files: Record<string, { body: unknown; problems: string[] }> = {
  'catalog.json': { body: catalog(config('sources.json')), problems: [] },
  'status.json': { body: status, problems: [] },
  'status-failed.json': { body: failedStatus, problems: [] },
  'inbox-state.json': { body: inboxState, problems: [] },
  'settings.json': { body: settings(config('topics.json').topics), problems: [] },
};
files['catalog.json'].problems = validateCatalog(files['catalog.json'].body);
files['status.json'].problems = validateRunStatus(files['status.json'].body);
files['status-failed.json'].problems = validateRunStatus(files['status-failed.json'].body);
files['inbox-state.json'].problems = validateInboxState(files['inbox-state.json'].body);
files['settings.json'].problems = validateSettings(files['settings.json'].body);
for (const [f, { problems: p }] of Object.entries(files)) problems.push(...p.map((x) => `${f}: ${x}`));
for (const l of links) problems.push(...validateInboxLink(l).map((x) => `links.jsonl: ${x}`));
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
for (const [f, { body }] of Object.entries(files)) writeFileSync(resolve(here, '../tests/fixtures', f), JSON.stringify(body, null, 2) + '\n');
writeFileSync(resolve(here, '../tests/fixtures/links.jsonl'), links.map((l) => JSON.stringify(l)).join('\n') + '\n');
console.log(`wrote ${Object.keys(files).join(', ')} and links.jsonl: valid`);
const out = resolve(here, '../tests/fixtures/edition.json');
writeFileSync(out, JSON.stringify(edition, null, 2) + '\n');
console.log(`wrote ${out}: ${edition.stories.length} stories, ${edition.trims.length} trims, ${rest.map((r) => `${r.items.length} ${r.kind}`).join(', ')}, valid`);
const kindsOut = resolve(here, '../tests/fixtures/kinds.json');
writeFileSync(kindsOut, JSON.stringify({ stories: kinds }, null, 2) + '\n');
console.log(`wrote ${kindsOut}: ${Object.values(kinds).map((d) => d.kind).join(', ')}`);
