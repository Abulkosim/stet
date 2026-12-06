# Stet

A daily briefing for people who build with AI.

Stet reads changelogs, release notes, blogs, feeds, posts and video channels about Claude, Codex, new models and agent tooling. Each morning it publishes a short edition: the few things that mattered, what changed, why it matters, and a link to the primary source. Everything it cut is listed below the edition with the reason, and the rest of what it saw (threads, videos, changelogs, repositories) is there to browse.

"Stet" is the proofreader's mark for "let it stand". The edition is what is left after the editing.

## How it works

```
pipeline/   reads the sources, merges repeats, ranks, writes and checks the edition
web/        the app: SvelteKit, installable, reads offline
shared/     the contract between them: edition.ts, manifest.ts, settings.ts, time.ts
config/     the defaults: sources, topics, edition settings (time zone, depth, window)
deploy/     systemd user units for the app and the schedule, and how to install them
data/       runtime output, not in git: stet.db, editions/, catalog.json, status.json, reader/
```

The pipeline writes an edition and its provenance to files named by their own digest, then replaces `data/editions/manifest.json`. The app reads only the manifest.

No sentence is published unless code found its supporting text in a fetched source and a second model, reading the source, agreed. A sentence that fails is cut; a story that cannot be mended is cut, and the cut list says so.

Stories are ordered by consequence: a change you must act on, then cost or access, then a new capability, then benchmarks and listings.

The reader's choices live in `data/reader/`, which only the app writes: the edition time and zone, the depth, topics, sources switched off or added, and links sent to be read. Changing anything needs the owner key (`STET_OWNER_KEY`); reading does not. The app answers only at the addresses it is told about (`STET_ORIGIN`, else this machine). `deploy/README.md` has the rest.

What it cannot do: follow X accounts (posts arrive through a recap feed and the links you send), summarise videos (they are listed), or sync saved stories between devices.

## Run it

Needs Node 24, pnpm, the `gh` CLI signed in (for GitHub release feeds) and the `claude` CLI signed in (it writes and checks the edition).

```
pnpm install
pnpm edition                      # build today's edition from live sources (about 4 to 7 minutes)
pnpm build
STET_DATA_DIR=$PWD/data STET_OWNER_KEY=$(openssl rand -hex 32) PORT=5311 HOST=127.0.0.1 pnpm start
```

To have the edition built every morning and the app kept running, install the units in `deploy/`.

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
- App: SvelteKit and Svelte. Controls are shadcn-svelte components on Bits UI, styled with Tailwind utilities and drawn in the design tokens.
- Posts are read through FxTwitter and vxTwitter; the recap feed is Latent Space AI News.
- Design process: the impeccable skill (critique, audit, detector) and the unslop rules.
- Reviews: Codex read the code, the screenshots and the edition; findings are in `docs/reviews/`.
