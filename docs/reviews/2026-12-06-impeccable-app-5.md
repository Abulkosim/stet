# Impeccable re-test of the app after the move to library controls (commit e7acb82)

Date: 2026-12-06. Disposition: fix. Critique 30/40, audit 15/20. No P0 or P1; eight new P2.

# Stet, review 4, re-test of e7acb82 (The rest, Settings, Share, navigation)

Build: `pnpm build` at e7acb82, 08:22 UTC. Servers ran on that build only.
- Without ORIGIN on 127.0.0.1.
- Once with STET_ORIGIN.
- Key 32 characters. One data folder per server.

All servers are stopped. Shots and scripts are in /tmp/claude-1000/s/902498789807/scratchpad/review4/r2/.

Note: from 08:35 someone edited web/ in the working tree: 46 files, including deleting saved sync (sync.ts, sync.client.ts, api/saved). My results are for the 08:22 build. File:line references are to e7acb82 (`git show e7acb82:...`).

## Scores
- Critique 30/40 (was 26):
  - status 3, real world 3, control 3, consistency 3, error prevention 3;
  - recognition 3, efficiency 3, minimalism 3, recovery 3, help 3.
- Audit 15/20 (was 14):
  - accessibility 3, performance 2, theming 3, responsive 3, anti-patterns 4.
- Disposition: **fix**. No P0 or P1 left. Eight new P2.

## F1 to F21
- F1 fixed.
  - No ORIGIN: wrong key, right key, writes and Send all work.
  - The bookmarklet and Shortcut address are http://127.0.0.1:5317.
  - With STET_ORIGIN, a page opened at localhost is refused, and it says why ("Stet takes changes only from its own address…").
- F2 fixed.
  - GET /share with the key writes nothing; only Send writes.
  - Junk is not mined for a link: text "see https://… nice", javascript:, <script>, credentials and a private IP are all refused with a reason.
  - A cross-origin link to /share writes nothing.
- F3 fixed. An added feed or repository shows its row at once. Remove takes the row away.
- F4 fixed. The status bar is gone. 0 of 118 tab stops are covered at 390.
- F5 fixed.
  - Each field error is in the live region and under its field.
  - aria-invalid lands on the right field (the last topic).
  - No stale success line.
- F6 fixed. Typing 0930 sends one PUT. Arrows commit on blur. See N4 for a new time-field bug.
- F7 fixed. A 41st source says "You can add at most 40 sources. Remove one first." It is announced, and focus goes to the address field.
- F8 fixed. No sideways scroll at 320 or 390 with a 60-character host and a 300-character path.
- F9 fixed. The key form on /share is styled. Entering the key sends the kept link and focuses the outcome.
- F10 fixed. CJK, Arabic and URL-only titles wrap on The rest at 320.
- F11 fixed.
  - Sending offline keeps the link (stet:outbox) and says so.
  - Back online, it is sent once (links.jsonl +1).
- F12 fixed for the key (focus to #key-taken), for Remove (focus to the next row) and for dialog Escape (focus back on the trigger). New focus losses are in N5.
- F13 mostly fixed (pipeline). 1 title of 80 on The rest looks cut: "…@Zai_org has just release GLM-5.4".
- F14 partly fixed. Page CLS is 0. Input-led shifts remain:
  - topic on/off 0.0232;
  - bad URL 0.0058 (the receipt line pushes content).
- F15 fixed. Each server state gives its own reason: no key, key too short, no data folder, read-only (writer lock), damaged file.
- F16 fixed. The defaults notice is gone after a change.
- F17 fixed. The topic fields are named "Name of the topic X".
- F18 partly fixed. On /share without a title, the host shows twice (h1 "anthropic.com" and the host line under it).
- F19 fixed. The offline fallback offers Today, The rest and Saved. In-app navigation offline works on all four tabs.
- F20 fixed. Remove sits at the right end of its row.
- F21 not fixed.
  - The limiter keys on getClientAddress. ADDRESS_HEADER is documented only in a review, not in the deploy notes.
  - 127.0.0.1.nip.io and 10.0.0.1.sslip.io are accepted by /share and by add-source. Decimal, hex and IPv6-mapped forms are refused.

## New findings
- **N1 P2, The rest: raw Markdown backticks shown.**
  - 15 text runs on /rest show literal backticks.
  - In summaries: "Added \`overflowY="scroll"\` …".
  - In the new story line: "In today's edition: Claude Code 2.1.337 makes \`claude -p\` exit 1…". The line also breaks inside the code ("claude -" / "p").
  - Today renders these as code.
  - RestItem.svelte:31 (summary) and :32 (story.headline as plain text). Shot: r2/shots/rest-belongs.png.
- **N2 P2, Settings: the zone picker is slow to open and to filter.**
  - It renders all 419 zones at once.
  - Opening, unthrottled on this machine (3 runs): 227, 428, 449 ms. With 200 sources: 205, 216, 318 ms.
  - At 4x CPU: about 1.0 s to open, 730 to 890 ms for the first keystroke.
  - INP is poor.
  - settings/+page.svelte:505 (each view.zones). Render only the matches, or window the list.
- **N3 P2, Settings: hydration is 3 to 4 times slower than phase 1.**
  - Unthrottled long task: 188 to 225 ms (68 sources) and 223 to 334 ms (200 sources). Phase 1 with native controls: 55 to 82 ms.
  - At 4x: 583 to 767 ms and 849 ms. TTI 1.0 to 1.2 s.
  - Most of the cost is per-row Bits components: 73 checkboxes plus collapsibles. See Weights.
- **N4 P2, Settings: the time field saves a time the user never chose.**
  - From 07:45, click the minute, Backspace twice, Tab.
  - It saves and shows 07:04: the value after the first Backspace. Reproduced 3 of 3.
  - Clearing a segment should restore the last saved time, or say a time is needed.
  - ui/time-field/time-field.svelte:43: `pending` keeps the last whole value when the field goes empty, and commit() on blur (:29) sends it.
- **N5 P2, Settings: focus is lost to body after Undo and after Sign out.**
  - Undo: the receipt and its button are replaced, so focus drops (3 of 3). settings/+page.svelte:212.
  - Signing out another device: focus to body, and nothing is announced. :319 to 331. The fetch result is never checked, so a failure is silent.
  - "Sign out this device": focus to body.
- **N6 P2, forced colours: the active option is invisible.**
  - In the depth Select and the zone picker, the row being moved to with arrows has no visible mark. Its only mark is a background (bg-ink/8), which the system theme removes.
  - Only the check on the chosen value remains.
  - ui/select/select-item.svelte:5, ui/command/command-item.svelte:9.
  - Add an outline or `forced-color-adjust` with Highlight in app.css:985. Shots: r2/shots/fc2-depth-hl.png and fc2-zone-hl.png.
- **N7 P2, Settings 320 and 390: sideways scroll with a long unbroken source name.**
  - sw 443 against 320.
  - The cause is the "Failing" and "Publishing less often" links: `.set-look li > a` has justify-self start and no overflow-wrap (settings.css:78).
  - Any user name of up to 80 characters can trigger it.
- **N8 P2, Today changes after visiting Settings.**
  - After client navigation from Settings to Today, the story source lists (Story.svelte:122 ul.sources) gain margin-top 6px.
  - Cause: settings.css:94 `.sources { margin-top: 6px; }`, a global class that collides.
  - No Tailwind rule reaches Today or Saved: tw rules 0, and the computed styles of all 1,390 elements match apart from these.
- **N9 P3, Buttons lose their ink colour.**
  - tailwind-merge drops tw:text-ink and tw:text-ink-2 when the class string also has tw:text-button or tw:text-label-large.
  - All 23 Buttons render the UA buttontext: #000 in light, #fff in dark.
  - Quiet buttons (Undo, Copy, Sign out, Keep it) show full black instead of ink-2.
  - lib/utils.ts:10, the extendTailwindMerge config.
- **N10 P3, The rest at 200% text, 320: .ri-meta overflows by 70 px.** Example: "2 releases, 0.73.0-nightly.20261205…" (rest-item.css:38).
- **N11 P3, The zone picker opens at UTC, not at the current zone.** `disableInitialScroll` (+page.svelte:501). The chosen zone is out of view.
- **N12 P3, Device sign-out buttons share one name.** Every one is called "Sign out the device first used 6 December". The visible line has the time; the hidden label does not (:733).
- **N13 P3, Copy while changes are off.**
  - The subtitle still says "Each change is saved as you make it" (:444) when no key is set, the key is too short or the server is read-only.
  - After Undo, the receipt "Undone." carries another "Undo".
- **N14 P3, The name length limit is not enforced in the field.** The topic name field allows 40 characters (maxlength 40), but the rule is 28. The error comes only after leaving the field.
- **N15 P3, Without JavaScript, /share shows a Send button that does nothing.** The no-JS key form works (303 to ?key=ok).
- **N16 P3, With STET_ORIGIN set, the bookmarklet and Shortcut address use location.origin.** Opened at another name, they point to an address the server refuses.

## Weights
- Today:
  - external JS 54.2 KB brotli (phase 1: 51.2), inline JS 3.1 + 0.4 KB;
  - total 57.8 KB against 60 KB, so 2.2 KB headroom;
  - page data 9.1 KB and inline CSS 6.0 KB on top;
  - no Bits chunk and no tw rules on Today.
- Settings:
  - own JS 88.3 KB brotli (route node 57.8 KB, Bits chunk 27.5 KB, plus 3 small); total 132 KB;
  - at 4x CPU: TTI 1.0 to 1.2 s, against 0.75 to 0.85 s for Today.
- Deferring the zone picker and the dialogs would matter little at load.
  - Their content is not mounted until opened, so deferring saves only download and compile. My estimate: a few KB and tens of ms at 4x. I did not measure this.
  - The load cost is hydration of the always-present Bits parts: checkboxes per topic and source, collapsibles, three Selects and the TimeField.
  - The fix that matters is N2: don't render 419 rows on open.
- The rest 83.5 KB and Share 79.5 KB of transferred JS, both with the Bits chunk.

## Today and Saved
- The web/shots reference shots were regenerated today (07:55 to 08:22) and are gitignored. So I built the first slice (348ec9e) in scratch and compared pixels on the same data at 5 widths, light and dark.
- Today: identical except the nav. The rest tab and the Settings link are new (rows 22 to 48, and the foot bar at 390).
- Saved: the nav, plus the new sync note ("Kept on this device only. With the owner key…") and the shorter count line. These are intended copy, not a style leak.
- N8 is the one style leak.

## Controls: drawn for this world or stock?
- Drawn for this world:
  - the checkbox (pencil tick);
  - the collapsible "+ Edit" (matches the app's disclosures);
  - the time field (hairline box, tabular figures);
  - the dialog type and buttons.
- Still stock shadcn:
  - Select and Command rows: grey hover fill, a left check icon, 44 px rows;
  - the search input inside the popover, with a double ring (border plus 2px outline);
  - the alert dialog has no scrim, so it reads as a block dropped onto the page.
- These are taste notes, not defects.

## Other checks that passed
- Detector: 0 findings on /rest, /settings and /share at 390x844 and 1280x800. On src, 1 advisory: app.html body rgb(0,0,0).
- Contrast, keyed, light: values 16.41, help 6.31, borders 6.31. Dark: 14.49, 7.67, 7.67. With no key, borders are faint, but disabled controls are exempt.
- Accessibility tree:
  - the time field is a group "Ready by" with spinbuttons "hour, Ready by";
  - zone trigger "Time zone Europe/Berlin…";
  - depth combobox "Stories in an edition" with a description;
  - checkboxes named by topic and source; the dialog is role alertdialog, labelled.
- Popover: focus goes to the search ("Find a time zone"), Escape returns to the trigger, an empty search says "No zone by that name."
- 200% text at 320: Settings and Share have no sideways scroll. The popover and dialog fit (dialog 16 to 828 px).
- On-screen keyboard (390x420): focused fields sit above the 56 px foot bar. The zone popover keeps its search visible with about 3 rows.
- Reduced motion: nothing animates.
- Security from the browser:
  - the session is httpOnly SameSite=Strict, and the hint cookie is the only one readable;
  - no key or token in page data, the SW caches or storage;
  - cross-origin fetch, form POST and no-cors writes fail; GET on /api is 405;
  - headers: no-store, frame-ancestors 'none', nosniff, DENY;
  - reader text is never HTML.
- States: no data folder, no key, key too short, read-only (second server on the same folder), damaged settings, old edition without rest, 40 sources. All are clear, and all disable correctly.
- Saved sync: two contexts, 4 saves across Today and The rest. The order is the same on both, newest first. One early run showed nothing on the second device; 3 later repeats were fine, so I do not report it.

## Not tested
- A real on-screen keyboard and the visualViewport (emulated with a short layout viewport).
- Real screen readers (NVDA, VoiceOver): checked through the accessibility tree only.
- Windows High Contrast on real hardware (emulated forced-colors).
- The pipeline's handling of nip.io and sslip.io hosts at fetch time.
- Rate-limit behaviour behind a real proxy.
- The uncommitted working-tree changes made after 08:35, including the removal of saved sync.
