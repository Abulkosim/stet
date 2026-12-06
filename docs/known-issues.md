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

- Editorial quality varies by run. The checks stop false and unsupported sentences; they do not make a headline good. On 2026-12-06 the lead read "Anthropic targets the first half of 2027 for migrating its own systems" and did not name post-quantum cryptography.
- Opening a story can repeat a fact the headline and summary already gave before adding the next one.
- Strict checks cost stories. In the last run two picks were cut after a rewrite failed the fact check, and their slots were refilled from lower-ranked candidates.
- A prompt change invalidates cached drafts, so the next run pays for every story again (about $3 at list price; a normal day is about $1 to $2, a rerun is free).
- Thirteen of thirty cut reasons say "below the cut on substance". A more specific reason is shown only when a check confirms it from the item's own text.
- From the third code review, not done: texts fetched through a page fragment before the rule changed are reused; old rows with a date and no precision are treated as exact; an unanchored changelog heading corrected together with its body gets a new id; the resume check covers dated items only.
- The address rules for fetching are a fixed list copied from the IANA registries.
- Video transcripts cannot be fetched from this server, so a video would be listed as "not transcribed".
- The writer depends on an undocumented environment variable of the `claude` CLI to keep the account's email out of the model's context. `pipeline/scripts/probe-writer.ts` checks it.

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
