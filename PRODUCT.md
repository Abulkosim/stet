# Product

<!-- impeccable:product-schema 1 -->

Written from the owner's brief of 2026-12-05. Lines marked (inferred) were not stated by the owner and wait for confirmation.

## Platform

web

## Stack

delegated: SvelteKit (Svelte 5) as an installable PWA, a Node 24 server and SQLite on the same box, TypeScript end to end. The product is text, and the web has the best typography and is the only path to iOS, Android and desktop from one codebase without a Mac. A PWA installs on both phones and reads offline; if a store listing or an iOS share sheet is needed later, the same build goes inside Capacitor.

## Users

People who build with AI and code every day. The first user is the owner. They lose time scanning X, YouTube, changelogs and release notes for what matters about Claude, Codex, new models, agent tooling and dev tools.

They read the edition once a day, on a phone, before work (inferred). They browse the deeper layer in spare time, on a phone or a laptop.

## Product Purpose

One place that follows the sources for them, in depth, not headlines.

- A daily edition: the few things that mattered. Each has what changed, why it matters, and a link to the primary source.
- A deeper layer to browse in spare time: threads, videos, changelogs, repos.
- Saving something to read or watch later takes one gesture.

Success: the reader stops scanning the sources themselves and does not miss anything that affects their work.

## Positioning

Stet edits. It merges the same story across sources, ranks by substance, and says what changed. It never summarises something it has not fetched, and it always links the original. A feed reader shows everything; a newsletter is written for everyone. Stet's edition is short, finite, and built from the reader's own sources and topics.

## Operating Context

- Sources: X accounts, YouTube channels, changelogs, GitHub releases, blogs, RSS. The owner may also send single links.
- Everything is configurable: sources, topics, depth, edition time.
- One edition per day at a time the reader sets. It must be readable offline.
- One owner and one edition for now (inferred). The design should not block more readers later.

## Capabilities and Constraints

- Installable on iOS and Android and usable on the web, from one codebase.
- Interaction feels instant: 60fps, no layout shift, considered motion.
- Real empty, loading and error states.
- Each story names its primary source and every other source it was merged from.
- A story built only from a title and description (for example a video with no transcript) says so.
- Undecided: which X access path is used (see `spikes/x/REPORT.md`), who pays for the model that writes the edition, where it is hosted.

## Brand Commitments

- Name: Stet, the proofreader's mark for "let it stand".
- Voice: plain, short sentences, concrete facts, no marketing words.
- Design is the differentiator. It should feel like editorial craft, not a feed reader or a dashboard, and not resemble anything else.

## Evidence on Hand

- Real items from the ingestion spikes in `spikes/`. Use these in every mock and screen; no filler text.
- No logo, no brand assets, no users other than the owner, no testimonials. Do not invent any.

## Product Principles

1. Signal over volume. A short edition is the product; a long one is a failure.
2. Primary sources. Link the original, show where a story came from.
3. Say what changed, then why it matters.
4. Honest about limits: unfetched means unsummarised.
5. The reader sets the diet: sources, topics, depth, time.

## Accessibility & Inclusion

WCAG 2.2 AA. Respect reduced motion and the system text size. Works with a screen reader (inferred as the default standard).
