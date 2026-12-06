# Impeccable final re-test of the app (commit e83d259)

Date: 2026-12-06. Disposition: fix. Critique 33/40, audit 18/20. No P0 or P1; one P2 (keyboard use of a select that loads late).

# Stet review 4, final re-test, commit e83d259

## How it was run
- Built e83d259 with `pnpm build` at 13:48:56 UTC, while web/ was still clean.
- From 13:54 on, someone edited web/ in the working tree, against the agreement: 23 changed files and one new file, including TimeInput, select-trigger-light, the settings and share pages, sessions.ts, origins.ts, send.ts and the inbox and owner handlers.
- To keep testing e83d259, I copied its build, server.js and origins.ts to r4/app (via `git archive`) and ran every server from that copy. The servers that ran before the switch started before origins.ts changed, so they also ran e83d259.
- Data was always a copy:
  - r4/tdata: test data;
  - r4/data: a copy of the live data folder, used for the real edition;
  - r4/dun, r4/dtitle, r4/dold, r4/dnew: copies for single tests.
- Ports 5317 to 5319, one browser at a time. All my servers are stopped; 5311 was not touched.
- Shots: r4/shots. Scripts: r4/*.mjs.

## Scores and disposition
- Critique 33/40 (was 31): status 3, real world 4, control 3, consistency 3, error prevention 3, recognition 4, efficiency 3, minimalism 4, recovery 3, help 3.
- Audit 18/20 (was 17): accessibility 3, performance 4, theming 4, responsive 3, anti-patterns 4.
- **Disposition: fix.** There is no P0 or P1. One P2 remains: R1, keyboard input in a late-loading select.

## 1. The four P2s
**N4: fixed.**
- Three runs each, from 07:45:

| Input | Sent | Field shows | Message |
|---|---|---|---|
| Clear the minute, Tab | nothing | 07:45 | "Not a time: it is back to 07:45, unchanged. Type it as 09:30 or 0930." |
| Clear the hour, Tab | nothing | 07:45 | same message |
| Empty, Tab | nothing | 07:45 | same message |
| "7.5" | nothing | 07:45 | same message |
| 25:00, Enter | nothing | 07:45 | same message |
| 25:00, Tab | nothing | 07:45 | same message |
| 0930, Enter | one PUT 09:30 | 09:30 | "Saved. Undo" |
| Paste "9:30 am" | one PUT 09:30 | 09:30 | "Saved. Undo" |
| Paste "21:30" | one PUT 21:30 | 21:30 | "Saved. Undo" |

- In every refused case aria-invalid becomes true.
- Two P3s remain:
  - **P3-a, paste "9:30 pm" saves 09:30 (3 of 3).** maxlength 5 cuts the paste to "9:30 " and the parser trims the space. The field shows 09:30 and the change can be undone. Code: TimeInput.svelte:38 and settings/time.ts:7.
  - **P3-b, the error outlives a correction (3 of 3).** After "Not a time", typing the saved time again (0745 Enter, or 07:45 Tab) leaves the message and aria-invalid=true. settleTime returns neither send nor restore, so nothing clears errors.time. Code: TimeInput.svelte:24-27.

**R1: partly fixed.** The lazy chunks were held back 1.5 s; each case ran 3 of 3.
- Fixed:
  - One click on depth: the list opens when the code arrives, and a mouse pick saves (one PUT).
  - Kind: the same.
  - Zone search: the field takes focus at once. "berl" typed before the list arrived is kept and becomes "berlin"; the list filters to Europe/Berlin and focus stays in the field.
  - Focus on depth, then typing in a topic name: no PUT while typing, focus stays in the name field, and the value is whole.
  - No layout shift without input.
- **Still P2:** after a press on the plain depth or kind field, the real list mounts open, but focus falls to `<body>`.
  - ArrowUp, ArrowDown and Enter do nothing; only Escape works.
  - After a mouse pick, focus also stays on body; on a normal load it returns to the trigger.
  - Keyboard users cannot use the list that opened. The window grows on a slow network.
  - Cause: wake() deliberately leaves focus to the open list (settings/+page.svelte:553), but a Bits Select mounted with open=true does not take focus (ValueSelect.svelte:10).
  - Shot: r4/shots/r1-depth-open-late.png. The list also sits above the field, not over it as on a normal open.

**R2: fixed.** Service worker on, device with the key, 2 runs:
- Offline, The rest shows the "Send a link" box both in-app and after a reload.
- A link sent offline says "No connection. The link is kept on this device and sent when the connection is back."
- Offline Settings lists the kept link and never says the key is needed.
- Back online, exactly one POST is sent and the link is listed.
- A device without the key still gets no box on The rest, and Settings says the key is needed.
- Shot: r4/shots/r2-offline-rest-keyed.png.

**N3: fixed on a quiet machine.** Longest task on Settings load, cold, 390x844, 4x CPU, five runs per round, four rounds:

| Round | Load average | With the key | Without the key |
|---|---|---|---|
| 1 | 2.4 | 170-245 ms | 220-272 ms |
| 2 | 2.5 | 161-186 ms | 138-273 ms |
| 3 | 2.2 | 192-401 ms | 165-240 ms |
| 4 | 0.4 | 179-206 ms | 176-189 ms |

- On the quiet machine (round 4), all ten runs are under 250 ms.
- Over 250 ms happened only under load from other processes, and never in three rounds running for either case, so it is not a defect.
- Controls go live at 665-849 ms; first contentful paint is 324-600 ms.

## 2. Partly fixed and P3 items from report 3
| Item | Result | Evidence |
|---|---|---|
| N10 at 200% text | Fixed | 320 and 390: no sideways scroll, nothing clipped; the old story line is gone. Shot: rest-200-320.png |
| F14 | Partly | See below |
| Kind list offset | Fixed | dx 0 from its field (27 px wider) |
| Zone search outline | Fixed | The focus ring now sits on the panel edge, one box. Shot: ctl-zone-open-390-light.png |
| Device list | Fixed | This device plus 5, then "+ 14 other devices, used less recently"; "Sign out all other devices" |
| Spoken zone name | Fixed | Accessible name "Time zone Asia/Tashkent, GMT+5" |
| Start-up line | Fixed | See below |
| Retired sync keys | Fixed | Both keys gone after visiting /, /saved, /rest and /settings |
| No-JS send keeps the title | Fixed | 303 to `/share?url=…&title=…&sent=sent`; the heading keeps the title (tags stripped, quotes and 語 intact) |
| Today 2 px move under "Show N more" | Fixed | 0 px in 72 presses (3 runs x 4 buttons x 3 positions x 2 heights), real edition, 320 wide. Cut.svelte:188-190 |

- **F14, partly fixed:**
  - Short errors move nothing.
  - The private-network error runs to 4 lines at 320 and 3 at 390, so the Name field moves 40 px and 21 px. The slot keeps only two lines (`#url-said { min-height: 2.9em }`, settings.css:99).
  - Shot: r4/shots/f14-private-320.png.
- **Start-up line, by setting:**

| Setting | Line printed | What answers |
|---|---|---|
| STET_ORIGIN=http://stet.test:5319 | "Stet on http://stet.test:5319" | 200 there, 421 at 127.0.0.1 |
| HOST=0.0.0.0 | "Stet on http://localhost:5319" | 200 there |
| HOST=::1 | "Stet on http://[::1]:5319" | 200 there |
| HOST=127.0.0.2, no origin | "…answers at no address: set STET_ORIGIN…" | — |
| Same host under http and https | Refuses to start, naming both | — |

## 3. New in this build
**Unreadable settings file: correct.**
- The notice says: "Changes are off: the settings file could not be read, so Stet writes nothing over it. … The file is <absolute path>." It is followed by "What failed".
- A device without the key sees "reader/settings.json in the data folder", not the path.
- No time, depth, topic or add-source controls are shown.
- A valid PUT gets 423 "unreadable", and the file is untouched.
- "Start again from the defaults" opens a confirmation ("Start again" or "Keep the file"). Escape returns focus to the button with no request sent.
- Confirming sends one POST. The page says "Started again from the defaults. The file that could not be read is kept as settings.unreadable-2026-12-06T14-07-26Z.json." and moves focus to the edition heading. The old bytes are kept exactly, and the controls return.

**Sign-out with a damaged sessions file: the server is correct, the page around it is not (P3).**
- What works:
  - "Sign out this device", "Sign out all other devices" and the API all answer 503 and keep the cookie.
- **P3-c, the page contradicts itself.**
  - The page says "Not signed out. Not signed out: Stet could not read…": refusal() adds a prefix to a message that already starts with it (owner.ts:137 with settings/+page.svelte:416).
  - Next to that message, the reloaded page says "This device does not have the owner key. Enter it", because a damaged file reads as no session.
  - The page never says the device list is damaged.
- **P3-d, entering the key rewrites the damaged file.**
  - Entering the key again then succeeds (200) and replaces the damaged sessions.json with a new file (new salt, this session only).
  - No copy is kept and nothing is logged. Unlike settings, the damaged file is simply lost.
  - The effect is safe (every other device is signed out), but silent. Code: sessions.ts:85-92 via owner.ts:131.

**"Sign out all other devices": correct.**
- The confirmation reads "Every device but this one needs the owner key again…".
- After it, the page says "Every other device is signed out. This one keeps the key." and focus goes to the "This device" heading.
- The list drops from 6 rows plus the fold to 1 row, and the button disappears.
- Afterwards device A still has the key and device B does not.

**Sent links listed by title: correct.**
- A link the edition read shows its title, for example "AI SDK 7.1.1", or "Served over the HF CDN…" clipped to one line.
- Other links show the host and a short path ("example.org/a/very/long/path/that/keeps…"), and the link still goes to the whole address.
- Shot: r4/shots/links-real.png.

**The rest's opening: correct.**
- The first find's top is at 293 px at 390x844, 291 at 320x568 and 297 at 1280.
- Shot: r4/shots/rest-open-390.png.

**"In No. 1" link: correct.**
- There are 6 such links. The accessible name is "In No. 1 : <headline>"; the space before the colon comes from the hidden span.
- The target is 44x44.
- At 200% text it stays on one line with no clipping. Its hit area overlaps Save's by 3 px, which I accept.

**One line of words per topic: correct.**
- With the key, it is one line ending in an ellipsis; the whole list is in the field description and in Edit.
- Read-only shows every word wrapped, with no Edit, which I accept.
- **P3-e, words break mid-word at 200% text, 320 wide.** "Edit" breaks as "Edi/t" and "Research" as "Researc/h". The .topic-open link can shrink and .topic-name breaks anywhere (settings.css:92 and :101-107). Shot: r4/shots/topics-200-320.png.

## 4. Today and Saved, leaks, weights, scanner
- Compared pixel by pixel against 348ec9e (the first slice) on the same data, at five widths, light and dark. The only differences are the nav (Settings link, The rest tab) and Saved's "1 item, newest first." with "Saves are kept on this device only." at the foot. Shots: r4/cmp/side-*.png.
- Style leaks: none. 9 client navigation pairs each way all match a direct load.
- Forced colours: the chosen row is marked with a bar and the active row is underlined.
- No horizontal overflow at 200% text, 320 wide, on all five pages.
- Weights, brotli, counted the same way as walk.ts:
  - Today: 55,445 bytes of external JS plus 3,144 bytes of inline marks = 58,589, under 60,000 (was 58.2 KB).
  - Settings at load: 87.6 KB, of which 43.4 KB is its own.
  - Settings' idle code with the key: 33.1 KB, so 76.5 KB of its own in all against the 70 KB aim (was 91.8 KB).
  - The confirm dialog adds 3.5 KB when it opens.
  - **P3-f:** read-only no longer fetches the zone list, but still fetches the select code (26.2 KB), because the idle wake at settings/+page.svelte:556-566 does not check canChange, unlike the zone list's :332.
- Design-rule scanner: 0 findings on all five pages at 390x844 and 1280x800, and 0 on e83d259's web/src.

## 5. Controls, as the owner would judge them
- Time field: one 84x44 box with tabular 09:30, so it reads as a time. It falls short only on the P3-a/b edge cases above.
- Depth select: reads as a field, and its list has the proof-mark bar. On a late load it falls short (R1, r4/shots/r1-depth-open-late.png).
- Kind select: closed and open now line up with the field (r4/shots/ctl-kind-open-390-dark.png). It shares R1.
- Zone picker: one box in the page, search at once, the current zone first.
- Checkbox: fine.
- Topic Edit and fields: fine at 100%. At 200% "Edi/t" breaks (r4/shots/topics-200-320.png).
- Add-source form: fine. The long error moves the Name field (r4/shots/f14-private-320.png).
- Confirm dialog: a quiet backdrop, Remove and "Keep it", with focus kept in the dialog.
- Device list: pruned and readable.
- Sent-link rows: titled.
- Read-only list: plain text.

## 6. Findings
- P0: none.
- P1: none.
- P2:
  - **R1 (partly fixed):** a select pressed before its code arrives opens with focus on body. Keys do nothing, and focus is lost after a pick. Code: settings/+page.svelte:553, ValueSelect.svelte:10.
- P3:
  - **a:** paste "9:30 pm" saves 09:30 (TimeInput.svelte:38, time.ts:7).
  - **b:** the time error stays after the saved time is typed again (TimeInput.svelte:24-27).
  - **c:** a damaged sessions file gives "Not signed out. Not signed out:" next to "This device does not have the owner key" (owner.ts:137, settings/+page.svelte:416).
  - **d:** entering the key replaces a damaged sessions.json with no copy and no log line (sessions.ts:85-92, owner.ts:131).
  - **e:** at 200% text "Edit" and topic names break mid-word (settings.css:92, :101-107).
  - **f:** read-only Settings fetches 26.2 KB of select code (settings/+page.svelte:556-566).
  - **F14 rest:** an error longer than two lines moves the form 21-40 px (settings.css:99).

## Not tested
- A real phone keyboard.
- Real screen readers.
- Windows High Contrast on real hardware.
- https behind a real proxy.
- Whether the pipeline uses the defaults when settings.json is unreadable (the notice says it does).
- The pipeline's nip.io handling.
- F13 and F21 (not asked).
