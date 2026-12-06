# Journal

## 2026-12-05

- Project started. Name: Stet. Private repo.
- Order of work: prove ingestion for every source type, then design direction, then one thin slice on real data.
- Roles: Fable orchestrates, Opus 5.5 executes, Codex gpt-6.2-astra reviews.
- Machine: 2 cores, 3 GB RAM, 9 GB free disk. Keep builds serial.
- Feeds spike: 73 of 74 sources ok in all four runs, full text 654 of 658. x.ai blocks plain clients; a replacement page works. Verified by a partial re-run (12 of 12 sources, 24 of 24 full texts).
- X spike: no free route follows timelines reliably and within the rules. Official API is $0.005 per post read. A single post or thread from its URL works for $0 through FxTwitter. Codex research agreed on every main point.
- YouTube spike: channel feeds ok. Transcripts refused from this server on every attempt.
- Impeccable installed. PRODUCT.md written from the brief; the interview was skipped because the owner set the design-direction gate as the approval point.
- Direction roll: seed:b711ea1fc9d3efa5 assigned grounded candidate 6 (field guide). Pick card: the marked proof. Both comped on a real hand-edited edition (6 stories from 143 items, 55 sources) in design/directions.
- Codex critique of both comps chose the marked proof. Fixes it asked for: name the product in each delta line, one mark per change, saved state in the control and not under the headline, plain tally.
- Subagents cannot write .md files with the Write tool. Reports come back in their final message; the harness writes them.
- Owner chose direction A, the marked proof. No X API and no Google API. The edition is written by Claude Code run headless on this server.
- Thin slice built in two tracks behind one contract, `shared/edition.ts`. Pipeline: 10 stages, one command. App: Today, Saved, offline, installable.
- Catch during the build: the headless CLI put the signed-in account's email in the model's context. An undocumented environment variable stops it; `pipeline/scripts/probe-writer.ts` proves it and must be run after every CLI upgrade.

## 2026-12-06

- Edition No. 1 published from 54 live sources.
- Three reviews of the slice, saved in `docs/reviews/`. Codex on the pipeline: the judge accepted stories that contradicted their source (20 findings). Impeccable on the app: critique 25 of 40, audit 14 of 20, disposition "fix". Codex on screenshots: struck and inserted words ran together.
- Round one fixes. Pipeline: one claim per sentence in one named text, a second model that reads each story against its sources, public-address-only fetching, stage files per run, 104 tests. App: every finding answered, wide layout with margin notes, Saved keeps whole stories, the cut list closed by default. Direction amendments 7 to 15 added.
- Codex's second read of the pipeline: fix first. Publication could mix an edition with another revision's provenance; IPv6 special ranges; quotes could lose a qualifier. Its editorial read: in three stories the first "why" sentence explained a different change than the headline, and 21 of 122 items were in neither the stories nor the cut list.
- Contract changes after review: `timezone`, segments carry their own spaces, `counts.merged` with counts that must add up, a manifest (`shared/manifest.ts`) as the only switch between pipeline and app.
- Codex cannot read the local checkout from its sandbox on this machine; it reads the pushed branch. Push before asking it for a code review, and paste data it needs into the prompt.
- Four fix rounds on the app and three on the pipeline, each answered to a written review in `docs/reviews/`. Final verdicts: impeccable re-test "pass" (critique 30 of 40, audit 16 of 20, no P0 to P2), Codex on screenshots "clean enough to ship as a first slice". Codex's third code review still said "fix first"; its list was fixed and the loop stopped there. What is left is in `docs/known-issues.md`.
- Lesson: the builders' own walk passed every time and the reviewers still found serious defects by taking paths the walk did not (offline in-app navigation, re-saving on Saved, the opened sources list). Every later fix had to add a check that failed first.
- Lesson: a `codex exec` started from a background shell can hang on "Reading additional input from stdin". Always close stdin with `< /dev/null`.
- Cost of the model for one edition: about $1 to $2 at list price on a normal day, free on a rerun, about $3 after a prompt change.
- Thin slice merged (PR 3). Next: put it on the owner's phone (hosting is the owner's call), then widen: X links and YouTube feeds, The rest, Settings, a schedule at the edition time.
- Widening built in two tracks behind `shared/settings.ts` and a wider `shared/edition.ts`. Pipeline: X posts through a recap feed's links and FxTwitter, YouTube channel feeds as listings, `rest`, the reader's settings over the defaults, links the reader sends, a catalog with source health, a tick for the schedule. App: The rest, Settings, a share page, an owner key.
- Data ownership rule: the app writes only `data/reader/`, the pipeline never writes there. It let the web unit's write access shrink to one folder.
- Owner's steer: no native form controls. Every control moved to shadcn-svelte (Bits UI, Tailwind utilities under a prefix, loaded only on pages with a control). Today and Saved stayed identical to the pixel. Recorded as amendment 26.
- The library cost speed: Settings took three to four times longer to become usable. Rows inside closed folds are now built on opening and the heavier controls load on first use. Lazy controls then swallowed clicks and stole focus; the fix was to replay the click or key and to move focus only if the reader is still there.
- The segmented time field saved 07:04 when the minute was cleared, through three review rounds. It was replaced by one text input that saves only a whole valid time. Lesson: when a library control fights the task for three rounds, use a simpler one.
- Saved sync was built, reviewed twice and cut. The reviews found four ways to lose saves; the brief asks for one-gesture saving, not sync.
- Ranking by consequence took four passes to reach the reader. Tiers were first computed after the candidate cut, so a dated GitHub requirement scoring 2.55 never met the editor while third-party posts held 17 of 25 places. Then keyword tiers overruled the editor and an admin feature displaced a pick. Now code proposes a tier, the editor may lower it with a fixed reason, and must-act changes enter the pool whatever their score.
- The day's lead story was cut three times for reasons that were not about the story: a novel-words rule that counted connecting words, a verifier that would not read two adjacent sentences together, and two pattern checks ("The post-quantum…" read as a sentence about a post). Lesson: a pattern check may cut a sentence, never a story.
- Lesson: the builder's report said "there was no token-expiry story today". The run's own rank file showed it at place 41. Read the stage files, not the summary.
- Lesson: I let a builder edit source while a reviewer was testing the same tree. The reviewer caught it and tested from its own copy. A build lock is not enough; a review needs a frozen copy.
- Reviews of the widening: seven Codex passes on the pipeline, four on the app's code, four on its screens, four impeccable re-tests. Final verdicts: screens "clean enough for a first release" in all three areas; impeccable "fix" with one P2 (33 of 40, 18 of 20), answered in a closing round; app code "fix first" on two narrow cases, answered in the same round and not reviewed again; the edition "not yet" (order of one story, loose sentences), carried in known issues.
- Cost of the model: about $14 in live runs for the last four pipeline passes. A normal edition is still about $1 to $2; a rerun with cached drafts is under $0.50.
- The app runs by hand on the server's loopback address for the owner to try. The systemd units are not installed and nothing is exposed.
