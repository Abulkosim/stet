# Contributing

Stet is a daily briefing for people who build with AI: a pipeline that reads sources and writes a short, checked edition, and a web app that shows it. Bugs and requests go to [issues](https://github.com/Abulkosim/stet/issues/new/choose); vulnerabilities go to [SECURITY.md](SECURITY.md).

## Scope and rules

- No sentence is published unless code found its supporting text in a fetched source and the verifier agreed. Do not add a path around the judge (`pipeline/src/stages/judge.ts`) or the verifier (`verify.ts`). A pattern check may cut a sentence, never a story.
- Unfetched means unsummarised. A story built from a title and description says so. Every story links its primary source.
- The pipeline reaches the network only through `pipeline/src/net.ts`: public addresses only, each redirect checked. Credentials go only to the URLs they are for.
- The app writes only `data/reader/`. The pipeline reads that folder and never writes it. The two meet in `shared/`, and the app reads an edition only through `data/editions/manifest.json`.
- Changing anything in the app needs the owner key. Reading never does.
- No telemetry and no account details in the model's context. After a `claude` CLI upgrade, run `node pipeline/scripts/probe-writer.ts 2`.
- One reader per installation. Saves stay on the device that made them.
- Copy is plain and short. Name the thing or the action. No marketing words.

## Prerequisites

- Node.js 24 and pnpm 12.16.1 (pinned in `package.json`).
- For a real edition: the `claude` CLI signed in, and the `gh` CLI signed in or `GH_TOKEN` set.
- For the browser walk and the README pictures: a Chromium under `~/.cache/ms-playwright`, or `STET_CHROMIUM` set to one. The scripts never download a browser; `pnpm --dir web exec playwright-core install chromium` fetches the one that matches.

## Run

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` serves the app on http://localhost:5310 (`pnpm dev --port 5320` for another port). With no `STET_DATA_DIR` it reads `data/` at the top of the repository, and until the pipeline has published there (`data/editions/manifest.json`) it shows the fixture edition in `web/tests/fixtures/`.

A real edition: `pnpm edition` writes `data/`; `pnpm edition --dry` runs every stage except the model calls, on a copy of the data folder. `pipeline/src/cli.ts` lists the other flags (one stage, a resumed run, another clock).

## Test

```sh
pnpm test     # pipeline and app unit tests
pnpm check    # types and Svelte checks
pnpm build
pnpm walk     # drives the built app in Chromium through every state, width and colour scheme
```

`pnpm test` needs no network, no accounts and no data folder; two pipeline tests are skipped when there is no `data/`. A change to the pipeline needs a test that fails first. A change the app shows needs a claim in `web/tests/walk.ts` or `walk-widen.ts`; the walk writes its screenshots to `web/shots/`, which is not in git.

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
cp -r data /tmp/stet-shots && rm -f /tmp/stet-shots/reader/writer.lock.db*
pnpm build
(cd web && STET_DATA_DIR=/tmp/stet-shots STET_OWNER_KEY=any-made-up-key-of-24-characters-or-more HOST=127.0.0.1 PORT=5312 node server.js) &
STET_OWNER_KEY=any-made-up-key-of-24-characters-or-more pnpm --dir web readme-shots http://127.0.0.1:5312
```

Then stop the server. The script signs in to show Settings and signs out at the end. Look at every picture before you commit it.

## Commits and pull requests

- [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`, imperative and lowercase, for example `fix(pipeline): keep the qualifier when a quote is widened`. The body says what changed and why. No AI attribution lines.
- One change per pull request, branched from `main`. Fill in the template.
- A user-facing change adds a bullet to the next `changelogs/vX.Y.Z.md`.
- A visible change includes light and dark screenshots at a phone width and a desktop width.

## Releases

The maintainer tags releases and writes the [changelog](CHANGELOG.md).

## Conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
