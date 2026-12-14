# Known issues

State on 2026-12-06, after the widening (X posts, videos, The rest, Settings, sending links, a schedule). Newest findings first within each part. Every review this answers is in `docs/reviews/`.

## Cut

- Saved across devices. It was built and reviewed twice. Codex found four ways it could lose saves (a retried removal erasing a later save, two tabs, a restored server folder emptying every device, records dropped on upgrade). A correct version needs an operation log with retry de-duplication. It was removed; saves stay on the device that made them.

## Not built yet

- Following X accounts. Posts arrive through one recap feed's links and through links the reader sends.
- Video transcripts. Videos are listed and marked "Not transcribed".
- Alerts when a source fails. Settings shows each source's health; nothing notifies.
- A way to reach the app from outside this machine. The deploy notes say how; nothing in the repository opens it.
- The browser walk in CI. CI checks types, runs the unit tests, builds the app and runs the server tests; the walk runs locally.

## Not installed

- The systemd units in `deploy/` (the app and the 15-minute tick). No edition has been built by the timer. The app has been run by hand on the server's loopback address.

## Not tested

- A real phone: install on iOS and Android, the share sheet, the iOS Shortcut, touch, the on-screen keyboard (emulated with a short viewport only), iOS text size, Safari. Only Chromium was driven.
- A real screen reader. Names, roles and announcements were checked in Chromium's accessibility tree.
- Windows High Contrast on hardware (forced colours were emulated).
- https behind a real proxy or tunnel, and the wrong-key limit behind one. A local proxy was used in tests.
- More than one day of editions, lived: numbering, the stale state, a settings change taking effect the next morning.
- The timer on a real day, and the writer's timeout path and an editor outage against the real model.
- A link sent from a phone ending up in a story. The inbox path was run end to end with two links placed by hand; both ended in the cut list.
- Two installations at one address (the outbox's installation check has unit tests only).
- The closing round of app fixes was not reviewed again by Codex or the impeccable reviewer; it has its unit tests and the builder's and the harness's full walk.

## Pipeline

Codex's final read of the edition published on 2026-12-06 said "not yet" (`docs/reviews/2026-12-06-codex-pipeline-7-final-read.md`). No rewrite round followed it. What it and the builder's own read found:

- Order by consequence is only as good as the editor's tier. Code proposes a tier from keywords; the editor may lower it with one of four reasons, and nothing checks the reason fits. On 2026-12-06 the editor lowered Claude Code's new exit code from "must act" to "minor option", so the change most likely to break an unattended job ran fifth. The editor can never raise a tier the keywords under-rate.
- The keyword tiers read a whole changelog entry or release. One requirement or cost word on any line lifts the whole release; only the editor lowering it guards against that.
- Four of six marked lines had no struck words. A strike appears only when the source states the old state, so most releases get an insertion alone.
- Wording faults that passed every check: "until now" beside "from January 5, 2027" in one story; "earlier than the first half of 2027" twice in another; a headline ("keeps MCP server tools available") wider than its body ("tools stay listed"); a why that opens with the opt-out before saying what breaks.
- A sentence that leans on another field ("the weaknesses", "the feature") or talks about the story itself is caught by pattern lists. Phrasings outside the lists pass, and the exception words can hide a real one. The verifier's own reading check missed them in three runs.
- Release-train stories can still say "the changelog covers VS Code v1.145…". The prompt asks for the versions; code cuts the worst forms, which can shrink a story into a brief.
- AI SDK release stories fail the code judge on every run (words not in the source, a missing token) and are cut as "Stet could not finish its summary".
- Selection varies between runs. The same day's pool produced different fourth to sixth stories in consecutive runs, and a story can pass or fail on the wording the writer happens to choose.
- Cut reasons: a reader cannot always see why. "Research with new data" and "opinion or interview" sit on rows whose title shows neither; cost and access items (a GPU rental price drop, a model's availability on two platforms) were cut as "below the cut on substance" with no ranking shown.
- The rest: a post that opens mid-thought leads its row with that fragment ("on coding, knowledge work…"); changelog summaries keep prefixes such as `feat(ai):`; a paper reached through a post is credited to its authors only when the page carries scholarly author tags, else to the site.
- A post that relays someone else's work is followed to the page it links only when that page is a paper, a repository or a blog post the pipeline can fetch in full. Otherwise the post is ranked as commentary.
- X posts come from one recap feed's links plus links the reader sends; there is no timeline. A post is read through FxTwitter, then vxTwitter, then X's embed endpoint; if all three change, posts stop.
- YouTube videos are listed, never summarised: transcripts cannot be fetched from this server.
- If `data/reader/links.jsonl` is ever replaced by a different file at least as long, the scan resumes from the old byte offset and can skip links at its start. The app only appends, so this needs a hand edit to happen.
- A prompt change invalidates cached drafts, so the next run pays for every story again (about $2 to $5 at list price; a normal day is about $1 to $2; a rerun with cached drafts is under $0.50). Round three of the widening and the passes after it cost about $14 in live runs.
- The schedule (`pipeline/scripts/tick.ts`, `deploy/`) is tested with injected clocks, including daylight-saving gaps and folds. The systemd units are not installed, so no edition has been built by the timer.
- The address rules for fetching are a fixed list copied from the IANA registries.
- The writer depends on an undocumented environment variable of the `claude` CLI to keep the account's email out of the model's context. `pipeline/scripts/probe-writer.ts` checks it.
- From the third code review of the slice, still not done: texts fetched through a page fragment before the rule changed are reused; old rows with a date and no precision are treated as exact; an unanchored changelog heading corrected together with its body gets a new id; the resume check covers dated items only.

## App

Final verdicts on commit e83d259 (one commit before the last): Codex on the screens, "clean enough for a first release" for The rest, Settings and Share; the impeccable re-test, "fix" with one P2 (critique 33 of 40, audit 18 of 20); Codex on the code, "fix first" on two narrow cases. A closing round answered the P2 and both cases. What is left:

- Today's JavaScript is 60.2 KB compressed, over the 60 KB bar. SvelteKit 3's own runtime is 1.6 KB heavier than SvelteKit 2's (58.5 KB before the upgrade), and nothing of Stet's was cut to make room. The walk's limit is now 61 KB.
- Settings is heavy. Measured on e83d259, its own JavaScript is about 77 KB compressed against a 70 KB aim (the last commit stops the read-only view fetching the select code, about 26 KB less there), and on a slow phone (4x CPU) the longest task at load is 176 to 206 ms on a quiet machine and has gone past the 250 ms budget under load.
- A select or the zone list loads its code on first use. A click or key during that moment is replayed, but type-ahead on a select is lost until it is live.
- The rest: the four section links at the top read as plain labels; on changelog rows the summary carries more weight than the release name; a post's title can stop mid-sentence because the source's own text does.
- Settings: topic word previews are cut mid-word; long page titles in the sent-links list are cut at one line; small uneven gaps remain under the time and zone fields, above "Name (optional)" and below the key-help fold.
- The app's reader and the pipeline's reader accept different things: a settings file the app calls unreadable (over 8 MiB, or a symlink) may still be read by the pipeline. The app says only that it could not read the file.
- A request made directly to the app with a forged forwarded-host header is trusted when `HOST_HEADER` is set. The deploy notes say to set it only behind a proxy on loopback.
- A foreground send from a stale page reaches a replaced installation before that installation refuses it; the address is disclosed to it.
- A session file copied off the server lets an attacker test guesses of the owner key offline (slowed by scrypt). A long random key, as the deploy notes generate, makes that useless.
- Two versions of the app on one data folder do not see each other's lock; the folder must be on a filesystem with working locks. Both are in the deploy notes, not in code.
- If the app is started somewhere it cannot find `config/` (it looks in `../config` from its working folder unless `STET_CONFIG_DIR` is set), Settings shows built-in defaults (UTC) without saying so, while the pipeline uses the real ones. The deploy unit starts it in `web/`, where the folder is found.
- The offline "this device has the key" hint can be stale after the device is signed out elsewhere: a link is kept locally and sending it later needs the key again.

From the first slice, still true:

- Code inside an inserted phrase is not heavier than the code around it; the mono face has one weight (amendment 18).
- At 200% text a long code phrase that holds a hyphenated word wraps inside its own box.
- Without JavaScript a cut-off title in the cut list shows no outbound arrow.
- Headline names for assistive tech are right, but the visible text inside a headline runs two words together in Chromium's accessibility tree ("Claude Codeends"). A screen reader that reads the text and not the name may say it that way. Not checked with a real screen reader.
- The opener's draw can stutter once on a slow device: a start-up task of about 60 ms sometimes overlaps it.
- The circled "stet" does not say on Today that pressing it again removes the save; only its hover hint and its name for assistive tech do.
- On wide screens the source and timing notes are small (14 px) for what they carry.
- The raw HTML of Today is about 135 KB (23 KB over the wire); the closed cut list is the largest part.
- `impeccable doctor` reports DESIGN.md as long enough that agents get a map of it first. Its fix moves the file aside and was not run.
