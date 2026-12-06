# Contributing

Stet is a daily briefing for people who build with AI: a pipeline that reads sources and writes a short, checked edition, and a web app that shows it. Bugs and requests go to [issues](https://github.com/Abulkosim/stet/issues/new/choose); vulnerabilities go to [SECURITY.md](SECURITY.md).

## Scope and rules

- Every sentence of a story cites a passage. Code checks that the passage is in the fetched text and that recognised numbers, versions and flags are in the same source; the verifier, a second model, judges whether the passage supports the sentence. A failing draft is rewritten or shortened and checked again; if no version passes, the story is left out. Do not add a path around the judge (`pipeline/src/stages/judge.ts`) or the verifier (`verify.ts`).
- Stet writes only from text it fetched, and each story labels how much of its primary source was read. Every story links its primary source.
- Stet's own fetching goes through `pipeline/src/net.ts`: public addresses only, each redirect checked. Credentials go only to the URLs they are for. Model calls go through the `claude` CLI, which Stet does not control.
- Only the app writes `data/reader/`; the pipeline reads it. The two meet in `shared/`, and the app reads an edition only through `data/editions/manifest.json`.
- Changing settings and sources, sending links and managing devices need an owner session. Reading the edition, Settings and the recent links does not, and neither does saving.
- No telemetry in Stet's code. Stet asks the `claude` CLI to keep the account's details out of the model's context through an undocumented setting; after a CLI upgrade, run `node pipeline/scripts/probe-writer.ts 2` to check it still holds.
- One reader per installation. Saves stay on the device that made them.
- Copy is plain and short. Name the thing or the action. No marketing words.

## Prerequisites

- Node.js 24 and pnpm 12.16.1 (pinned in `package.json`).
- For a real edition: the `claude` CLI signed in. The `gh` CLI signed in or `GH_TOKEN` set is optional; without it, GitHub release feeds use the anonymous limit of 60 requests an hour.
- For the browser walk and the README pictures: a Chromium under `~/.cache/ms-playwright`, or `STET_CHROMIUM` set to one. The scripts never download a browser; `pnpm --dir web exec playwright-core install chromium` fetches the one that matches.

## Run

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` serves the app on http://localhost:5310 (`pnpm dev --port 5320` for another port). With no `STET_DATA_DIR` it reads `data/` at the top of the repository, and until the pipeline has published there (`data/editions/manifest.json`) it shows the fixture edition in `web/tests/fixtures/`.

A real edition: `pnpm edition` writes `data/`. `pnpm edition --dry` still fetches live sources but uses fake models, works on a copy of the data folder, publishes nothing and prints where the copy is. `pipeline/src/cli.ts` lists the other flags (one stage, a resumed run, another clock).

## Test

```sh
pnpm test     # pipeline and app unit tests
pnpm check    # types and Svelte checks for the web project
pnpm build
pnpm walk     # drives the built app in Chromium
```

CI checks types, runs the unit tests, builds the app and runs the server tests on every pull request. The browser walk is not in CI; run it locally for a change the app shows. `pnpm test` needs no internet access, no accounts and no data folder (some tests open sockets on loopback); two pipeline tests are skipped when there is no `data/`. The walk runs named scenarios (Today, The rest, Saved, Settings, Share, offline, no JavaScript and others; `pnpm walk --only=rest,settings` runs some) at widths of 320, 390, 768, 1280 and 1600 in light and dark. Some of its checks read the local edition when there is one. A change to the pipeline needs a test that fails first. A change the app shows needs a claim in `web/tests/walk.ts` or `walk-widen.ts`; the walk writes its screenshots to `web/shots/`, which is not in git.

A change to the owner key, sessions, origins or `server.js` also needs the server end-to-end test. It starts the real server, alone and behind a small proxy, on ports 5314 to 5319, against a built copy of the app outside this tree:

```sh
E2E=$(mktemp -d)/stet && git worktree add "$E2E" && (cd "$E2E" && pnpm install --frozen-lockfile && pnpm build)
cd web && STET_E2E_WEB="$E2E/web" node --test tests/e2e/server.e2e.ts
```

Never commit a real owner key, a session file, a GitHub token, or anything from `data/reader/`.

## Layout

```
pipeline/src/        cli.ts, run.ts, stages/ (fetch to publish), net.ts, writer/
pipeline/test/       unit tests and recorded fixtures
web/src/routes/      Today, The rest, Saved, Settings, Share, and the API
web/src/lib/server/  the owner key, sessions, origins, the one writer of data/reader/
web/tests/           unit tests, the walk, fixtures
shared/              the edition, manifest and settings contracts
config/              default sources, topics and edition settings
deploy/              systemd user units and how to install them
design/, DESIGN.md   the design direction and the system as built
docs/                known issues, the journal, reviews, README pictures
```

## Design work

The design was made with the [impeccable](https://impeccable.style) tool. Its project settings are in `.impeccable/`. The tool itself is not in git: `npx impeccable install` puts its skills and hooks back in `.claude/`, `.agents/` and `.codex/`, which are ignored. Nothing else needs it; `web/scripts/make-icons.ts` only skips the provenance note it would write into each icon.

Read `DESIGN.md` and `design/DIRECTION.md` before changing how anything looks.

## README pictures

The pictures in `docs/images/` come from the real app. To make them again after a design change, serve a copy of a data folder on a spare port and run the script against it:

```sh
SHOTS=$(mktemp -d) && cp -r data/. "$SHOTS" && rm -f "$SHOTS"/reader/writer.lock.db* "$SHOTS"/reader/sessions.json
pnpm build
(cd web && STET_DATA_DIR="$SHOTS" STET_OWNER_KEY=any-made-up-key-of-24-characters-or-more HOST=127.0.0.1 PORT=5312 node server.js) &
STET_OWNER_KEY=any-made-up-key-of-24-characters-or-more pnpm --dir web readme-shots http://127.0.0.1:5312
```

Then stop the server. The script signs in to show Settings and signs out at the end. It opens one story's details: the first that fits a phone screen, or the one named by `STET_SHOT_STORY=<story id>`. Read that story, and look at every picture, before you commit them. The pictures in the README are of the edition of 6 December 2026.

## Two examples

**Adding a source.** Add an entry to `config/sources.json` next to ones of the same `type`, with an `id` no other source has. The shape, with made-up values:

```json
{ "id": "example-blog", "name": "Example blog", "type": "feed", "method": "rss", "url": "https://blog.example.org/feed.xml", "kind": "blog", "org": "Example", "weight": 1.0 }
```

Run `pnpm edition --dry` and check that the `fetch` line does not list its id after "failed:". In the pull request, say what the source covers that the others miss. A source can also be added in Settings without changing the repository.

**Reporting an editorial bug.** Give the edition's date, the exact sentence, the link to its source and the passage of the source that the sentence gets wrong or does not support. For example: "Edition of 6 December 2026, the GitHub token story, details: 'Expiring user tokens were already on by default for new apps, but registrants could opt out until now.' Source: the GitHub changelog post of 4 December 2026. Its passage: 'Starting January 5, 2027, newly registered GitHub Apps and OAuth apps support only expiring user access tokens.' The opt-out lasts until January 5, so 'until now' is wrong." Copy only the lines you need from the provenance file; do not attach whole run files, which hold prompts, source text and the links you sent.

## Commits and pull requests

- [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`, imperative and lowercase, for example `fix(pipeline): keep the qualifier when a quote is widened`. The body says what changed and why. No AI attribution lines.
- One change per pull request, branched from `main`. Fill in the template.
- A user-facing change adds a bullet to the next `changelogs/vX.Y.Z.md`.
- A visible change includes light and dark screenshots at a phone width and a desktop width.

## Releases

The maintainer tags releases and writes the [changelog](CHANGELOG.md).

## Conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
