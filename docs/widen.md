# Widening the slice

This was the plan for 6 December 2026. The slice builds one edition and shows it. This round adds what the brief still owes: X and YouTube as sources, links the reader sends, the deeper layer to browse, settings, and an edition that is ready at a set time.

Owner's decisions that bind this round: no X API and no Google API; `claude -p` writes the edition; design direction A with its 25 amendments (`design/DIRECTION.md`, `DESIGN.md`).

The contracts are written first and are read-only for both tracks:

- `shared/edition.ts`: `Edition.rest` (sections `threads`, `videos`, `changelogs`, `repos`).
- `shared/settings.ts`: `Settings`, `Catalog`, `RunStatus`, `InboxLink`, `InboxState`, `isPublicHttpUrl`.
- `shared/manifest.ts`: unchanged.

Files in `data/` and who writes them:

| File | Written by | Read by |
|---|---|---|
| `editions/manifest.json`, `editions/archive/` | pipeline | app |
| `reader/settings.json` | app | pipeline |
| `catalog.json` | pipeline | app |
| `status.json` | pipeline | app |
| `reader/links.jsonl` (append only) | app | pipeline |
| `inbox/state.json` | pipeline | app |
| `reader/sessions.json`, `reader/install.json`, `reader/writer.lock.db` | app | app |

The app writes only inside `data/reader/`; the pipeline never writes there. The app replaces settings atomically and appends sent links one line at a time.

## Track P: pipeline (owns `pipeline/`, `config/`, `data/`, `deploy/`)

1. **Settings.** Read `data/reader/settings.json` over the defaults in `config/` (validate with `validateSettings`; an invalid file is ignored with a recorded reason, never half-applied). Depth, time zone, topics on or off, sources off, sources added (`feed`, `github`, `youtube`). An added source goes through the same fetchers and the same public-address rules as any other.
2. **Catalog and status.** After each run write `data/catalog.json` (every source with on/off, added, last ok, last error as a fixed code, items in the window, and the `limits` sentences) and `data/status.json`. Limits to state in plain words: X accounts cannot be followed without the paid API, so X posts arrive through feeds that link them and through links the reader sends; videos are listed but not transcribed from this server.
3. **X posts.** Lift `spikes/x` (read its `REPORT.md`). Two ways in:
   - The Latent Space AI News feed (`https://latent.space/feeds/news.xml`): take the X post links from each issue in the window and fetch each post or thread through FxTwitter (`api.fxtwitter.com/2/thread/<id>`), falling back to vxTwitter, then the X embed endpoint (which cuts long posts: mark those `partial`). At most 120 posts a run, 4 at a time, cached by post id. The pipeline clears cached post text seven days after its window closes. A sent post still waiting for an edition keeps its text.
   - Links the reader sent (below).
   A post is an item of kind `post` (or `thread` when it has self-replies): text, author handle and name, time, links it carries, quoted post. Posts merge into clusters by the existing keys (a post that links a blog post attaches to that story as "also in"). A post alone can become a story only with `full` text and only for what the post itself says, attributed to its author.
4. **YouTube.** Channel ids in `config/sources.json` (start with the channels the spike verified; store ids, not handles). Feeds per the spike (`feeds/videos.xml?channel_id=`, long-form and live playlists). A video is an item of kind `video` with evidence `listing` and the note "Not transcribed". A video never becomes a story on its own; it can attach to a story as "also in" when its listing links or names the same thing by an existing merge key, and it is listed in the deeper layer.
5. **Inbox.** Read `data/reader/links.jsonl`; for each new link: X post through the links path, YouTube through its listing, anything else as an article with the normal fetcher and boundary. Sent links carry `sent by you`. Eligible links reach the editor regardless of rank, with no score boost. The inbox records where each link landed (a story, the cut list or The rest) or why it failed. Write `inbox/state.json` every run.
6. **The deeper layer.** Fill `Edition.rest` by code, no model: `threads` (posts and threads in the window, ranked by substance and then by time, with posts in a story last), `videos`, `changelogs` (one row per product that shipped, latest version, count, routine releases included), `repos` (repositories linked by at least one item, or two if already followed). At most 40 each, `more` for the remainder, `storyId` where the item is part of a story.
7. **Schedule.** `pipeline/scripts/tick.ts`: decide whether an edition is due (the reader's time in the reader's zone, minus a lead of 20 minutes, and no edition yet for that date) and run it; exit quietly otherwise. `deploy/stet-tick.timer` and `.service` (systemd user units, every 15 minutes) and `deploy/stet-web.service` (the app on 127.0.0.1:5311 with `STET_DATA_DIR` and `STET_OWNER_KEY` from an env file outside git), plus `deploy/README.md` with the exact install and remove commands. Write the units; do not install or enable them. A failed run is retried at the next tick at most twice, then recorded in `status.json`.
8. **Health.** A source that failed three runs in a row, or went quiet for seven days when it used to publish weekly, is flagged in the catalog.

Keep everything the slice established: every published sentence backed by a snippet and the verifier, untrusted text labelled, public addresses only, one run at a time, the manifest switch. New fetchers get the same tests as the old ones, including the boundary tests. Each new behaviour gets a test that fails first.

Done means: `pnpm edition` publishes a valid edition with `rest` filled from live X links, YouTube feeds and at least one link put in the inbox by hand; `validateEdition` and `validateManifest` pass; the catalog, status and inbox state validate against their types; a rerun is a no-op; `tick.ts` is shown to run and to skip.

## Track W: app (owns `web/`)

Shape before building: read `DESIGN.md`, `design/DIRECTION.md`, `PRODUCT.md`, and impeccable's `shape.md`, `mode-operate.md` (Settings is an operate surface) and `mode-read.md`. The new screens live in the same world: one blue for the editor's hand only, no cards, pills or side stripes, plain words, the margin for notes on wide screens.

1. **Navigation.** Today, The rest, Saved; Settings from the running head. Phone tab bar and wide header.
2. **The rest** at `/rest`: the deeper layer of today's edition, by type (threads, videos, changelogs, repos), each a section with its count; an item shows what it is, who published it, when, its note ("Not transcribed"), and whether it is in today's edition; each can be saved with the same control; the original is always one tap away. Server-rendered from the same edition file; not part of Today's page data. Empty, older-edition (no `rest`), and offline states.
3. **Send a link.** A paste box (on The rest), the Android share target (`share_target` in the manifest to `/share`), a bookmarklet and an Apple Shortcut recipe (plain instructions in Settings; iOS has no share target for web apps). A sent link is validated with `isPublicHttpUrl`, appended to the inbox, and shown with its state from `inbox/state.json` ("waiting for the next edition", "read", "could not be read").
4. **Settings** at `/settings`: edition time and time zone, depth (3 to 9), topics (on, off, rename, words; one to five on), sources (grouped by type, on or off, health in words, add a feed, a GitHub repository or a YouTube channel by URL, remove an added one), the limits in plain words, when the next edition is due and how the last run went, the links you sent. Changes save on their own, say so, and can be undone; invalid input is explained beside the field.
5. **The owner key.** Changing settings, sending links and managing devices need an owner session. Enter `STET_OWNER_KEY` in Settings to sign in. The browser keeps a session id in an HttpOnly, SameSite=Strict cookie. The server compares keys in constant time and limits wrong guesses. With no key set on the server, writes are off and Settings says so. Reading stays open. Origin checks on every write.
6. **Saved across devices: cut.** Built, reviewed twice, and removed on 2026-12-06. Codex found four ways it could lose saves (a retried removal erasing a later save, two tabs, a restored server folder emptying every device, records dropped on upgrade); a correct version needs an operation log with retry de-duplication. Saved stays on the device.
7. **States** for every new screen: loading, empty, error with retry, offline (reading works from the kept copy; writes queue or say they need a connection), no key, wrong key, saving, saved, failed.

Bar: everything from the slice still holds (no layout shift, compressed JavaScript for Today under 60 KB with the new routes split out, 44 px targets, WCAG 2.2 AA, 200% text, reduced motion, forced colours, no UI library except the one below). Controls: the owner decided on 2026-12-06 that the app uses no native form controls; every control is a shadcn-svelte component themed to the design tokens (`design/DIRECTION.md`, amendment 26). Every new path gets a walk check that fails first; walk every in-app navigation online and offline; add every new font size to `DESIGN.md`'s scale by reporting it (the harness edits `DESIGN.md`). `impeccable detect` clean.

Done means: the walk passes with the new screens on a real edition that has `rest`, and the screenshots have been looked at.

## Rules for both tracks

Stay in your folders; `shared/` is read-only (report what is wrong with it). No git commands that change state. Nothing global, no units installed, no browsers downloaded. 2 cores, 3 GB RAM. Secrets never printed or written to the repo. Report straight.
