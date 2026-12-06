# Known issues

State on 2026-12-06, after the thin slice. Newest findings first within each part.

## Not built yet

- X posts and YouTube videos as sources. The spikes proved the routes (`spikes/x`, `spikes/youtube`); the pipeline does not use them yet.
- "The rest" (the deeper layer to browse) and Settings (sources, topics, depth, edition time). Sources, topics and depth are files in `config/` for now.
- A schedule. The edition is built by running `pnpm edition`; nothing runs it at the configured time.
- Saved items live on one device. No sync.
- Hosting. The app runs on the server's loopback address only.
- Alerts when a source stops answering or goes quiet.

## Not tested

- A real phone: install on iOS and Android, touch, iOS text size, Safari. Only Chromium was driven, plus one WebKit run for first paint.
- A real screen reader. Names and roles were checked in Chromium's accessibility tree.
- A service-worker update across a real deploy.
- More than one day of editions: edition numbering, the stale state and yesterday's saved stories were tested with built data, not lived.
- The writer's timeout path and an editor outage against the real model.
- Two tabs saving at once; storage eviction.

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

- Code inside an inserted phrase is not heavier than the code around it; the mono face has one weight (amendment 18).
- At 200% text a long code phrase that holds a hyphenated word wraps inside its own box.
- Without JavaScript a cut-off title in the cut list shows no outbound arrow.
- Headline names for assistive tech are right, but the visible text inside a headline runs two words together in Chromium's accessibility tree ("Claude Codeends"). A screen reader that reads the text and not the name may say it that way. Not checked with a real screen reader.
- The opener's draw can stutter once on a slow device: a start-up task of about 60 ms sometimes overlaps it.
- The circled "stet" does not say on Today that pressing it again removes the save; only its hover hint and its name for assistive tech do.
- On wide screens the source and timing notes are small (14 px) for what they carry.
- The raw HTML of Today is about 135 KB (23 KB over the wire); the closed cut list is the largest part.
- `impeccable doctor` reports DESIGN.md as long enough that agents get a map of it first. Its fix moves the file aside and was not run.
