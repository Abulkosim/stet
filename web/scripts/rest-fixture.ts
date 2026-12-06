// The deeper layer of the design edition (Edition.rest) and the files the pipeline writes
// beside it (data/catalog.json, data/status.json, data/inbox/state.json), plus what the app
// writes (data/settings.json, data/inbox/links.jsonl), for the fixtures. Imported by
// make-fixture.ts.
//
// The posts link real X post ids picked from the Latent Space AI News feed (spikes/x),
// the videos real channels and ids (spikes/youtube), the changelogs and repositories the
// sources in config/sources.json. Their words are written for the fixture, not quoted.
// Made to be hard: long titles, a title that is one unbroken address, long names, posts
// that are part of a story, a section with more than it lists.

import type { RestItem, RestSection } from '../../shared/edition.ts';
import type { Catalog, RunStatus, InboxState, InboxLink, Settings, SourceStatus } from '../../shared/settings.ts';

// the window of the design edition: 2026-12-03T22:04Z to 2026-12-05T22:04Z
const at = (day: number, hh: number, mm: number) => `2026-12-0${day}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`;

type P = [handle: string, name: string, id: string, title: string, when: string, extra?: Partial<RestItem>];

// newest first, as the pipeline lists them
const posts: P[] = [
  ['ClaudeDevs', 'Claude Developers', '2128621165103186256', 'Claude Code 2.1.337 is out. Runs in auto mode that cannot check an action now exit 1 with is_error set, so a CI job stops instead of passing quietly', at(5, 21, 48), { kind: 'thread', storyId: 'claude-code-2-1-337' }],
  ['simonw', 'Simon Willison', '2125001984029921636', 'Tried the Gemini API change where earlier turns stay cached after you swap the tools mid-session. Cache hits held up on a 40-turn agent run', at(5, 20, 31), { storyId: 'gemini-mid-conversation-instructions' }],
  ['OpenAIDevs', 'OpenAI Developers', '2128203645791641664', 'Codex CLI 0.174.0: start a Cloud chat from your terminal with codex --cloud, then pick it up later with codex resume --cloud. What moved, in four posts', at(5, 19, 2), { kind: 'thread', storyId: 'codex-cli-0-174-0' }],
  ['GoogleAIStudio', 'Google AI Studio and the Gemini API developer team', '2128700412268839104', 'Prompt caching now keeps the turns before a tool change. No code change is needed; the discount shows on the next call', at(5, 18, 40), { storyId: 'gemini-mid-conversation-instructions' }],
  ['_philschmid', 'Philipp Schmid', '2128766079128473762', 'Qwen4-35B-A3B runs at 48 tokens a second on one 24 GB card with 4-bit weights. The exact llama-server command and the numbers I got', at(5, 17, 15), { kind: 'thread', storyId: 'qwen4-35b-a3b' }],
  ['bcherny', 'Boris Cherny', '2119873095129550880', 'Hooks can now block a tool call and hand the model a reason it reads. Three examples below, from a pre-commit check to a path allowlist', at(5, 16, 3), { kind: 'thread' }],
  ['theo', 'Theo', '2128344768203927826', 'After a week running three coding agents side by side on one repository, the one that asks the fewest questions is not the one that ships the fewest bugs.', at(5, 14, 50), { note: 'Part of the text read' }],
  ['AnthropicAI', 'Anthropic', '2128932614069444731', 'Our joint statement with OpenAI on moving to post-quantum cryptography, and the dates we are holding ourselves to', at(5, 13, 22), { storyId: 'openai-anthropic-cryptography' }],
  ['swyx', 'swyx', '2126352854394790172', 'New episode: the team behind the Model Context Protocol on remote servers, auth, and what breaks once a thousand clients connect at once', at(5, 12, 9) ],
  ['thsottiaux', 'Thibault Sottiaux', '2122929634916679820', 'Codex usage limits reset for everyone today. We also fixed the bug that counted long sessions twice', at(5, 10, 44) ],
  ['cognition', 'Cognition', '2128635493868814523', 'Devin can now open a pull request against a fork and keep it in step while review comments arrive', at(5, 9, 30), { kind: 'thread' }],
  ['rasbt', 'Sebastian Raschka', '2128927958647926911', 'A short reading list on mixture-of-experts routing, from the 2017 sparsely gated layer to this week\'s open releases, with what changed at each step', at(5, 8, 12), { kind: 'thread' }],
  ['alexalbert__', 'Alex Albert', '2119947045595398454', 'Small thing I like a lot: drop a file into a Claude project and it is searchable a few seconds later', at(5, 7, 1) ],
  ['cursor_ai', 'Cursor', '2123198346802450926', 'Background agents are now on every plan, two at a time on the free one', at(5, 6, 20) ],
  ['karpathy', 'Andrej Karpathy', '2128801170094221312', 'https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/1.24.0-rc.2 is the last release candidate before 1.24', at(5, 4, 55) ],
  ['OpenAIDevs', 'OpenAI Developers', '2128203669837595117', 'Responses API: background mode now streams reasoning summaries while the run is still going', at(5, 2, 37) ],
  ['ClaudeDevs', 'Claude Developers', '2128511920047378944', 'The Agent SDK for TypeScript 0.3.2 throws on is_error results by default. If your loop relied on the old behaviour, set throwOnError: false', at(5, 1, 18), { storyId: 'claude-code-2-1-337' }],
  ['simonw', 'Simon Willison', '2128450012983062528', 'llm-gemini 0.31 supports the new cached-turns behaviour. Upgrade with llm install -U llm-gemini', at(4, 23, 47) ],
  ['ollama', 'Ollama', '2128399871266365440', 'Qwen4 is on Ollama: ollama run qwen4:35b-a3b. Tool calling works out of the box', at(4, 22, 15), { storyId: 'qwen4-35b-a3b' }],
  ['vercel', 'Vercel', '2128331102480715776', 'AI SDK 7.1 adds steer(): correct an agent mid-run without waiting for the end of its turn', at(4, 21, 3), { storyId: 'ai-sdk-7-1' }],
  ['GoogleDeepMind', 'Google DeepMind', '2128290345761124352', 'MedGemma 2 is out, with a 4B model that reads chest X-rays and writes a draft report a radiologist can edit', at(4, 19, 40) ],
  ['huggingface', 'Hugging Face', '2128244410029277184', 'Spaces can now mount a persistent bucket, so a demo keeps its files across restarts', at(4, 18, 12) ],
  ['mistralai', 'Mistral AI', '2128201879012913152', 'Devstral 2 Small: open weights, 24B, Apache 2.0. Built for agents that edit real repositories', at(4, 16, 58), { kind: 'thread' }],
  ['zeddotdev', 'Zed', '2128170087236993024', 'Zed now speaks the Agent Client Protocol to Codex as well as Claude Code and Gemini CLI', at(4, 15, 30) ],
  ['LangChainAI', 'LangChain', '2128129987750563840', 'LangGraph Platform cron jobs are generally available. Schedule an agent run the way you would schedule a job', at(4, 14, 5) ],
  ['astral_sh', 'Astral', '2128099413227991040', 'uv 0.13 can lock and sync a workspace with 400 packages in under a second on a warm cache', at(4, 12, 49) ],
  ['jxnlco', 'Jason Liu', '2128068842251096064', 'If your evals all pass you are not testing the part that breaks. Write the case you are afraid of first', at(4, 11, 26) ],
  ['hamelhusain', 'Hamel Husain', '2128038271274201088', 'Free course notes on error analysis for LLM apps are up. Start with fifty traces and a spreadsheet, not a dashboard', at(4, 10, 2), { kind: 'thread' }],
  ['GeminiApp', 'Google Gemini', '2128007700297306112', 'Gemini CLI 0.24 adds a plan mode that writes the plan to a file before it touches your code', at(4, 8, 41) ],
  ['goose_oss', 'goose', '2127977129320411136', 'goose 1.19 runs recipes headless in CI, with a JSON report you can attach to the job', at(4, 7, 15) ],
  ['replicate', 'Replicate', '2127946558343516160', 'You can now deploy any Hugging Face model with one command and pay by the second', at(4, 5, 50) ],
  ['togethercompute', 'Together AI', '2127915987366621184', 'Qwen4-35B-A3B on Together: 0.20 dollars per million input tokens, 128k context', at(4, 4, 33), { storyId: 'qwen4-35b-a3b' }],
  ['Cloudflare', 'Cloudflare', '2127885416389726208', 'Workers AI now runs remote MCP servers with OAuth handled for you', at(4, 3, 4) ],
  ['nathanlambert', 'Nathan Lambert', '2127854845412831232', 'The open model gap is the smallest it has been. A chart and what I think it means for post-training budgets', at(4, 1, 47), { kind: 'thread' }],
  ['dwarkesh_sp', 'Dwarkesh Patel', '2127824274435936256', 'New episode on AI, jobs and the future of the economy. The part on junior engineers surprised me most', at(4, 0, 20) ],
  ['MatthewBerman', 'Matthew Berman', '2127793703459041280', 'Testing Qwen4-35B-A3B against three closed models on the same ten coding tasks. Video below', at(3, 23, 55), { storyId: 'qwen4-35b-a3b' }],
  ['aiDotEngineer', 'AI Engineer', '2127763132482146304', 'The AI Engineer Code Summit talks are up, all 48 of them, with slides', at(3, 23, 10) ],
  ['latentspacepod', 'Latent Space', '2127732561505251328', 'AINews for 4 December: Codex Cloud from the terminal, Qwen4 open weights, and a quiet day for frontier labs', at(3, 22, 40) ],
  ['ggerganov', 'Georgi Gerganov', '2127701990528356352', 'llama.cpp now loads Qwen4 MoE weights with the experts on the CPU and the rest on the GPU', at(3, 22, 21), { storyId: 'qwen4-35b-a3b' }],
  ['OpenAI', 'OpenAI', '2127671419551461376', 'We are moving our own systems to post-quantum key exchange by the first half of 2027', at(3, 22, 8), { storyId: 'openai-anthropic-cryptography' }],
];

const threads: RestSection = {
  kind: 'threads',
  items: posts.map(([handle, name, id, title, when, extra]) => ({
    id: `x-${id}`,
    title,
    source: name,
    kind: 'post',
    url: `https://x.com/${handle}/status/${id}`,
    published: when,
    by: `@${handle}`,
    ...extra,
  })),
  more: 46,
};

// one post sent by the reader
threads.items[9] = { ...threads.items[9], note: 'sent by you' };

const v = (id: string, channel: string, title: string, when: string, extra: Partial<RestItem> = {}): RestItem => ({
  id: `yt-${id}`,
  title,
  source: channel,
  kind: 'video',
  url: `https://www.youtube.com/watch?v=${id}`,
  published: when,
  note: 'Not transcribed',
  ...extra,
});

const videos: RestSection = {
  kind: 'videos',
  items: [
    v('sof3vW4mHTs', 'Anthropic', 'The making of Anthropic', at(5, 20, 0)),
    v('HyOg_PdrvGg', 'Google for Developers', 'How doctors and developers are using MedGemma', at(5, 17, 0)),
    v('GaPpzKrdoLk', 'Dwarkesh Patel', 'AI, jobs and the future of the economy', at(5, 15, 30)),
    v('q8VnTz0Bf2E', 'Theo - t3.gg', 'I ran three coding agents on the same repository for a week and here is what actually happened to the bugs', at(5, 11, 12)),
    v('k2RvP7mWx4A', 'AI Engineer', 'Remote MCP servers in production: auth, rate limits and the thousand-client problem, with the Model Context Protocol team', at(5, 9, 0)),
    v('Lm3dQ8sYt1c', 'Google DeepMind', 'Gemini API: keep the cache when the tools change', at(4, 18, 30), { storyId: 'gemini-mid-conversation-instructions' }),
    v('pW6bN9cKe5U', 'Matthew Berman', 'Qwen4-35B-A3B tested: is open weights finally enough for agents?', at(4, 2, 45), { storyId: 'qwen4-35b-a3b' }),
    v('Zx4fH1jLr8Q', 'Latent Space', 'Live: AINews roundup for the week, with questions from the chat', at(3, 23, 0), { note: 'Not transcribed, live' }),
  ],
  more: 0,
};

const c = (id: string, product: string, version: string, source: string, url: string, count: number, when: string, extra: Partial<RestItem> = {}): RestItem => ({
  id: `cl-${id}`,
  title: `${product} ${version}`,
  source,
  kind: url.includes('/releases/') ? 'release' : 'changelog',
  url,
  published: when,
  count,
  ...extra,
});

const changelogs: RestSection = {
  kind: 'changelogs',
  items: [
    c('claude-code', 'Claude Code', '2.1.338', 'anthropics/claude-code releases', 'https://github.com/anthropics/claude-code/releases/tag/v2.1.338', 3, at(5, 21, 30), { storyId: 'claude-code-2-1-337', versions: '2.1.336 to 2.1.338', summary: 'claude -p and SDK runs now end with is_error: true and exit 1 when auto mode could not check an action.' }),
    c('codex-cli', 'Codex CLI', '0.174.0', 'openai/codex releases', 'https://github.com/openai/codex/releases/tag/rust-v0.174.0', 2, at(5, 18, 2), { storyId: 'codex-cli-0-174-0', versions: '0.173.0 to 0.174.0', summary: 'Start a Cloud chat with codex --cloud and pick it up later with codex resume --cloud.' }),
    c('ai-sdk', 'AI SDK', '7.1.4', 'vercel/ai releases', 'https://github.com/vercel/ai/releases/tag/ai%407.1.4', 6, at(5, 16, 44), { storyId: 'ai-sdk-7-1', versions: '7.1.0 to 7.1.4', summary: 'Fix: tool call streaming no longer stalls when a provider sends an empty delta.' }),
    c('gemini-api', 'Gemini API', 'changelog, 5 December', 'Gemini API changelog', 'https://aistudio.google.com/docs/changelog', 1, at(5, 15, 0), { storyId: 'gemini-mid-conversation-instructions' }),
    c('claude-agent-sdk-typescript', 'Claude Agent SDK for TypeScript', '0.3.2', 'anthropics/claude-agent-sdk-typescript releases', 'https://github.com/anthropics/claude-agent-sdk-typescript/releases/tag/v0.3.2', 2, at(5, 13, 10)),
    c('ollama', 'Ollama', '0.14.2', 'ollama/ollama releases', 'https://github.com/ollama/ollama/releases/tag/v0.14.2', 4, at(5, 11, 0), { versions: '0.14.0 to 0.14.2', summary: 'New: ollama launch codex starts Codex against a local model.' }),
    c('uv', 'uv', '0.13.4', 'astral-sh/uv releases', 'https://github.com/astral-sh/uv/releases/tag/0.13.4', 2, at(5, 9, 30)),
    c('llama-cpp', 'llama.cpp', 'b7342', 'ggml-org/llama.cpp releases', 'https://github.com/ggml-org/llama.cpp/releases/tag/b7342', 31, at(5, 8, 0), { versions: 'b7312 to b7342' }),
    c('openai-api', 'OpenAI API', 'changelog, 4 December', 'OpenAI API changelog', 'https://developers.openai.com/api/docs/changelog', 2, at(4, 23, 0)),
    c('mcp-typescript-sdk', 'MCP TypeScript SDK', '1.24.0-rc.2', 'modelcontextprotocol/typescript-sdk releases', 'https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/1.24.0-rc.2', 2, at(4, 20, 15)),
    c('gemini-cli', 'Gemini CLI', '0.24.0', 'google-gemini/gemini-cli releases', 'https://github.com/google-gemini/gemini-cli/releases/tag/v0.24.0', 9, at(4, 18, 0), { versions: '0.23.0 to 0.24.0' }),
    c('openai-agents-python', 'OpenAI Agents SDK for Python', '0.9.1', 'openai/openai-agents-python releases', 'https://github.com/openai/openai-agents-python/releases/tag/v0.9.1', 1, at(4, 15, 20)),
    c('langgraph', 'LangGraph', '1.2.0', 'langchain-ai/langgraph releases', 'https://github.com/langchain-ai/langgraph/releases/tag/1.2.0', 3, at(4, 12, 0)),
    c('zed', 'Zed', '0.221.3', 'zed-industries/zed releases', 'https://github.com/zed-industries/zed/releases/tag/v0.221.3', 5, at(4, 10, 40)),
    c('goose', 'goose', '1.19.0', 'block/goose releases', 'https://github.com/block/goose/releases/tag/v1.19.0', 1, at(4, 7, 0)),
    c('cursor', 'Cursor', '2.4', 'Cursor changelog', 'https://cursor.com/changelog', 1, at(4, 2, 0)),
    c('opencode', 'opencode', '1.3.11', 'sst/opencode releases', 'https://github.com/sst/opencode/releases/tag/v1.3.11', 7, at(3, 23, 30)),
  ],
  more: 0,
};

const r = (repo: string, count: number, when: string, extra: Partial<RestItem> = {}): RestItem => ({
  id: `repo-${repo.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
  title: repo,
  source: 'GitHub',
  kind: 'repo',
  url: `https://github.com/${repo}`,
  published: when,
  count,
  ...extra,
});

const repos: RestSection = {
  kind: 'repos',
  items: [
    r('anthropics/claude-code', 6, at(5, 21, 30), { storyId: 'claude-code-2-1-337', versions: '2.1.336 to 2.1.338', summary: 'claude -p and SDK runs now end with is_error: true and exit 1 when auto mode could not check an action.' }),
    r('anthropics/claude-agent-sdk-typescript', 3, at(5, 13, 10)),
    r('openai/codex', 4, at(5, 18, 2), { storyId: 'codex-cli-0-174-0', versions: '0.173.0 to 0.174.0', summary: 'Start a Cloud chat with codex --cloud and pick it up later with codex resume --cloud.' }),
    r('QwenLM/Qwen4', 5, at(4, 20, 0), { storyId: 'qwen4-35b-a3b' }),
    r('modelcontextprotocol/typescript-sdk', 2, at(4, 20, 15)),
    r('ggml-org/llama.cpp', 3, at(5, 8, 0)),
    r('huggingface/text-generation-inference-benchmarks-for-mixture-of-experts', 2, at(4, 9, 0)),
    r('vercel/ai', 2, at(5, 16, 44), { storyId: 'ai-sdk-7-1', versions: '7.1.0 to 7.1.4', summary: 'Fix: tool call streaming no longer stalls when a provider sends an empty delta.' }),
  ],
  more: 3,
};

export const rest: RestSection[] = [threads, videos, changelogs, repos];

// ------------------------------------------------------------------ what the pipeline writes beside the edition

interface ConfigSource {
  id: string;
  name: string;
  type: string;
  kind: string;
  org?: string;
}

/**
 * The catalog: every configured source, with its health as of the design edition's run.
 * Most read cleanly; a few failed this run (one twice in a row, on the network); two are
 * flagged by the pipeline's health rule (failing: three runs or more in a row; quiet: nothing
 * for a week); one is switched off; two were added by the reader.
 */
export function catalog(sources: ConfigSource[]): Catalog {
  const ok = '2026-12-05T22:03:10Z';
  const failed: Record<string, [string, string | undefined]> = {
    'meta-ai-blog': ['http-404', '2026-12-01T06:40:00Z'],
    'xai-news-spacexsi': ['timeout', '2026-12-05T06:41:00Z'],
    'google-developers-blog': ['not-a-feed', '2026-12-05T06:40:00Z'],
  };
  // the pipeline's health rule, and how many runs in a row each failed
  const health: Record<string, Pick<SourceStatus, 'health' | 'failures'>> = {
    'meta-ai-blog': { health: 'failing', failures: 4 },
    'replicate-blog': { health: 'quiet' },
    'xai-news-spacexsi': { failures: 1 },
    'google-developers-blog': { failures: 1 },
  };
  failed['gh-block-goose'] = ['network', '2026-12-05T22:03:00Z'];
  health['gh-block-goose'] = { failures: 2 };
  const items: Record<string, number> = { 'gh-anthropics-claude-code': 3, 'gh-openai-codex': 2, 'claude-code-changelog-docs': 3, 'anthropic-news': 2, 'openai-news': 4, 'gh-ggml-org-llamacpp': 31, 'gh-vercel-ai': 14, 'huggingface-blog': 5, 'simonwillison': 11, 'latent-space': 3 };
  const out: SourceStatus[] = sources.map((s) => {
    const f = failed[s.id];
    const h = health[s.id];
    return {
      id: s.id,
      name: s.name,
      type: s.type,
      kind: s.kind,
      ...(s.org ? { org: s.org } : {}),
      on: s.id !== 'together-blog',
      added: false,
      ...(f ? (f[1] ? { lastOk: f[1] } : {}) : { lastOk: ok }),
      ...(f ? { lastError: f[0] } : {}),
      itemsInWindow: f || h?.health === 'quiet' ? 0 : (items[s.id] ?? (s.id.length % 4)),
      ...(h ?? {}),
    };
  });
  out.push(
    { id: 'x-links', name: 'X posts linked from Latent Space AI News', type: 'x-links', kind: 'post', on: true, added: false, lastOk: ok, itemsInWindow: 86 },
    { id: 'yt-anthropic', name: 'Anthropic', type: 'youtube', kind: 'video', org: 'Anthropic', on: true, added: false, lastOk: ok, itemsInWindow: 1 },
    { id: 'yt-google-for-developers', name: 'Google for Developers', type: 'youtube', kind: 'video', org: 'Google', on: true, added: false, lastOk: ok, itemsInWindow: 3 },
    { id: 'yt-ai-engineer', name: 'AI Engineer', type: 'youtube', kind: 'video', on: true, added: false, lastOk: ok, itemsInWindow: 2 },
    { id: 'yt-dwarkesh-patel', name: 'Dwarkesh Patel', type: 'youtube', kind: 'video', on: true, added: false, lastOk: '2026-12-02T06:40:00Z', lastError: 'http-500', itemsInWindow: 0 },
    { id: 'inbox', name: 'Links you sent', type: 'inbox', kind: 'post', on: true, added: false, lastOk: ok, itemsInWindow: 3 },
    { id: 'user-buttondown-swyx', name: 'swyx on Buttondown', type: 'feed', kind: 'post', on: true, added: true, lastOk: ok, itemsInWindow: 1 },
    { id: 'user-github-pydantic-pydantic-ai', name: 'pydantic/pydantic-ai', type: 'github', kind: 'release', on: true, added: true, itemsInWindow: 0 },
  );
  return {
    generatedAt: '2026-12-05T22:04:01Z',
    sources: out,
    limits: [
      'X accounts cannot be followed without the paid X API, so posts arrive two ways: through the Latent Space AI News feed, which links the ones that mattered, and through links you send.',
      'Videos are listed from each channel\'s feed but not transcribed from this server, so a video says only what its title and description say.',
      'Pages without a feed are read from their listing, so a post that never reaches the listing is missed.',
    ],
  };
}

export const status: RunStatus = {
  startedAt: '2026-12-05T21:40:12Z',
  finishedAt: '2026-12-05T22:04:01Z',
  ok: true,
  date: '2026-12-05',
  number: 1,
  nextDue: '2026-12-06T06:40:00Z',
  runId: '20261205T214012Z-3fa9c1',
};

export const failedStatus: RunStatus = {
  startedAt: '2026-12-06T06:40:00Z',
  finishedAt: '2026-12-06T06:52:31Z',
  ok: false,
  date: '2026-12-06',
  error: 'writer-timeout',
  runId: '20261206T064000Z-b81e07',
  attempts: 3,
  gaveUp: true,
  warnings: ['settings-invalid'],
};

/** Links the reader sent, as the app appends them (one JSON object per line). */
export const links: InboxLink[] = [
  { url: 'https://x.com/thsottiaux/status/2122929634916679820', addedAt: '2026-12-04T19:02:11Z' },
  { url: 'https://www.anthropic.com/engineering/writing-tools-for-agents', addedAt: '2026-12-05T08:15:40Z', note: 'for the hooks story' },
  { url: 'https://example-blog.dev/posts/a-very-long-path-that-goes-on/and-on/without-a-single-space-in-it-to-break-at-2026', addedAt: '2026-12-05T12:40:03Z' },
  { url: 'https://www.youtube.com/watch?v=k2RvP7mWx4A', addedAt: '2026-12-05T21:58:00Z' },
  { url: 'https://code.claude.com/docs/en/changelog', addedAt: '2026-12-05T22:10:31Z' },
  { url: 'https://blog.github.com/changelog/2026-12-04-require-expiring-user-tokens-for-new-github-apps-and-oauth-apps-ga-ga/', addedAt: '2026-12-05T22:12:09Z' },
  { url: 'https://www.youtube.com/watch?v=sof3vW4mHTs', addedAt: '2026-12-05T22:20:47Z' },
];

export const inboxState: InboxState = {
  links: {
    'https://x.com/thsottiaux/status/2122929634916679820': { status: 'read', edition: '2026-12-05' },
    'https://www.anthropic.com/engineering/writing-tools-for-agents': { status: 'read', edition: '2026-12-05', where: 'story', storyId: 'claude-code-hooks' },
    // read for the edition the walk shows (dated 6 December): linked to where each ended
    'https://code.claude.com/docs/en/changelog': { status: 'read', edition: '2026-12-06', where: 'story', storyId: 'claude-code-2-1-337' },
    'https://blog.github.com/changelog/2026-12-04-require-expiring-user-tokens-for-new-github-apps-and-oauth-apps-ga-ga/': { status: 'read', edition: '2026-12-06', where: 'cut', trimId: 'trim-github-changelog-new-github-apps-and-oauth-apps-require-expi-1' },
    'https://www.youtube.com/watch?v=sof3vW4mHTs': { status: 'read', edition: '2026-12-06', where: 'rest' },
    'https://example-blog.dev/posts/a-very-long-path-that-goes-on/and-on/without-a-single-space-in-it-to-break-at-2026': { status: 'failed', error: 'http-403' },
  },
};

/** What the reader changed: one topic off, one source off, two sources added. */
export function settings(topics: { name: string; keywords: string[] }[]): Settings {
  return {
    schemaVersion: 1,
    timezone: 'Asia/Tashkent',
    time: '07:00',
    depth: 6,
    topics: topics.map((t) => ({ name: t.name, keywords: t.keywords, on: t.name !== 'Research' })),
    sourcesOff: ['together-blog'],
    sourcesAdded: [
      { id: 'user-buttondown-swyx', name: 'swyx on Buttondown', type: 'feed', url: 'https://buttondown.com/swyx/rss', addedAt: '2026-12-04T10:00:00Z' },
      { id: 'user-github-pydantic-pydantic-ai', name: 'pydantic/pydantic-ai', type: 'github', url: 'https://github.com/pydantic/pydantic-ai', addedAt: '2026-12-05T21:30:00Z' },
    ],
  };
}
