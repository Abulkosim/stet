# Feeds spike: RSS, no-feed pages, repo changelogs, GitHub releases

Run it:

```sh
cd spikes/feeds && pnpm install
GH_TOKEN=$(gh auth token) node src/run.ts           # one run, appends to results.json
node src/analyze.ts                                 # regenerates the GENERATED section below + analysis.json
GH_TOKEN=$(gh auth token) node src/githubChecks.ts  # GitHub budget checks -> github-checks.json
```

`node src/run.ts --only=<id-substring>` runs a subset and writes to `cache/test-results.json` instead of `results.json`.
Node 24 runs the `.ts` files directly. Dependencies: `feedsmith` (RSS/Atom/RDF/JSON Feed), `@mozilla/readability` + `linkedom` (article text). No headless browser was needed.

Files:
- `sources.json`: every source with type, method and a note on why that URL.
- `results.json`: raw results of every run (items trimmed to 30 per source).
- `analysis.json`, `github-checks.json`: derived numbers.
- `src/fetchSource.ts`: `fetchSource(source) -> SourceResult { items[] }`. Never throws.
- `src/fullText.ts`: `fetchFullText(item, source) -> { ok, method, textLen, reason, pageTitle, pageDate, links }`.
- `src/fetchers/*`: one parser per method. `src/http.ts`: UA, timeouts, retries, conditional GET cache, concurrency.
- `cache/` (git-ignored): ETag/Last-Modified store, cached bodies, last-seen ids per source.

## Summary

Measured over 4 full runs, 10 minutes apart (21:32-22:04 UTC, 2026-12-05). Exact numbers are in the generated section; this summary repeats some of them.

- Sources tested: 74 entries. 20 RSS/Atom feeds, 15 pages without an advertised feed, 5 repo CHANGELOG.md files, 17 repos through the GitHub REST API, and the same 17 through `releases.atom`.
- 73 of 74 worked in all 4 runs. The one failure is `x.ai/news`: `HTTP 403` with a Cloudflare "Attention Required" page, in every run. We use spacexsi.com/news (same news, no challenge) and the Grok API release notes `.md` instead.
- Full text: 654 of 658 attempts ok (99%). All 336 page fetches through Readability worked. The 4 failures are one GitHub release (`aaif-goose/goose v1.62.0`) whose body is empty, in each run. No 403s, no JS-only pages, no paywalls hit among the 3 newest items of each source.
- Feed snippets are not enough: for feed items, the median extracted article was 7,786 chars against a 138-char snippet. Page text was more than 3x the snippet in 192 of 216 cases.
- Flaky: nothing. No source changed ok/fail between runs, no item count changed, no full-text result changed, no retries needed. 4 runs over 32 minutes on one evening is a small sample (see risks).
- Item ids: 1,704 (source, url) pairs seen across runs; 0 ids changed, 0 titles changed under the same id.
- Merge: 19 multi-source clusters in the last run with strong keys only. Two vendor-crossing stories (OpenAI + Anthropic joint statements) and release/changelog/docs joins for Claude Code, Codex, uv, Vercel AI SDK, anthropic-sdk-python, openai-agents-python, Gemini API.
- Dead source found: `news.smol.ai/rss.xml` answers 200 but its newest item is 2026-09-09. AINews moved to latent.space/news.

## No-feed pages: the method per page

Every page below was tried with plain HTTP and the `stet-spike/0.1` UA. All listing pages are server-rendered; none needed JS. Status, item counts and dates for each are in the generated tables.

| page asked for | what it really is now | method used | why this is the most stable option |
|---|---|---|---|
| anthropic.com/news | no feed (`/rss.xml`, `/news/rss.xml` 404) | `html-list`: anchors matching `/news/<slug>`, nearest `<time>` | Server-rendered. CSS classes are hashed, so we match only URL pattern + `<time>`. Backup: `sitemap.xml` (`anthropic-news-sitemap`) lists every URL, but `lastmod` is an edit time, not a publish time (many old posts share one bulk lastmod). Use the sitemap for discovery only. |
| anthropic.com/engineering | posts now live at `/research/<slug>` with an Engineering label | `html-list` on `/engineering`, pattern `/(engineering\|research)/<slug>` | Same markup as news. |
| claude.com/blog | 301 to `claude.com/resources/articles` | **RSS**: `claude.com/resources/articles/rss.xml` (`/blog/rss.xml` also redirects there) | Hidden feed. |
| Claude platform release notes | Mintlify docs | **Markdown**: `.../release-notes/overview.md` (listed in `platform.claude.com/llms.txt`) | One entry per `### <date>`. No HTML parsing. |
| Claude Code docs changelog | `code.claude.com/docs/en/changelog` | **Markdown**: `.../changelog.md`; versions are bold lines `**2.1.337**` followed by a date line | Better than the repo CHANGELOG.md because it carries release dates. |
| OpenAI Codex changelog | 302 to `learn.chatgpt.com/docs/changelog` (ChatGPT + Codex) | **RSS**: `developers.openai.com/codex/changelog/rss.xml` (302 to learn.chatgpt.com) | Hidden feed with full HTML entries. It is large (~5 MB, all history) but supports 304. Entry links are `#fragment`s on one page, so the feed entry is the primary text. |
| OpenAI API changelog | `platform.openai.com/docs/changelog` 301 to `developers.openai.com/api/docs/changelog` | **Markdown**: `.../changelog.md` (the page itself says `.md` variants exist) | Day headings `### Dec 3` take the year from `## December, 2026`. Several entries share one day anchor, so ids are date + position counted from the bottom. |
| cursor.com/changelog | | **RSS**: `cursor.com/changelog/rss.xml` | Hidden feed, not linked from `<head>`. |
| Gemini API changelog | `ai.google.dev/gemini-api/docs/changelog` 301 to `aistudio.google.com/docs/changelog` | **Markdown**: `aistudio.google.com/docs/changelog.md` | Entries carry explicit ids `{% id="12-04-2026" %}`. |
| xAI news | `x.ai/news` answers **403 Cloudflare challenge** ("Attention Required") to a non-browser client. `x.ai/robots.txt` points its sitemap at `spacexsi.com`. | `html-list` on `spacexsi.com/news` + **Markdown** `docs.grok.com/developers/release-notes.md` (docs.x.ai redirects there) | We did not try to get past the challenge. The same news is served at spacexsi.com without one. The API release notes `.md` has month headings with no year; the year is inferred and dates are month precision. |
| Meta AI blog (extra) | `ai.meta.com/blog/rss/` 301s to the homepage; no sitemap | `html-list` | Listing titles are unreliable (one card yields its category label "Open Source"); take the title from the article page's `og:title`. Article pages carry no machine-readable publish date. |
| AINews (smol.ai) | `news.smol.ai` 301s to `latent.space/news`. `news.smol.ai/rss.xml` still answers 200 but its newest item is 2026-09-09. | `html-list` on `latent.space/news/`; the same posts also arrive in the Latent Space RSS | A feed that answers 200 can be dead. Freshness must be checked, not just status. |

Rule of thumb that held for every page: try, in this order, (1) a feed (`/rss.xml`, `/feed`, `/atom`, or the redirect target's), (2) a `.md` variant or `llms.txt`, (3) the server-rendered listing matched by URL pattern, (4) `sitemap.xml` for discovery only. Take title and date from the article page's own metadata when the listing is weak.

## Generated results

Everything between the markers is written by `node src/analyze.ts` from `results.json`.

<!-- GENERATED:START -->

Runs: 4, first started 2026-12-05T21:32:23.383Z, last finished 2026-12-05T22:04:01.873Z (32 min span).
Run wall time (ms): 23149, 24906, 24750, 24260.

### feed: 20/20 sources ok in every run

| source | method | ok runs | HTTP | items | newest (age d) | net ms (median) | 304 works | new since prev run | error |
|---|---|---|---|---|---|---|---|---|---|
| openai-news | rss | 4/4 | 200 | 1447 | 2026-12-05 (0) | 138 | no validators | 0/0/0 |  |
| deepmind-blog | rss | 4/4 | 304,200 | 100 | 2026-12-01 (4) | 90 | yes, 3 cross-run | 0/0/0 |  |
| google-ai-blog | rss | 4/4 | 200 | 20 | 2026-12-03 (2) | 426 | no validators | 0/0/0 |  |
| google-developers-blog | rss | 4/4 | 200 | 20 | - (-) | 406 | no validators | 0/0/0 |  |
| google-research-blog | rss | 4/4 | 200 | 100 | 2026-12-04 (1) | 709 | no (validators ignored) | 0/0/0 |  |
| simonwillison | rss | 4/4 | 304 | 30 | 2026-12-05 (0) | 32 | yes, 4 cross-run | 0/0/0 |  |
| huggingface-blog | rss | 4/4 | 200 | 928 | 2026-12-04 (1) | 268 | no (validators ignored) | 0/0/0 |  |
| latent-space | rss | 4/4 | 200 | 20 | 2026-12-05 (0) | 377 | no (validators ignored) | 0/0/0 |  |
| langchain-blog | rss | 4/4 | 304 | 100 | 2026-12-04 (1) | 249 | yes, 4 cross-run | 0/0/0 |  |
| vercel-blog | rss | 4/4 | 304,200 | 100 | 2026-12-04 (1) | 415 | yes, 3 cross-run | 0/0/0 |  |
| github-changelog | rss | 4/4 | 200 | 10 | 2026-12-04 (0) | 179 | no validators | 0/0/0 |  |
| mistral-news | rss | 4/4 | 304 | 100 | 2026-12-03 (2) | 133 | yes, 4 cross-run | 0/0/0 |  |
| ollama-blog | rss | 4/4 | 200 | 64 | 2026-11-16 (19) | 519 | no validators | 0/0/0 |  |
| smol-ai-news | rss | 4/4 | 304 | 716 | 2026-09-09 (87) | 130 | yes, 4 cross-run | 0/0/0 |  |
| interconnects | rss | 4/4 | 304 | 20 | 2026-12-02 (3) | 183 | yes, 4 cross-run | 0/0/0 |  |
| mcp-blog | rss | 4/4 | 304 | 30 | 2026-11-24 (11) | 287 | yes, 4 cross-run | 0/0/0 |  |
| together-blog | rss | 4/4 | 304,200 | 100 | 2026-12-05 (0) | 263 | yes, 3 cross-run | 0/0/0 |  |
| cloudflare-ai | rss | 4/4 | 200 | 20 | 2026-12-01 (4) | 256 | no validators | 0/0/0 |  |
| zed-blog | rss | 4/4 | 200 | 144 | 2026-09-16 (80) | 275 | no (validators ignored) | 0/0/0 |  |
| replicate-blog | rss | 4/4 | 200 | 125 | 2026-11-03 (32) | 686 | no (validators ignored) | 0/0/0 |  |

### page: 14/15 sources ok in every run

| source | method | ok runs | HTTP | items | newest (age d) | net ms (median) | 304 works | new since prev run | error |
|---|---|---|---|---|---|---|---|---|---|
| ainews-latent-space | html-list | 4/4 | 200 | 27 | 2026-12-05 (0) | 352 | no (validators ignored) | 0/0/0 |  |
| anthropic-news | html-list | 4/4 | 200 | 22 | 2026-12-05 (0) | 381 | no validators | 0/0/0 |  |
| anthropic-news-sitemap | sitemap | 4/4 | 200 | 270 | 2026-12-05 (0) | 436 | no validators | 0/0/0 |  |
| anthropic-engineering | html-list | 4/4 | 200 | 23 | 2026-11-13 (22) | 337 | no validators | 0/0/0 |  |
| claude-blog | rss | 4/4 | 200 | 50 | 2026-12-03 (2) | 1017 | no validators | 0/0/0 |  |
| claude-platform-release-notes | md-dated | 4/4 | 200 | 176 | 2026-12-04 (1) | 454 | no validators | 0/0/0 |  |
| claude-code-changelog-docs | md-changelog | 4/4 | 304 | 453 | 2026-12-04 (1) | 63 | yes, 4 cross-run | 0/0/0 |  |
| codex-changelog | rss | 4/4 | 304 | 207 | 2026-12-04 (1) | 245 | yes, 4 cross-run | 0/0/0 |  |
| openai-api-changelog | md-dated | 4/4 | 304 | 204 | 2026-12-03 (2) | 166 | yes, 4 cross-run | 0/0/0 |  |
| cursor-changelog | rss | 4/4 | 200 | 50 | 2026-11-06 (29) | 245 | no validators | 0/0/0 |  |
| gemini-api-changelog | md-dated | 4/4 | 200 | 159 | 2026-12-04 (1) | 294 | no validators | 0/0/0 |  |
| xai-news | html-list | 0/4 | 403 | 0 | - (-) | 176 | - | 0/0/0 | cloudflare-challenge (HTTP 403) |
| xai-news-spacexsi | html-list | 4/4 | 200 | 34 | 2026-10-22 (44) | 842 | no validators | 0/0/0 |  |
| grok-api-release-notes | md-dated | 4/4 | 200 | 60 | 2026-11-01 (34) | 241 | no validators | 0/0/0 |  |
| meta-ai-blog | html-list | 4/4 | 200 | 10 | 2026-07-09 (149) | 2194 | no validators | 0/0/0 |  |

### repo-changelog: 5/5 sources ok in every run

| source | method | ok runs | HTTP | items | newest (age d) | net ms (median) | 304 works | new since prev run | error |
|---|---|---|---|---|---|---|---|---|---|
| claude-code-changelog | md-changelog | 4/4 | 304 | 453 | - (-) | 216 | yes, 4 cross-run | 0/0/0 |  |
| uv-changelog | md-changelog | 4/4 | 304 | 26 | 2026-12-04 (1) | 207 | yes, 4 cross-run | 0/0/0 |  |
| vercel-ai-changelog | md-changelog | 4/4 | 304 | 1210 | - (-) | 257 | yes, 4 cross-run | 0/0/0 |  |
| anthropic-sdk-python-changelog | md-changelog | 4/4 | 304 | 243 | 2026-12-03 (2) | 179 | yes, 4 cross-run | 0/0/0 |  |
| openai-agents-python-changelog | md-changelog | 4/4 | 304 | 7 | 2026-12-01 (4) | 222 | yes, 4 cross-run | 0/0/0 |  |

### github-releases: 17/17 sources ok in every run

| source | method | ok runs | HTTP | items | newest (age d) | net ms (median) | 304 works | new since prev run | error |
|---|---|---|---|---|---|---|---|---|---|
| gh-openai-codex | github-api | 4/4 | 200 | 30 (kept 1) | 2026-12-05 (0) | 3556 | yes | 0/0/0 |  |
| gh-anthropics-claude-code | github-api | 4/4 | 304,200 | 30 | 2026-12-04 (1) | 912 | yes, 1 cross-run | 0/0/0 |  |
| gh-anthropics-claude-agent-sdk-python | github-api | 4/4 | 304 | 30 | 2026-12-04 (1) | 445 | yes, 4 cross-run | 0/0/0 |  |
| gh-anthropics-claude-agent-sdk-typescript | github-api | 4/4 | 304 | 30 | 2026-12-04 (1) | 478 | yes, 4 cross-run | 0/0/0 |  |
| gh-anthropics-anthropic-sdk-python | github-api | 4/4 | 304 | 30 | 2026-12-03 (2) | 479 | yes, 4 cross-run | 0/0/0 |  |
| gh-openai-openai-agents-python | github-api | 4/4 | 304 | 30 (kept 23) | 2026-12-04 (1) | 468 | yes, 4 cross-run | 0/0/0 |  |
| gh-vercel-ai | github-api | 4/4 | 304 | 30 (kept 3) | 2026-12-04 (0) | 481 | yes, 4 cross-run | 0/0/0 |  |
| gh-langchain-ai-langgraph | github-api | 4/4 | 304 | 30 | 2026-12-01 (4) | 448 | yes, 4 cross-run | 0/0/0 |  |
| gh-ollama-ollama | github-api | 4/4 | 200 | 30 (kept 29) | 2026-12-05 (0) | 810 | yes | 0/0/0 |  |
| gh-ggml-org-llamacpp | github-api | 4/4 | 200 | 30 (kept 1) | 2026-12-05 (0) | 1127 | no (validators ignored) | 0/0/0 |  |
| gh-astral-sh-uv | github-api | 4/4 | 200 | 30 | 2026-12-04 (1) | 1251 | no (validators ignored) | 0/0/0 |  |
| gh-modelcontextprotocol-typescript-sdk | github-api | 4/4 | 304 | 30 | 2026-10-23 (43) | 430 | yes, 4 cross-run | 0/0/0 |  |
| gh-modelcontextprotocol-python-sdk | github-api | 4/4 | 304 | 30 (kept 24) | 2026-10-02 (64) | 430 | yes, 4 cross-run | 0/0/0 |  |
| gh-sst-opencode | github-api | 4/4 | 200 | 30 | 2026-12-04 (0) | 1451 | yes | 0/0/0 |  |
| gh-zed-industries-zed | github-api | 4/4 | 200 | 30 (kept 15) | 2026-12-02 (3) | 842 | yes | 0/0/0 |  |
| gh-google-gemini-gemini-cli | github-api | 4/4 | 304,200 | 30 (kept 7) | 2026-12-05 (0) | 460 | yes, 1 cross-run | 0/0/0 |  |
| gh-block-goose | github-api | 4/4 | 200 | 30 | 2026-12-04 (1) | 1471 | yes | 0/0/0 |  |

### github-releases-atom: 17/17 sources ok in every run

| source | method | ok runs | HTTP | items | newest (age d) | net ms (median) | 304 works | new since prev run | error |
|---|---|---|---|---|---|---|---|---|---|
| gha-openai-codex | github-atom | 4/4 | 304 | 10 (kept 0) | 2026-12-05 (0) | 512 | yes, 4 cross-run | 0/0/0 |  |
| gha-anthropics-claude-code | github-atom | 4/4 | 304 | 10 | 2026-12-04 (1) | 684 | yes, 4 cross-run | 0/0/0 |  |
| gha-anthropics-claude-agent-sdk-python | github-atom | 4/4 | 304 | 10 | 2026-12-04 (1) | 412 | yes, 4 cross-run | 0/0/0 |  |
| gha-anthropics-claude-agent-sdk-typescript | github-atom | 4/4 | 304 | 10 | 2026-12-04 (1) | 327 | yes, 4 cross-run | 0/0/0 |  |
| gha-anthropics-anthropic-sdk-python | github-atom | 4/4 | 304 | 10 | 2026-12-03 (2) | 311 | yes, 4 cross-run | 0/0/0 |  |
| gha-openai-openai-agents-python | github-atom | 4/4 | 304 | 10 (kept 4) | 2026-12-04 (1) | 538 | yes, 4 cross-run | 0/0/0 |  |
| gha-vercel-ai | github-atom | 4/4 | 304 | 10 (kept 0) | 2026-12-04 (0) | 3557 | yes, 4 cross-run | 0/0/0 |  |
| gha-langchain-ai-langgraph | github-atom | 4/4 | 304 | 10 | 2026-12-01 (4) | 589 | yes, 4 cross-run | 0/0/0 |  |
| gha-ollama-ollama | github-atom | 4/4 | 200 | 10 (kept 3) | 2026-12-05 (0) | 600 | yes | 0/0/0 |  |
| gha-ggml-org-llamacpp | github-atom | 4/4 | 304 | 10 (kept 0) | 2026-12-05 (0) | 795 | yes, 4 cross-run | 0/0/0 |  |
| gha-astral-sh-uv | github-atom | 4/4 | 200,304 | 10 | 2026-12-04 (1) | 648 | yes, 3 cross-run | 0/0/0 |  |
| gha-modelcontextprotocol-typescript-sdk | github-atom | 4/4 | 304 | 10 | 2026-10-23 (43) | 502 | yes, 4 cross-run | 0/0/0 |  |
| gha-modelcontextprotocol-python-sdk | github-atom | 4/4 | 304 | 10 | 2026-10-02 (64) | 525 | yes, 4 cross-run | 0/0/0 |  |
| gha-sst-opencode | github-atom | 4/4 | 304 | 10 | 2026-12-05 (0) | 1179 | yes, 4 cross-run | 0/0/0 |  |
| gha-zed-industries-zed | github-atom | 4/4 | 304 | 10 (kept 5) | 2026-12-05 (0) | 821 | yes, 4 cross-run | 0/0/0 |  |
| gha-google-gemini-gemini-cli | github-atom | 4/4 | 304 | 10 (kept 1) | 2026-12-05 (0) | 518 | yes, 4 cross-run | 0/0/0 |  |
| gha-block-goose | github-atom | 4/4 | 304 | 10 (kept 7) | 2026-12-04 (1) | 730 | yes, 4 cross-run | 0/0/0 |  |

### Flaky (result differs between runs)

- xai-news: ok in 0/4 runs (cloudflare-challenge (HTTP 403))

### Full text (3 newest kept items per source, every run)

Overall: 654/658 ok (99%).

| source type | ok / attempts | methods | median extracted chars vs feed snippet (readability only) | failures |
|---|---|---|---|---|
| feed | 240/240 | readability | 7786 vs 138 | - |
| page | 168/168 | readability, source-body, feed-content (fragment link) | 5675 vs 0 | - |
| repo-changelog | 60/60 | source-body | - | - |
| github-releases | 186/190 | github-api-body | - | empty body (gh-block-goose) |

Readability fetches: 336, ok 336. Page text was >3x the feed snippet in 192 of 216 cases that had a snippet: the feed alone is not enough to summarise.
Short extractions (ok but < 600 chars, check by hand): https://simonwillison.net/2026/Dec/4/talk-python/ (329), https://vercel.com/changelog/elastic-build-machines-can-now-select-a-14-vcpu-machine (558), https://www.anthropic.com/news/joint-statement-post-quantum-cryptography (475)

### html-list and sitemap: listing data vs the article page (last run)

| source | items checked | listing title == page og:title | listing date == page date (same day) | page has a publish date |
|---|---|---|---|---|
| google-developers-blog | 3 | 3/3 | 0/3 | 3/3 |
| ainews-latent-space | 3 | 3/3 | 3/3 | 3/3 |
| anthropic-news | 3 | 3/3 | 3/3 | 3/3 |
| anthropic-news-sitemap | 3 | 0/3 | 1/3 | 3/3 |
| anthropic-engineering | 3 | 2/3 | 3/3 | 3/3 |
| xai-news-spacexsi | 3 | 3/3 | 3/3 | 3/3 |
| meta-ai-blog | 3 | 3/3 | 0/3 | 0/3 |

### GitHub releases: noise and API vs atom (last run)

| repo | API items | prerelease flag | kept by rule | span of fetched releases (days) | releases/day | atom items | atom bodies | atom items the tag rule misses (API says prerelease) |
|---|---|---|---|---|---|---|---|---|
| openai/codex | 30 | 29 | 1 | 2.3 | 12.9 | 10 | 10/10 | 0 |
| anthropics/claude-code | 30 | 0 | 30 | 45.9 | 0.7 | 10 | 10/10 | 0 |
| anthropics/claude-agent-sdk-python | 30 | 0 | 30 | 67.1 | 0.4 | 10 | 10/10 | 0 |
| anthropics/claude-agent-sdk-typescript | 30 | 0 | 30 | 45.9 | 0.7 | 10 | 10/10 | 0 |
| anthropics/anthropic-sdk-python | 30 | 0 | 30 | 76.1 | 0.4 | 10 | 10/10 | 0 |
| openai/openai-agents-python | 30 | 7 | 23 | 149.9 | 0.2 | 10 | 10/10 | 0 |
| vercel/ai | 30 | 0 | 3 | 0.0 | 720.0 | 10 | 10/10 | 0 |
| langchain-ai/langgraph | 30 | 0 | 30 | 43.3 | 0.7 | 10 | 10/10 | 0 |
| ollama/ollama | 30 | 1 | 29 | 90.7 | 0.3 | 10 | 10/10 | 0 |
| ggml-org/llama.cpp | 30 | 29 | 1 | 2.1 | 14.3 | 10 | 10/10 | 0 |
| astral-sh/uv | 30 | 0 | 30 | 93.7 | 0.3 | 10 | 10/10 | 0 |
| modelcontextprotocol/typescript-sdk | 30 | 0 | 30 | 25.0 | 1.2 | 10 | 10/10 | 0 |
| modelcontextprotocol/python-sdk | 30 | 6 | 24 | 323.1 | 0.1 | 10 | 10/10 | 1 |
| sst/opencode (repo moved, 301 followed) | 30 | 0 | 30 | 54.9 | 0.5 | 10 | 10/10 | 0 |
| zed-industries/zed | 30 | 15 | 15 | 62.9 | 0.5 | 10 | 10/10 | 0 |
| google-gemini/gemini-cli | 30 | 23 | 7 | 35.0 | 0.9 | 10 | 10/10 | 0 |
| block/goose (repo moved, 301 followed) | 30 | 0 | 30 | 155.6 | 0.2 | 10 | 10/10 | 0 |

- run 2026-12-05T21:32:23.383Z: REST requests sent 25, answered 304: 13, answered 200: 12; rate-limit "used" went up by 16 (limit 5000/h, remaining 4914).
- run 2026-12-05T21:42:46.938Z: REST requests sent 27, answered 304: 13, answered 200: 14; rate-limit "used" went up by 18 (limit 5000/h, remaining 4886).
- run 2026-12-05T21:53:12.359Z: REST requests sent 27, answered 304: 15, answered 200: 12; rate-limit "used" went up by 16 (limit 5000/h, remaining 4870).
- run 2026-12-05T22:03:37.612Z: REST requests sent 27, answered 304: 13, answered 200: 14; rate-limit "used" went up by 18 (limit 5000/h, remaining 4982).

### Repo changelog: what is new since an older version of the file

- anthropics/claude-code CHANGELOG.md at commit 26fdd00 (2026-11-19T01:13:49Z) had 444 versions; HEAD has 453. New: 2.1.337, 2.1.336, 2.1.335, 2.1.334, 2.1.333, 2.1.332, 2.1.331, 2.1.330, 2.1.329. Old versions whose text changed: none.
- New item ids per run vs the previous run (all sources): 0, 0, 0.

### Hacker News (Algolia) lookups, last run

| url | HTTP | ms | hits | exact URL matches | best (points / comments) |
|---|---|---|---|---|---|
| https://www.anthropic.com/news/claude-3-family | 200 | 328 | 1 | 1 | 1016 / 683 |
| https://openai.com/index/joint-statement-recent-advances-cryptography | 200 | 358 | 2 | 2 | 89 / 3 |
| https://www.anthropic.com/news/joint-statement-cryptography | 200 | 486 | 1 | 1 | 663 / 524 |
| https://deepmind.google/blog/cellgemma-predicting-cell-responses-to-help-accelerate-cancer-research/ | 200 | 742 | 0 | 0 | - |
| https://claude.com/resources/articles/understanding-the-business-value-of-claude-code | 200 | 358 | 0 | 0 | - |
| https://huggingface.co/blog/MultiverseComputingCAI/ash-a-compact-robot-model | 200 | 294 | 0 | 0 | - |
| https://simonwillison.net/2026/Dec/5/joint-statement-from-openai-and-anthropic/ | 200 | 715 | 0 | 0 | - |
| https://mistral.ai/news/mistral-crash-dynamics/ | 200 | 757 | 1 | 1 | 176 / 19 |
| https://cursor.com/changelog/voice-chat | 200 | 317 | 0 | 0 | - |

### Item identity across runs

- (source, url) pairs seen: 1704; pairs whose id changed between runs: 0.
- ids whose title changed between runs: 0.
- same URL used by several items in one source (URL alone is not an id there): 5 e.g. openai-api-changelog https://developers.openai.com/api/docs/changelog#nov-24 x2; openai-api-changelog https://developers.openai.com/api/docs/changelog#nov-17 x2; openai-api-changelog https://developers.openai.com/api/docs/changelog#oct-30 x3; openai-api-changelog https://developers.openai.com/api/docs/changelog#oct-16 x2.

### Merge clusters on the last run

Corpus: 228 items from the last 10 days (atom and sitemap duplicates excluded). Edges: 54 strong, 14 weak.

Strong keys only, aggregators not allowed to bridge: 19 multi-source clusters.

1. keys: product+version, title-similarity (weak)
  - [claude-code-changelog-docs] claude-code 2.1.337 (2026-12-04) https://code.claude.com/docs/en/changelog#21337
  - [claude-code-changelog] claude-code 2.1.337 (no date) https://github.com/anthropics/claude-code/blob/HEAD/CHANGELOG.md#21337
  - [gh-anthropics-claude-code] v2.1.337 (2026-12-04) https://github.com/anthropics/claude-code/releases/tag/v2.1.337
2. keys: product+version, title-similarity (weak)
  - [claude-code-changelog-docs] claude-code 2.1.336 (2026-12-03) https://code.claude.com/docs/en/changelog#21336
  - [claude-code-changelog] claude-code 2.1.336 (no date) https://github.com/anthropics/claude-code/blob/HEAD/CHANGELOG.md#21336
  - [gh-anthropics-claude-code] v2.1.336 (2026-12-03) https://github.com/anthropics/claude-code/releases/tag/v2.1.336
3. keys: product+version, title-similarity (weak)
  - [claude-code-changelog-docs] claude-code 2.1.335 (2026-12-03) https://code.claude.com/docs/en/changelog#21335
  - [claude-code-changelog] claude-code 2.1.335 (no date) https://github.com/anthropics/claude-code/blob/HEAD/CHANGELOG.md#21335
  - [gh-anthropics-claude-code] v2.1.335 (2026-12-03) https://github.com/anthropics/claude-code/releases/tag/v2.1.335
4. keys: shared-outbound-link, near-identical-title
  - [openai-news] Joint statement from OpenAI and Anthropic on recent advances in cryptography (2026-12-05) https://openai.com/index/joint-statement-recent-advances-cryptography
  - [anthropic-news] Joint statement from Anthropic and OpenAI on recent advances in cryptography (2026-12-05) https://www.anthropic.com/news/joint-statement-cryptography
  - + corroborated by [simonwillison] Quoting Joint statement from OpenAI and Anthropic https://simonwillison.net/2026/Dec/5/joint-statement-from-openai-and-anthropic/
5. keys: near-identical-title
  - [openai-news] Joint statement on transition to post-quantum cryptography (2026-12-02) https://openai.com/index/joint-statement-post-quantum-cryptography
  - [anthropic-news] Joint statement on transition to post-quantum cryptography (2026-12-02) https://www.anthropic.com/news/joint-statement-post-quantum-cryptography
6. keys: shared-outbound-link
  - [google-ai-blog] Introducing mid-conversation instructions in the Gemini API (2026-12-03) https://blog.google/innovation-and-ai/technology/developers-tools/gemini-api-mid-conversation-updates/
  - [gemini-api-changelog] Mid-conversation system instructions (Public Preview): The Interactions API now supports systeminput (2026-12-03) https://aistudio.google.com/docs/changelog#12-03-2026
7. keys: shared-outbound-link
  - [vercel-blog] AI SDK 7.1 (2026-12-03) https://vercel.com/blog/ai-sdk-7-1
  - [vercel-ai-changelog] vercel-ai 7.1.0 (no date) https://github.com/vercel/ai/blob/HEAD/packages/ai/CHANGELOG.md#710
8. keys: product+version
  - [claude-code-changelog-docs] claude-code 2.1.334 (2026-12-01) https://code.claude.com/docs/en/changelog#21334
  - [gh-anthropics-claude-code] v2.1.334 (2026-12-01) https://github.com/anthropics/claude-code/releases/tag/v2.1.334
9. keys: product+version
  - [claude-code-changelog-docs] claude-code 2.1.333 (2026-11-30) https://code.claude.com/docs/en/changelog#21333
  - [gh-anthropics-claude-code] v2.1.333 (2026-11-30) https://github.com/anthropics/claude-code/releases/tag/v2.1.333
10. keys: product+version, shared-outbound-link
  - [codex-changelog] Codex CLI Release: 0.174.0 (2026-12-04) https://developers.openai.com/codex/changelog/#github-release-468588976
  - [gh-openai-codex] 0.174.0 (2026-12-04) https://github.com/openai/codex/releases/tag/rust-v0.174.0
11. keys: product+version, shared-outbound-link, title-similarity (weak)
  - [uv-changelog] uv 0.13.13 (2026-12-04) https://github.com/astral-sh/uv/blob/HEAD/CHANGELOG.md#01313
  - [gh-astral-sh-uv] 0.13.13 (2026-12-04) https://github.com/astral-sh/uv/releases/tag/0.13.13
12. keys: product+version, shared-outbound-link, title-similarity (weak)
  - [uv-changelog] uv 0.13.12 (2026-12-01) https://github.com/astral-sh/uv/blob/HEAD/CHANGELOG.md#01312
  - [gh-astral-sh-uv] 0.13.12 (2026-12-01) https://github.com/astral-sh/uv/releases/tag/0.13.12
13. keys: product+version, shared-outbound-link, title-similarity (weak)
  - [uv-changelog] uv 0.13.11 (2026-12-01) https://github.com/astral-sh/uv/blob/HEAD/CHANGELOG.md#01311
  - [gh-astral-sh-uv] 0.13.11 (2026-12-01) https://github.com/astral-sh/uv/releases/tag/0.13.11
14. keys: product+version
  - [vercel-ai-changelog] vercel-ai 7.1.1 (no date) https://github.com/vercel/ai/blob/HEAD/packages/ai/CHANGELOG.md#711
  - [gh-vercel-ai] ai@7.1.1 (2026-12-04) https://github.com/vercel/ai/releases/tag/ai%407.1.1
15. keys: product+version
  - [anthropic-sdk-python-changelog] anthropic-sdk-python 2.17.0 (2026-12-03) https://github.com/anthropics/anthropic-sdk-python/blob/HEAD/CHANGELOG.md#2170-2026-12-03
  - [gh-anthropics-anthropic-sdk-python] v2.17.0 (2026-12-03) https://github.com/anthropics/anthropic-sdk-python/releases/tag/v2.17.0
16. keys: product+version
  - [anthropic-sdk-python-changelog] anthropic-sdk-python 2.16.0 (2026-12-01) https://github.com/anthropics/anthropic-sdk-python/blob/HEAD/CHANGELOG.md#2160-2026-12-01
  - [gh-anthropics-anthropic-sdk-python] v2.16.0 (2026-12-01) https://github.com/anthropics/anthropic-sdk-python/releases/tag/v2.16.0
17. keys: product+version
  - [anthropic-sdk-python-changelog] anthropic-sdk-python 2.15.0 (2026-11-30) https://github.com/anthropics/anthropic-sdk-python/blob/HEAD/CHANGELOG.md#2150-2026-11-30
  - [gh-anthropics-anthropic-sdk-python] v2.15.0 (2026-11-30) https://github.com/anthropics/anthropic-sdk-python/releases/tag/v2.15.0
18. keys: product+version, shared-outbound-link
  - [openai-agents-python-changelog] openai-agents-python 0.26.2 (2026-12-01) https://github.com/openai/openai-agents-python/blob/HEAD/CHANGELOG.md#0262-2026-12-01
  - [gh-openai-openai-agents-python] v0.26.2 (2026-12-01) https://github.com/openai/openai-agents-python/releases/tag/v0.26.2
19. keys: product+version, shared-outbound-link
  - [openai-agents-python-changelog] openai-agents-python 0.26.1 (2026-11-30) https://github.com/openai/openai-agents-python/blob/HEAD/CHANGELOG.md#0261-2026-11-30
  - [gh-openai-openai-agents-python] v0.26.1 (2026-11-30) https://github.com/openai/openai-agents-python/releases/tag/v0.26.1

Aggregator -> primary links (corroboration only): 4.
- [simonwillison] Quoting Joint statement from OpenAI and Anthropic -> [openai-news] Joint statement from OpenAI and Anthropic on recent advances in crypto (links-to)
- [latent-space] [AINews] NSA, Frontier Labs, and Hyperscalers Raise Highest Alert to M -> [cloudflare-ai] Post-quantum cryptography is still safe (links-to)
- [latent-space] [AINews] NSA, Frontier Labs, and Hyperscalers Raise Highest Alert to M -> [cloudflare-ai] Post-quantum cryptography is still safe (shared-outbound-link)
- [latent-space] [AINews] Amazon Ergo 1.1T-A55B: new US Open Weights Leader... beating  -> [interconnects] Podcast #21: Amazon's Ergo Open Model, US-China Gap Check-In, Escalati (shared-outbound-link)

#### False-merge risks measured

- If aggregators may bridge (naive union on strong keys): largest cluster has 3 items from 3 sources, vs 3 with the rule. Its members:
  keys: title-similarity (weak), shared-outbound-link, near-identical-title, links-to
    - [openai-news] Joint statement from OpenAI and Anthropic on recent advances in cryptography (2026-12-05) https://openai.com/index/joint-statement-recent-advances-cryptography
    - [simonwillison] Quoting Joint statement from OpenAI and Anthropic (2026-12-05) https://simonwillison.net/2026/Dec/5/joint-statement-from-openai-and-anthropic/
    - [anthropic-news] Joint statement from Anthropic and OpenAI on recent advances in cryptography (2026-12-05) https://www.anthropic.com/news/joint-statement-cryptography
- Pairs that shared only an asset URL (icon sprite, image) and would have merged without the asset filter: 2. e.g. [deepmind-blog] CellGemma: Predicting cell responses to help accelerate canc <> [google-ai-blog] Introducing mid-conversation instructions in the Gemini API via https://blog.google/static/blogv2/images/icons.svg?version=pr20261202-2024; [deepmind-blog] CellGemma: Predicting cell responses to help accelerate canc <> [google-ai-blog] The latest AI news we announced in November 2026 via https://blog.google/static/blogv2/images/icons.svg?version=pr20261202-2024
- Roundup posts inside primary sources (link to many stories, should be treated like aggregators): [google-ai-blog] The latest AI news we announced in November 2026
- If weak keys (title similarity, entity in title) also merge: largest cluster has 4 items.
- Weak-only pairs (would need a strong key or a human to confirm): 6. Examples:
  - title-similarity 0.50: [simonwillison] Quoting Joint statement from OpenAI and Anthropic <> [anthropic-news] Joint statement from Anthropic and OpenAI on recent advances in crypto
  - entity-in-title qwen-4: [huggingface-blog] Welcome Qwen 4: Cutting-edge intelligence on-device <> [vercel-blog] Qwen4-35B-A3B now available on AI Gateway
  - entity-in-title gemini-4: [latent-space] How Gemini 4 Put Google DeepMind Back at the Frontier — Melvin Johnson <> [gemini-api-changelog] Durable implicit caching (SSD) for Gemini 4 models: Gemini 4 models ca
  - entity-in-title gemini-4: [latent-space] How Gemini 4 Put Google DeepMind Back at the Frontier — Melvin Johnson <> [gemini-api-changelog] Gemini 4 Live (gemini-4-live): Released Gemini 4 Live (gemini-4-live) 
  - entity-in-title gemini-4: [latent-space] How Gemini 4 Put Google DeepMind Back at the Frontier — Melvin Johnson <> [gemini-api-changelog] Gemini 4 Argon deprecation: gemini-4-argon is deprecated.
  - entity-in-title glm-5.4: [vercel-blog] GLM 5.4 now available on AI Gateway <> [mistral-news] GLM-5.4 is now available on Mistral Cloud, on day zero.
- Same title, different items, same source: 4. e.g. "not much happened today" x24 in smol-ai-news; "codex app" x9 in codex-changelog; "chatgpt for ios" x4 in codex-changelog; "updated the chat-latest snapshot, which points to the latest model available in chatgpt for plus, pro, business and enterprise users." x2 in openai-api-changelog
- Same version string, different products (why the key is product+version, not version): 0

<!-- GENERATED:END -->

## What failed, with the exact error

- `xai-news` (`https://x.ai/news`): `HTTP 403`, body title "Attention Required! | Cloudflare". Same for `x.ai/sitemap.xml`. 4 of 4 runs. Not worked around on purpose. Alternative used: `spacexsi.com/news` (x.ai's robots.txt names spacexsi.com as its sitemap host) and `docs.grok.com/developers/release-notes.md`.
- Full text `https://github.com/aaif-goose/goose/releases/tag/v1.62.0`: release body is empty (`empty body`). Not a fetch problem; the item has no text to summarise. Rule: an empty release is listed as "release, no notes", never summarised.
- `smol-ai-news`: not a failure by status (200, 716 items, 304 works) but dead: newest item 2026-09-09, and `news.smol.ai` itself 301s to `latent.space/news`. Replaced by `ainews-latent-space`.
- `google-developers-blog`: RSS items carry no `pubDate`. Dates must come from the article page (`article:published_time`, present on 3 of 3 checked pages).
- `meta-ai-blog`: listing works but one card's title came out as its category label ("Open Source"); article pages carry no machine-readable publish date (0 of 3). Date only from the listing.
- Parser problems found and fixed during the spike (worth keeping as tests): `news.smol.ai` RSS is not sorted newest-first; `vercel/ai` releases come back in created order, not published order; a CHANGELOG bullet mentioning a date was taken as the version's date until body dates were limited to short lines; the GitHub API ETag differs by `Accept` header, so a probe with another `Accept` never gets a 304; an icon sprite URL (`blog.google/static/blogv2/images/icons.svg`) inside article HTML linked a DeepMind post to a Gemini API post as "shared outbound link".

## Repo changelogs: "what is new since last run"

Each version is an item with id `source:v<version>` and a `contentHash`. A run stores the ids it saw in `cache/state.json`; new = ids not in the previous set; edited = same id, different hash.

Between our 4 runs no source published anything new (0, 0, 0 new ids), so the run-to-run diff was empty. To show detection on real data, each run also diffs `anthropics/claude-code` CHANGELOG.md at HEAD against the file 10 commits back (fetched by commit SHA). Result is in the generated section: 9 new versions (2.1.329 to 2.1.337), 0 edited old versions.

The repo CHANGELOG.md for claude-code has no dates. `code.claude.com/docs/en/changelog.md` has the same versions with dates, and the GitHub release has a timestamp. Join by `product + version`.

## GitHub releases

- REST (authenticated) and `releases.atom` both worked for 17 of 17 repos in all runs, including two moved repos (`sst/opencode`, `block/goose` -> `aaif-goose/goose`), where the API answers 301 and fetch follows it.
- Atom limits: newest 10 only, no `prerelease` flag (the tag rule has to guess: it missed 1 of 10 for `modelcontextprotocol/python-sdk`), no release id. It needs no token and answered 304 to a conditional GET.
- Noise, measured: `openai/codex` 29 of 30 fetched releases are prereleases, ~13 per day; `ggml-org/llama.cpp` ~14 builds per day; `vercel/ai` published 30 releases within one minute (one per package of the monorepo; 70 in 24 h per github-checks.json); `google-gemini/gemini-cli` 23 of 30 are nightlies/previews.
- Rule (implemented in `src/fetchers/github.ts`): drop drafts; drop `prerelease: true`; drop tags matching `alpha|beta|rc|nightly|preview|canary|snapshot|-pre|-dev`; monorepo: keep only the configured main package (`ai@x.y.z`); build-number repos (`bNNNN`): count per day, never list. If page 1 has no stable release, call `/releases/latest` (codex and llama.cpp stable releases were at position 8 of the listing on the day measured; GitHub's "latest" is useless for `vercel/ai`, where it returned `@ai-sdk/zai`).
- Budget: each run sent ~25-27 REST requests; 13-15 got 304. The rate-limit counter rose 16-18 per run. That is consistent with GitHub's documented rule that authenticated 304s are free, but the token is shared with other processes on this machine, so the counter is an upper bound. GraphQL fetched 10 releases for all 17 repos in one query for a cost of 1 point (github-checks.json). For ~100 repos per day: 1 GraphQL query of cost ~1-6, or 100 REST calls (2% of the 5,000/hour limit). Unauthenticated REST is 60/hour: not enough for 100 repos.

## Hacker News

`hn.algolia.com/api/v1/search?query=<url>&restrictSearchableAttributes=url`, no key, 250-760 ms per call. Exact canonical-URL match works: the control URL (Claude 3 launch) returns 1,016 points; today's Anthropic joint statement returned 663 points / 524 comments in the last run, the OpenAI copy of the same statement 89 / 3. Use it as a corroboration signal on the shortlist only. Note the score moved between runs (613 -> 663 points): store it with a timestamp.

## Merge keys (proposal)

Strong keys merge items into one story:
1. **Same canonical URL**: https, lower-case host, no `www.`, no tracking params (`utm_*`, `ref`, ...), no trailing slash, no fragment (except changelog anchors, where the fragment is the entry).
2. **A links to B**: one item's outbound links (from feed content or the fetched article) contain the other's canonical URL.
3. **product + version**: tags normalised (`v2.1.337`, `rust-v0.174.0`, `ai@7.1.1` -> product from config + `x.y.z`). Never version alone.
4. **Rare shared outbound link**: both items link to the same non-trivial URL that at most 3 items in the window link to. Asset URLs (svg/png/css/js) and site roots excluded.
5. **Near-identical title** (token Jaccard >= 0.8) within 2 days, across two primary sources.

Weak keys only suggest a merge (show as "related", or ask the editor): title Jaccard >= 0.5 within 3 days; same model/product name + version in both titles within 7 days.

Aggregators (Simon Willison, Latent Space/AINews, smol.ai, roundup posts such as "The latest AI news we announced in November") attach to a cluster as corroboration but never connect two clusters.

Real clusters from the last run (full list in the generated section):
1. OpenAI news "Joint statement from OpenAI and Anthropic on recent advances in cryptography" + Anthropic news "Joint statement from Anthropic and OpenAI ..." (shared outbound link + near-identical title), corroborated by Simon Willison (links to the OpenAI URL) and by HN (663 points on the Anthropic URL).
2. OpenAI news + Anthropic news "Joint statement on transition to post-quantum cryptography" (identical title, same day, different URLs). Only the title key catches it.
3. Claude Code 2.1.337: docs changelog entry + repo CHANGELOG.md entry + GitHub release v2.1.337 (product+version). Same for 2.1.336 and 2.1.335.
4. Codex CLI 0.174.0: Codex changelog RSS entry + GitHub release `rust-v0.174.0` (product+version + shared link).
5. Gemini API mid-conversation instructions: Google blog post + Gemini API changelog entry of 2026-12-03 (shared link to `aistudio.google.com/docs/mid-conversation-instructions`).
6. Vercel blog "AI SDK 7.1" + `packages/ai/CHANGELOG.md` 7.1.0 (shared link).

False-merge risks, all seen in today's data:
- **Asset links**: a shared `icons.svg` sprite joined a DeepMind CellGemma post with a Gemini API post. Fixed by excluding asset URLs.
- **Roundup posts in primary feeds**: Google's November roundup links to many stories and would chain them together. Treat as aggregator.
- **Aggregators**: an AINews issue links to a Cloudflare post-quantum post and to many others; Simon Willison's quote post shares links with a Cloudflare post that is a related but different story. Allowing them to bridge creates chains.
- **Entity-in-title is too broad**: "Gemini 4" matches a Latent Space interview, a caching change, a model launch and a deprecation in one week. "GLM-5.4 on Vercel" and "GLM-5.4 on Mistral" are the same model but two different events.
- **Same title, different items in one source**: "Codex app" x9 and "ChatGPT for iOS" x4 in the Codex changelog feed, "not much happened today" x24 in smol.ai. Never merge on title inside one source, and never use the title in an id.

## Item identity

Rules are in the design section. Measured: 0 id changes and 0 title changes across 4 runs. The one source where the URL is not unique per item is the OpenAI API changelog (several entries share `#nov-24`), which is why its ids are date + position from the bottom. Unverified: how ids behave when a vendor rewrites a whole changelog page or changes a feed's guid scheme; we only saw 32 minutes of history.

## Recommended design for the production fetcher

**Config, not code, per source.** A source is one JSON object: `{id, type, method, url, htmlUrl?, linkPattern?, exclude?, split?, product?, titleVersion?, repo?, mainPackage?, rollup?, role?}` (see `sources.json`). Seven methods cover every source tested: `rss`, `html-list`, `sitemap`, `md-dated`, `md-changelog`, `github-api`, `github-atom`. Adding a source is adding an object; a new method is needed only for a new kind of page. Each new source gets one `--only=<id>` run and a look at its first 5 items before it goes live.

**Scheduling.** One daily run before the edition, plus a cheap refresh every 1-2 hours for fast movers (vendor changelogs, GitHub releases, vendor news), since 304s cost almost nothing. A full run of 74 sources plus ~170 full-text fetches took 23-25 s on this 2-core box with ~460 MB peak RSS in a test run (run wall times are in the generated section).

**Caching and conditional GET.** Store ETag and Last-Modified per URL plus the last body. Send `If-None-Match` / `If-Modified-Since`; on 304 parse the cached body. Many hosts send no validators or ignore them (see the "304 works" column), so also hash the body and skip parsing when the hash is unchanged. Full text: fetch once per item id; refetch only when the item's `contentHash` changes.

**Politeness.** Generic UA (`stet-spike/0.1` here, later `stet/<version> (+https://<site>/bot)`), at most 6 requests in flight and 2 per host, 30 s timeout, 2 retries with backoff on network errors, 5xx and 429 (respect `Retry-After`, capped). Respect robots.txt (all paths used here are allowed). Never try to get past a bot challenge: mark the source blocked and use the alternative (x.ai -> spacexsi.com + docs.grok.com).

**Failure handling.**
- A source fails when: non-2xx/304, a challenge page, a parse error, or 0 items. Keep the last good items; alert after 2 consecutive failed runs.
- A source is stale when its newest item is older than its usual cadence (store a per-source median gap). `smol-ai-news` answers 200 with a 3-month-old newest item: status alone does not catch a dead feed.
- Schema drift on `html-list`: alert when item count drops by more than half or no item has a date.
- Full text: if the page fetch fails or extracts < 200 chars, fall back to the feed's own full content when it has one, otherwise mark the item "not fetched" and keep it out of summaries.

**Item model.** `{id, sourceId, title, url (original), canonicalUrl, published, datePrecision, summaryText, contentText, inlineIsPrimary, links[], product?, version?, prerelease?, noise?, contentHash}`.

**Identity.** Feed: `source + hash(guid)` (guid, else canonical URL). Listing/sitemap: `source + hash(canonical URL)`. GitHub: numeric release id. Versioned changelog: `source + version`. Dated changelog with titled entries: `source + month + slug(title)`. Dated changelog with untitled entries (OpenAI API, Claude platform): `source + date + position counted from the bottom of that date`, so new entries added on top of the same date do not shift old ids. Title edits never change an id except in the titled-changelog case (Grok release notes). `contentHash` separately detects edited entries.

**GitHub releases.**
- Use authenticated GraphQL: one query for all repos (`releases(first:10)` with `isPrerelease`, body, date). It cost 1 point for 17 repos (github-checks.json). 100 repos is ~2-6 queries a day, effectively free. REST fallback: 1 request per repo with ETag; 304s did not count against the limit in our runs. 100 repos x 24 hourly refreshes = 2,400 requests/day worst case, under 5,000/hour. Unauthenticated REST is 60/hour: not enough. `releases.atom` needs no token and supports 304, but has only the newest 10, no prerelease flag, and the tag rule must guess.
- Noise rule: drop drafts; drop `prerelease: true`; drop tags matching `alpha|beta|rc|nightly|preview|canary|snapshot|-pre|-dev`; for monorepos (`vercel/ai`) keep only the configured main package (`ai@x.y.z`); for build-number repos (`llama.cpp` `bNNNN`) never list builds, count them per day. If a repo has no stable release on the first page, call `/releases/latest`.
- Join each release to its changelog entry by `product + version`. The repo CHANGELOG.md of claude-code has no dates; the release or the docs changelog provides them.

**Merge.** See the merge section. Strong keys merge; weak keys only suggest; aggregators attach but never bridge.

**HN.** Look up only the URLs that make the edition's shortlist (Algolia, ~250-700 ms per call, no key). Treat as a signal, not a source.

## Measured vs assumed

Measured (from `results.json`, `github-checks.json`): every status, item count, date, timing, 304 behaviour, full-text result, HN count, cluster and id-stability figure in this file.

Assumed, not verified:
- That the 4 runs (32 minutes, one evening, one IP) represent day-to-day reliability. Rate limiting, Cloudflare rules and page redesigns over weeks were not observed.
- That `releases.atom` has no rate limit (no rate-limit headers were returned; not load-tested).
- That GitHub does not count authenticated 304s against the limit (GitHub documents this; our counter is shared with other processes).
- That the html-list parsers survive redesigns. They avoid class names, but a redesign can still drop `<time>` or change URL patterns.
- That GraphQL `releases(first:10)` is enough for repos with ~14 releases/day (codex, llama.cpp); for those, page further or use `/releases/latest`.
- Run 1 used a slightly older build: full-text outbound links were added and the llama.cpp roll-up rule was fixed before run 2; the asset-link filter was added to `extractLinks` after run 4 (the analysis applies the same filter to stored data).

## Open risks

- x.ai blocks non-browser clients. We depend on spacexsi.com, which is not a documented feed.
- Feeds can die silently (smol.ai). Need per-source freshness alerts, not only status checks.
- Several pages are 1-5 MB per fetch (Codex changelog RSS ~5 MB with all history, Claude Code changelog `.md` ~1.5 MB, OpenAI news RSS 1,447 items). Fine daily with 304s; wasteful without. Some hosts send no validators at all (anthropic.com, openai.com, claude.com, cursor.com, Gemini/Grok docs), so we refetch them in full every time.
- Dates: some sources give only month precision (Grok release notes), some none (repo CHANGELOG.md, Google Developers RSS), sitemap `lastmod` is not a publish date. Need a "first seen" timestamp on every item as the fallback.
- Listing titles can be wrong (Meta). Use the article page's `og:title` for html-list sources.
- Untitled changelog entries (OpenAI API, Claude platform) get titles from their first sentence; ids use position within a date, which breaks if a vendor inserts an entry below an existing one on the same date.
