# Stet

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A daily briefing for people who build with AI. Each morning Stet reads the changelogs, release notes, blogs, feeds, posts and video channels about Claude, Codex, new models and agent tooling, and publishes a short edition of what mattered, with every sentence checked against its source.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/today-dark.png">
  <img src="docs/images/today-light.png" width="760" alt="Today in Stet on a desktop. The opener reads: From 67 sources, 168 items struck through in blue, 6 stories inserted with a caret. Below it the first story: GitHub's new Apps and OAuth apps, with may skip token expiry struck through and need expiring user tokens from January 5, 2027 inserted, then one sentence on why it matters, and the primary source, GitHub Changelog, in the margin.">
</picture>

Stet is self-hosted. A pipeline on your machine writes the edition; a small web app shows it. It is made for one reader and has been used by one.

## The edition

An edition is a few stories, six at most unless you change it. Each says what changed, why it matters, and links the primary source. "Details and source" opens the rest of the story: what changed in full, a quote from the source, and every source it was merged from.

The headlines are marked like a proof. Struck text is what was true before. The text after the caret is what is true now. "Stet" is the proofreader's mark for "let it stand": the edition is what is left after the editing. A strike appears only when the source says what the old state was, so many stories carry an insertion alone.

Stories are ordered by consequence: a change you must act on first, then cost or access, then new capabilities, then benchmarks and listings.

After the last story the edition says how many items were cut to make it. Open that and every cut item is listed under its reason: below the cut on substance, opinion or interview, outside your topics, a video that was not transcribed, and so on.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.png">
  <img src="docs/images/phone-light.png" width="760" alt="Three phone screens side by side. The first shows Today with the opener and the first story. The second shows the same story opened: what changed, two details, a quote from GitHub, and its sources, with GitHub Changelog marked as the primary source, full text read. The third shows the end of the edition, 155 items were cut to make it, a tally of 168 items, and the first rows cut as below the cut on substance, each with its source and a Save link.">
</picture>

## The rule

No sentence is published unless code found its supporting text in a fetched source and a second model, reading that source, agreed.

The writer (Claude, through the `claude` CLI) has to name, for every sentence, the passage it rests on. Code checks that the passage is in the text Stet fetched, and that every version, number and flag in the sentence is in it too. Then a different model reads the story against its sources and answers, sentence by sentence, supported, contradicted or not stated. If any sentence fails, the writer gets one rewrite. If the rewrite fails, the story is cut, and the cut list says so. A quote the second model does not support is dropped.

Nothing is summarised that was not fetched. Each story says whether its full text was read, and a video is listed, never summarised.

## The rest, saving and settings

The rest is everything else the edition saw that is worth a look in spare time: threads and posts, videos, changelogs and repositories.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/the-rest-dark.png">
  <img src="docs/images/the-rest-light.png" width="380" alt="The rest on a phone: links to Threads 42, Videos 12, Changelogs 15 and Repositories 12, then the first posts and threads, each with its author, date and a Save link.">
</picture>

Saving takes one press, on any story or row. Saved stories are kept on the device that saved them, whole, and can be read offline. They do not sync between devices.

Settings holds what the next edition reads and when: the time it is ready by and its time zone, the number of stories, the topics (each a list of words Stet looks for), the sources and their health, and sources you add. Reading needs nothing; changing anything needs the owner key, entered once per device.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-dark.png">
  <img src="docs/images/settings-light.png" width="760" alt="Settings on a desktop, signed in: the edition is ready by 07:00 in the Asia/Tashkent zone with up to 6 stories, the last run finished at 14:11 and made No. 1, and five topics are on, each with its words. A list on the right jumps to Topics, Sources, Sending links, What Stet cannot follow and This device.">
</picture>

You can send Stet a link to read for the next edition: paste it in The rest, use the bookmarklet, the Apple Shortcut or Android's share sheet (Settings shows how). Stet installs as an app (a PWA) and keeps the last edition for offline reading. All of this has been driven in Chromium only. It has not been tested on a real phone.

The pictures here show the real edition of 6 December 2026, built from public sources.

## What it does not do

- It does not follow X accounts. Posts come through one recap feed's links and through links you send.
- It does not summarise videos. They are listed in The rest and marked "Not transcribed".
- Saved stories do not sync between devices.
- There is no hosted version. You run it, and it serves one reader per installation.
- Nothing in this repository puts the app on the internet. [deploy/README.md](deploy/README.md) says how to reach it from a phone.

## Run it

You need Node 24, pnpm, the [`gh`](https://cli.github.com) CLI signed in (for GitHub release feeds; without it they use GitHub's 60-requests-an-hour limit) and the `claude` CLI (Claude Code) signed in (it writes and checks the edition).

To look at it in one minute, with no pipeline and no accounts:

```sh
git clone https://github.com/Abulkosim/stet.git
cd stet
pnpm install
pnpm dev
```

Open http://localhost:5310. It shows a fixture edition (No. 1 of 5 December 2026) and its rest. Settings is read-only there.

To build a real edition from live sources, then serve it:

```sh
pnpm edition      # about 4 to 7 minutes; writes data/
pnpm build
STET_DATA_DIR=$PWD/data STET_OWNER_KEY=$(openssl rand -hex 32) HOST=127.0.0.1 PORT=5311 pnpm start
```

Keep the key: it is what you enter in Settings to change anything. A key shorter than 24 characters turns every write off.

An edition runs on your own `claude` login. At list price a normal day costs about $1 to $2; the first run after a prompt change costs more, about $2 to $5, and a rerun with cached drafts is under $0.50. `pnpm edition --dry` runs everything except the model calls, on a copy of the data folder.

The sources are in `config/sources.json`, the topics in `config/topics.json`, and the edition's time, zone and depth in `config/edition.json`. Settings changes them for you without touching those files.

To have the edition built every morning and the app kept running, install the systemd user units in [`deploy/`](deploy/README.md). They are written and tested, but have not yet run on a real day.

## How it works

```
pipeline/   reads the sources, merges repeats, ranks, writes and checks the edition
web/        the app: SvelteKit, installable, reads offline
shared/     the contract between them: edition.ts, manifest.ts, settings.ts, time.ts
config/     the defaults: sources, topics, edition settings
deploy/     systemd user units for the app and the schedule, and how to install them
data/       runtime output, not in git
```

The pipeline writes each edition and its provenance to files named by their own digest, then replaces `data/editions/manifest.json`. The app reads only the manifest and what it names.

Each side owns its files. The app writes only `data/reader/`: your settings, the links you send, the signed-in devices. The pipeline only reads that folder, and writes everything else. The app answers only at the addresses it is told about (`STET_ORIGIN`, else this machine).

## Status

This is the first release, 0.1.0. [docs/known-issues.md](docs/known-issues.md) lists what is not done and what was not tested. In short: no real phone, no real screen reader, no proxy in front of it, no more than one day of editions lived, and the scheduled units not yet installed. The last review of the edition itself said "not yet": the order of one story and some loose sentences.

The design system is in [DESIGN.md](DESIGN.md), what it is for in [PRODUCT.md](PRODUCT.md), what was tried and decided in [docs/JOURNAL.md](docs/JOURNAL.md), and every review this build answered in [docs/reviews/](docs/reviews/).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as [SECURITY.md](SECURITY.md) says.

## Credits

- Type: Literata, Schibsted Grotesk and Fragment Mono, self-hosted under the SIL Open Font License (the licences are in `web/static/fonts`).
- Pipeline: `feedsmith` (feeds), `@mozilla/readability` and `linkedom` (article text), Node's built-in SQLite. Hacker News points come from the Algolia HN search API.
- App: SvelteKit and Svelte. Controls are shadcn-svelte components on Bits UI, styled with Tailwind utilities and drawn in the design tokens.
- Posts are read through FxTwitter and vxTwitter; the recap feed is Latent Space AI News.
- Design process: the impeccable skill (critique, audit, detector) and the unslop rules.
- Reviews: Codex read the code, the screenshots and the edition; findings are in `docs/reviews/`.

## Licence

MIT. See [LICENSE](LICENSE).
