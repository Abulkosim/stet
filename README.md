# Stet

[![CI](https://github.com/Abulkosim/stet/actions/workflows/ci.yml/badge.svg)](https://github.com/Abulkosim/stet/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Stet is a self-hosted daily briefing for one reader who builds with AI. Once a day it reads the changelogs, release notes, blogs, feeds, posts and video channels about Claude, Codex, new models and agent tooling, and publishes up to six stories by default. Each story says what changed, why it matters and where to read the original, and each of its sentences is checked against the source text Stet fetched.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/today-dark.png">
  <img src="docs/images/today-light.png" width="760" alt="Today in Stet on a desktop: the opener, from 67 sources, 168 items, 6 stories, and the first story, on GitHub's new apps needing expiring user tokens from January 5, 2027.">
</picture>

[Try the sample edition](#the-sample-edition) with no account, or [build a live edition](#a-live-edition) with your own Claude Code.

## The edition

Each story has a headline, a short explanation and its primary source. "Details and source" opens the rest: what changed, then details and a quotation when available, and every source the story was merged from. Each story labels how much of its primary source was read.

The headlines are marked like a proof. A strike shows the previous wording when the source supports it. A caret introduces the reported change, including one announced for a future date. "Stet" is the proofreader's mark for "let it stand".

Stet tries to put breaking changes, deadlines and price changes first. The order comes from a guessed tier, and [it can be wrong](docs/known-issues.md#pipeline).

After the last story the edition says how many items were cut to make it. Open that to see them: items cut with a reason are listed one by one under that reason, routine releases are counted in groups, and repeats of the same news are counted.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.png">
  <img src="docs/images/phone-light.png" width="760" alt="Two phone screens. Left: the Gemini API story opened, with what changed, two details and its source, full text read. Right: the end of the edition, 155 items cut, a tally of the 168 items, and the first rows cut as below the cut on substance.">
</picture>

## The rule

The writer is Claude, through the `claude` CLI. For every sentence of a story it must cite a passage.

- Code checks that the cited passage is in the fetched text.
- Code checks that recognised numbers, versions and flags in the sentence are in the same source.
- A second model reads the story against its sources and judges each sentence: supported, contradicted or not stated.
- A draft that fails is rewritten or shortened and checked again.
- If no version passes, the story is left out, and the cut list says so.
- A quotation the second model does not support is dropped.

These checks cover the sentences of a story. Passing them does not make a sentence right: a sentence can be supported and still overstate its source, and the [known issues](docs/known-issues.md#pipeline) list some that did.

## The rest, saving and settings

The rest lists posts, videos, releases and linked repositories from the same window as the edition, up to 40 a section.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/the-rest-dark.png">
  <img src="docs/images/the-rest-light.png" width="380" alt="The rest on a phone: the Changelogs section, releases grouped by product, some with a summary, each with its date and a Save link.">
</picture>

Any story or row can be saved with one press. Saves stay in the browser that made them. After an online visit, saved stories reopen offline. A saved row keeps its listing, not the page it links to.

In Settings you choose the time the edition is ready by, its time zone, the number of stories, the topics and the sources, and see which sources failed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-dark.png">
  <img src="docs/images/settings-light.png" width="760" alt="Settings on a desktop, signed in: the next edition at 07:00 GMT+5 with up to 6 stories, the controls for time, zone and number of stories, and when the last run finished.">
</picture>

Anyone who can reach the app can read the edition, the settings and the links sent recently. The owner key signs a device in, and a signed-in device can change settings and sources, send links and manage devices. Saving needs no key. The app answers only at the origins listed in `STET_ORIGIN` and `ORIGIN`; with neither set, only at localhost, 127.0.0.1 and [::1] over http. `HOST` chooses the interface it listens on.

You can send Stet a link to read for the next edition. After you sign in, The rest shows a box to paste it into. Settings has a bookmarklet. On Apple devices Settings gives the steps to build your own Shortcut, and on Android the installed app takes links from the share sheet; neither has been tried on a real phone. The bookmarklet, the Shortcut and the share sheet open a page that shows the link and asks before sending it.

Stet installs as an app (a PWA) and keeps the last edition for offline reading.

The pictures show the real edition of 6 December 2026, built from public sources. The sample that `pnpm dev` shows is a different edition.

## What it does not do

- It does not follow X accounts. It reads posts linked by the recap feed, by other sources or by you.
- It does not transcribe videos. They are listed in The rest and marked "Not transcribed".
- Saves do not sync between devices.
- There is no hosted version. Each installation serves one reader.

## Run it

### The sample edition

You need Node 24 and pnpm.

```sh
git clone https://github.com/Abulkosim/stet.git
cd stet
pnpm install
pnpm dev
```

Open http://localhost:5310. It shows a sample edition, No. 1 of 5 December 2026, and its rest. Settings is read-only. Once you have built an edition of your own, `pnpm dev` shows that instead.

### A live edition

You also need the `claude` CLI (Claude Code), signed in. The [`gh`](https://cli.github.com) CLI signed in, or `GH_TOKEN` set, is optional; without either, GitHub release feeds use GitHub's anonymous limit of 60 requests an hour.

```sh
pnpm edition
```

It worked if the command exits with 0 and `data/editions/manifest.json` exists. The `publish` line ends with "switched manifest.json" for a new edition, or "manifest.json left as it is" when a second run of the day changed nothing. A failed run prints why. `pnpm edition --dry` still fetches live sources but uses fake models, publishes nothing and prints the scratch folder it wrote to.

In the maintainer's development runs, with the default models, a normal run took roughly 4 to 8 minutes and the CLI reported about $1 to $2 at list price. The first run after a prompt change cannot reuse cached drafts: those took 12 to 16 minutes and about $3 to $5. A second run of the same day took under 2 minutes and about $0.50. These come from a few days of runs on one machine, not a benchmark, and your bill depends on your Claude plan.

To serve it, make an owner key once and keep it, for example in a password manager or in the private `web.env` that [deploy/README.md](deploy/README.md#the-environment-files) describes:

```sh
openssl rand -hex 32
```

Then build and start the app with that key:

```sh
pnpm build
STET_DATA_DIR=$PWD/data STET_OWNER_KEY=paste-your-key-here HOST=127.0.0.1 PORT=5311 pnpm start
```

Open http://127.0.0.1:5311 and enter the key in Settings to sign this device in. A key shorter than 24 characters turns every owner change off.

The sources are in `config/sources.json`, the topics in `config/topics.json`, and the edition's time, zone and depth in `config/edition.json`. The default time and zone are the maintainer's, 07:00 in Asia/Tashkent; change them in Settings, which writes your own settings without touching those files.

Without the units in [`deploy/`](deploy/README.md), an edition is built when you run `pnpm edition`. With them, a tick every 15 minutes starts a due run up to 20 minutes before the time you set, so the time is a target, not a promise. The units assume Linux with systemd user services. They are tested, but no edition has yet been built by the timer.

## What leaves your machine

- The pipeline fetches the configured sources and the pages that posts and sent links point to, plus FxTwitter, vxTwitter, X's embed endpoint, YouTube's oEmbed endpoint and GitHub's API. It asks the Algolia HN API about the addresses of articles it is considering.
- Stet sends source text, source names (including names you enter) and your enabled topics and keywords to Anthropic through your own `claude` CLI. The writer uses `opus` and the verifier `sonnet` by default (`config/edition.json`).
- The app itself calls nothing outside your machine.
- There is no telemetry in Stet's own code.

To check a sentence yourself, open `data/editions/manifest.json` and follow `provenance.file` (a path under `data/editions/`) to the edition's provenance. Find the story in `stories`. Each entry of its `sentences` has the sentence, the passage it cites (`snippet`) and a label such as `T1` (`text`). The entry of `texts` with that `label` gives the source's `url` and the fetched text's `file`, a path under `data/`. Each round in `verifier` has `verdicts` for the draft it checked. If the call failed, `verdicts` is empty and `error` says why.

## How it works

```
pipeline/   reads the sources, merges repeats, ranks, writes and checks the edition
web/        the app: SvelteKit, installable, reads offline
shared/     the contract between them: edition.ts, manifest.ts, settings.ts, time.ts
config/     the defaults: sources, topics, edition settings
deploy/     systemd user units for the app and the schedule, and how to install them
design/     prototypes and the hand-built sample edition
spikes/     ingestion experiments
data/       runtime output, not in git
```

The pipeline writes each edition and its provenance to files named by their own digest, then replaces `data/editions/manifest.json`, so the app never sees half an edition. Only the app writes `data/reader/` (your settings, the links you send, the signed-in devices); the pipeline reads it and writes the rest of `data/`.

## Status

This is the first release, 0.1.0. The first live edition passed the automated checks; a manual review still found errors in timing, scope and ranking ([known issues](docs/known-issues.md)). It has been tested in Chromium only, directly and behind a local proxy only, and used for one day. Phones, screen readers and the installed timer are untested.

The design is in [DESIGN.md](DESIGN.md), the product brief in [PRODUCT.md](PRODUCT.md), the build log in [docs/JOURNAL.md](docs/JOURNAL.md), and past reviews in [docs/reviews/](docs/reviews/).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as [SECURITY.md](SECURITY.md) says.

## Credits

- Type: Literata, Schibsted Grotesk and Fragment Mono, under the SIL Open Font License (the licences are in `web/static/fonts`).
- The UI uses SvelteKit, Bits UI through shadcn-svelte, and Tailwind.
- The pipeline uses `feedsmith` for feeds, `@mozilla/readability` and `linkedom` for article text, and Node's built-in SQLite.
- Posts are read through FxTwitter, vxTwitter and X's embed endpoint; the recap feed is Latent Space AI News. Hacker News points come from the Algolia HN API.
- Design checks used the impeccable skill and the unslop rules.

## Licence

MIT. See [LICENSE](LICENSE).
