# The thin slice

This is the original plan from 5 December 2026. For the current layout and commands, see the [README](../README.md#run-it).

One command makes today's edition from real sources. The app shows it in the chosen design, and it reads offline. Nothing else yet.

Owner's decisions (2026-12-05): direction A, the marked proof. No X API and no Google API. The model that writes the edition is Claude Code run headless on this server (`claude -p`), behind an interface so an API key can replace it later.

## Layout of the repo

```
shared/     the Edition contract (edition.ts). Read-only for both tracks.
pipeline/   fetch, store, merge, rank, write. Node 24, TypeScript run directly, no build step.
web/        the app. SvelteKit 2, Svelte 5, adapter-node, installable PWA.
data/       runtime output, git-ignored: stet.db, editions/archive/, editions/manifest.json, texts/
config/     sources.json, topics.json, edition.json (depth, time). Hand-edited for now.
```

The two halves share the Edition JSON, defined in `shared/edition.ts` and checked by `validateEdition`. The app now reads the archive through `data/editions/manifest.json` (`shared/manifest.ts`). Neither side imports the other.

## Track P: pipeline (owns `pipeline/`, `config/`, `data/`)

Lift the proven code from `spikes/feeds/src` (read `spikes/feeds/REPORT.md` first). Do not edit the spikes.

Stages, each a module with a typed input and output, each runnable alone:

1. **Sources.** `config/sources.json` from the spike's list, with the fixes the spike found (xAI replacement pages, Latent Space AI News, dead smol.ai feed removed). Types in this slice: feed, listing page, markdown changelog, GitHub releases. X links and YouTube come later and must fit the same `fetchSource(source) -> items[]` seam.
2. **Fetch and store.** SQLite through `node:sqlite` at `data/stet.db`. Items keep a stable id, first-seen time, source, canonical URL, published time and precision, content hash. Conditional GET where the host supports it. A failed source is recorded and never stops the run. Polite: at most 6 requests at once, a generic User-Agent, no personal details.
3. **Noise.** The release rule from the report: drafts, prereleases, alpha/beta/rc/nightly/preview/canary tags, per-package monorepo releases and build-number tags are counted, not listed.
4. **Merge.** Cluster items in the window with the strong keys from the report (same canonical URL, one links to the other, product plus version, a rare shared outbound link, near-identical title within two days). Aggregators attach to a cluster but never join two. Keep the false-merge cases from the report as tests.
5. **Rank.** Score each cluster without a model: number of distinct first-party sources, source weight, Hacker News points for the primary URL, recency, match with `config/topics.json`. Keep the top 25 as candidates.
6. **Full text.** Fetch and extract the primary text of each candidate, and of the other sources in its cluster. Store texts under `data/texts/`. A candidate whose primary text cannot be fetched cannot become a story.
7. **Edit.** One model call sees the candidates (title, source, signals, first 600 characters) and returns which five or six are the edition, in order, and a short reason for cutting each of the others. `config/edition.json` sets the depth (number of stories).
8. **Write.** One model call per story. It receives only fetched text. It returns the story fields of the contract plus, for every factual sentence, a verbatim snippet from the fetched text that supports it.
9. **Judge.** Code, not a model, checks each story: every snippet is in the fetched text (after normalising whitespace and quotes); the delta is valid for its kind and names its subject in the first clause (the subject from the cluster's product or organisation must appear before the first struck or inserted phrase); length limits; no em dashes, no selling words; `validateEdition` passes. A story that fails gets one retry with the failures listed. A story that fails twice is moved to the trims with the reason "could not verify". The judge's result per story is in the file named by `provenance.file` in the manifest.
10. **Publish.** Compute the counts from the database, never by hand. Validate the edition, archive it and its provenance, then replace `manifest.json`. Edition numbers count up from the stored editions.

The writer:

- Interface `Writer { complete(system, prompt, jsonSchema): Promise<object> }`. First implementation: `claude -p` with `--output-format json`, `--json-schema`, `--tools ""`, `--system-prompt`, no session persistence, run from an empty working directory with settings sources disabled so no project or user instructions leak in. Read `claude --help` for the exact flags and test them. Time out and retry once.
- Style rules go in the system prompt: plain short sentences, concrete facts, no marketing words, lead with what changed, the delta rules from `design/DIRECTION.md` (amendment 1 especially).
- Model: the newest Opus through the `--model opus` alias. Record the model id reported by the CLI in the provenance file.

Commands: `pnpm edition` (the whole run), `pnpm edition --stage=<name>` (one stage), `pnpm edition --dry` (everything except model calls, for tests). A run prints one line per stage with counts and time.

Tests with `node --test`: the noise rule, the merge keys including the false-merge cases, the judge (a story with an unsupported sentence must fail), the contract validator. A slow twin for the merge: the spike's `analysis.json` clusters on the spike's cached data must be reproduced.

Done means: `pnpm edition` on this server produces a valid edition for today from live sources, every story passes the judge, and the run is repeatable.

## Track W: app (owns `web/`)

Read `PRODUCT.md`, `design/DIRECTION.md` (with its amendments), `design/directions/README.md` (the rules still hold), and the approved comp in `design/directions/marked-proof`. Lift its CSS and its marks code; do not redesign it. Apply the amendments.

Scope of this slice:

- **Today** at `/`: masthead and opener, the stories, expand and collapse, the end sign, what was cut, noise counts. Rendered on the server from the edition named in `data/editions/manifest.json`, so the first paint has the text.
- **Save**: one tap in the margin marks a story or a trim "stet". Stored on the device (IndexedDB, with a fallback), works offline, survives reload. A **Saved** screen at `/saved` lists what was saved, newest first, with the delta line and the source link.
- Navigation shows only what exists: Today and Saved. No dead tabs. Settings and "The rest" arrive when they are built.
- **Offline**: a service worker (SvelteKit's own `src/service-worker/index.ts`) precaches the shell and fonts and keeps the latest edition. With no network, Today shows the cached edition and says when it was fetched.
- **Installable**: manifest, icons drawn from the wordmark, theme colours, iOS meta tags. Standalone display.
- **States**, each designed in the same world and reachable in tests: no edition yet, edition older than a day, offline with a cached edition, offline with nothing cached, edition file invalid, saved list empty.
- **Desktop**: the same page composed for a wide screen. The margin stays the reader's space.
- **Dark scheme** follows the system. Same marks, same single colour meaning.

Bar:

- No layout shift: metric-matched fallback fonts, sizes reserved, marks drawn without moving text. Without JavaScript the page still reads, with struck words shown by CSS.
- 60fps: animate only transform, opacity and stroke; expand and collapse without layout thrash; no scroll listeners.
- Motion: the opener draws once per edition per device. Saving draws the circled stet in about 300ms. Expand and collapse ease out. Everything respects reduced motion.
- Accessibility: `del` and `ins` with labels, real buttons, visible focus, targets at least 44px, contrast per WCAG 2.2 AA, works at 200% text size.
- Weight: Today ships under 60 KB of JavaScript, compressed.
- No UI library, no CSS framework, no web fonts from a CDN.

Fixture: convert `design/edition/2026-12-05.json` to the contract in `shared/edition.ts` as `web/tests/fixtures/edition.json` (the delta segments follow amendment 1; keep the facts unchanged). The app must run on the fixture when `data/editions/latest.json` does not exist yet, and on the pipeline's real output when it does. `STET_DATA_DIR` sets the data folder.

Verification the track must leave behind:

- `pnpm check` (svelte-check, types) and unit tests for the delta rendering and the save store.
- A Playwright walk (`pnpm walk`) that visits every state above at 390 and 1280 wide, light and dark, takes a named screenshot of each into `web/shots/`, and fails on console errors, on horizontal overflow and on any layout shift after load. Use the Chromium already in `~/.cache/ms-playwright`; never download a browser. One browser at a time.
- `impeccable detect` clean on the built pages.

Done means: the walk passes, the screenshots have been looked at, and the app serves the real edition from the pipeline.

## Rules for both tracks

- Stay in your own folders. `shared/` is read-only; if the contract is wrong, say so in your report and do not change it.
- No git commands that change state. The harness commits.
- 2 cores, 3 GB RAM, 9 GB disk. No parallel builds. Keep installs small.
- Nothing global. Secrets never printed or written.
- Report straight: what works, what is untested, what you cut, with the command that proves each claim.
