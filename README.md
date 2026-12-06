# Stet

A daily briefing for people who build with AI.

Stet reads changelogs, release notes, blogs and feeds about Claude, Codex, new models and agent tooling. Each morning it publishes a short edition: the few things that mattered, what changed, why it matters, and a link to the primary source. Everything it cut is listed below the edition with the reason.

"Stet" is the proofreader's mark for "let it stand". The edition is what is left after the editing.

## How it works

```
pipeline/   reads the sources, merges repeats, ranks, writes and checks the edition
web/        the app: SvelteKit, installable, reads offline
shared/     the contract between them: edition.ts and manifest.ts
config/     sources, topics, edition settings (time zone, depth, window)
data/       runtime output, not in git: stet.db, editions/manifest.json, editions/archive/
```

The pipeline writes an edition and its provenance to files named by their own digest, then replaces `data/editions/manifest.json`. The app reads only the manifest.

No sentence is published unless code found its supporting text in a fetched source and a second model, reading the source, agreed. A story that fails is rewritten or cut, and the cut list says so.

## Run it

Needs Node 24, pnpm, the `gh` CLI signed in (for GitHub release feeds) and the `claude` CLI signed in (it writes and checks the edition).

```
pnpm install
pnpm edition                      # build today's edition from live sources (about 4 to 7 minutes)
pnpm build
STET_DATA_DIR=$PWD/data PORT=5311 HOST=127.0.0.1 pnpm start
```

`pnpm dev` runs the app on a fixture edition with no pipeline.

## Check it

```
pnpm test        # pipeline and app unit tests
pnpm check       # types
pnpm walk        # drives the built app in a browser through every state and width
node pipeline/scripts/probe-writer.ts 2   # after any claude CLI upgrade: no account detail reaches the model
```

## Read next

- `PRODUCT.md`: who it is for and what it promises.
- `DESIGN.md` and `design/DIRECTION.md`: the design system as built, and the direction with its amendments.
- `docs/JOURNAL.md`: what was tried, measured and decided, by date.
- `docs/known-issues.md`: what is not done or not tested.
- `docs/reviews/`: the reviews this build answered.

## Credits

- Type: Literata, Schibsted Grotesk and Fragment Mono, self-hosted under the SIL Open Font License.
- Pipeline: `feedsmith` (feeds), `@mozilla/readability` and `linkedom` (article text), Node's built-in SQLite. Hacker News points come from the Algolia HN search API.
- App: SvelteKit and Svelte.
- Design process: the impeccable skill (critique, audit, detector) and the unslop rules.
- Reviews: Codex read the code, the screenshots and the edition; findings are in `docs/reviews/`.
