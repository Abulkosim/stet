# Impeccable third re-test of the app (commit 0f28e7e)

Date: 2026-12-06. Disposition: fix. Critique 31/40, audit 17/20. No P0 or P1; four P2.

# Stet, review 4, third re-test, commit 0f28e7e

The build is `pnpm build` at 0f28e7e. The web/ tree was clean and unchanged during the run.

Servers:
- 5317 had no origin set, on 127.0.0.1.
- 5319 had STET_ORIGIN=http://stet.test:5319, reached through a host-resolver rule.
- The owner key was 32 characters, with one data folder per server.

All servers are stopped. Shots and scripts are in /tmp/claude-1000/s/902498789807/scratchpad/review4/r3/.

## Scores and disposition
- **Critique 31/40** (was 30): status 3, real world 3, control 3, consistency 3, error prevention 3, recognition 3, efficiency 3, minimalism 4, recovery 3, help 3.
- **Audit 17/20** (was 15): accessibility 3, performance 3, theming 4, responsive 3, anti-patterns 4.
- **Disposition: fix.** There is no P0 or P1. Four P2s remain:
  - N4 is not fixed;
  - the lazy controls drop input (R1);
  - a device with the key is treated as keyless offline (R2);
  - N3 is over its 250 ms budget.

## Re-test of N1 to N16, F13, F14, F18 and F21
- **N1: fixed.** No backtick is visible on /rest. The story line renders code as code.
- **N2: fixed.** Measured cold, five runs, at 390 wide and 4x CPU:
  - opening the zone list takes 96 to 144 ms;
  - the first keystroke takes 120 to 176 ms.
  - Only the current zone and the common zones are drawn, then at most 50 matches.
- **N3: partly fixed, still over budget.** Longest task on Settings load, cold, five runs, 390 wide, 4x CPU:
  - with the key: 330, 285, 279, 268, 286 ms;
  - without the key (read-only): 250, 238, 253, 266, 245 ms.
  - It was 583 to 767 ms before. The builder reported 153 to 251 ms; this machine is a shared 2-core box.
  - FCP is 264 to 376 ms.
- **N4: not fixed.** Reproduced 3 of 3.
  - From 07:45: click the minute, press Backspace twice, then Tab. It sends PUT 07:04 and shows "Saved."
  - Clearing the hour the same way sends nothing and leaves "––:04" on screen. No "a time needs its hour and minute" message appears, and the saved time does not come back.
  - Code: time-field-live.svelte:40-48 (commit and settle) and :61 (the setter). The first Backspace yields a whole time (07:04), which is stored as the entry, and the clear is never seen.
  - Shot: r3/shots/n4-time.png.
- **N5: fixed.**
  - After Undo, focus returns to the field (3 of 3).
  - Signing out another device focuses the next "Sign out" and announces "That device is signed out."
  - Signing out this device focuses the key field and announces "This device is signed out."
- **N6: fixed.** In forced colours, the active row of the depth select and the zone list is underlined, and the chosen row has a bar. Shots: n6-depth-fc.png, n6-zone-fc.png.
- **N7: fixed.** With the hostile data, Settings and The rest do not scroll sideways at 320 or 390.
- **N8: fixed.** I compared the computed styles of every element after client navigation, in both directions, for Settings, The rest, Today and Saved (9 pairs). All match a direct load.
- **N9: fixed.** Buttons are ink (35) or ink-2 (12). None is #000.
- **N10: partly fixed.** At 200% text and 320 wide, no page scrolls sideways. But the story line on The rest ("In No. 1: …") clips and overlaps:
  - the code "claude -p" drops to its own line with its first letter cut ("laude -p");
  - the line above ends in an ellipsis.
  - Cause: rest-item.css:26-37 combines nowrap with overflow:hidden on the link, while inline code wraps.
  - At 100% on phones the line is a one-line ellipsis ("Claude Code 2.1.337 makes claud…").
  - Shot: r3/shots/n10-rest-200.png.
- **N11: fixed.** The current zone is listed first, with a bar; the common zones follow.
- **N12: fixed.** All 21 sign-out buttons have different names ("device 2 of 20, first used … at 16:23 GMT+5").
- **N13: fixed.**
  - When changes are off, the subtitle drops "Each change is saved…".
  - After Undo the receipt is "Undone." with no second Undo.
- **N14: fixed.** The name field's maxlength is 28.
- **N15: fixed.**
  - Without JavaScript, /share has a form that POSTs to /api/inbox, and it sends (1 line written, "Sent. It waits for the next edition.").
  - Without the key, it says "Enter it below, then send again" and shows the key form.
- **N16: fixed by the origin rule.**
  - Other hosts get 421.
  - At the configured origin, the share address and the bookmarklet use http://stet.test:5319.
- **F13: not fixed** (pipeline). One title on /rest still stops mid-sentence with no ellipsis: "…capability-based lines as soon as". If the source is cut, an ellipsis would say so.
- **F14: mostly fixed.**
  - Topic on/off and depth changes shift nothing now.
  - The address error line still shifts content by 0.006 when it appears.
  - Page CLS is 0.
- **F18: fixed.** Without a title, the host shows once. The full address sits under "+ The whole address".
- **F21: fixed for the limiter.**
  - deploy/README.md:61 and :149 now document ADDRESS_HEADER and XFF_DEPTH.
  - 127.0.0.1.nip.io, 10.0.0.1.sslip.io and localtest.me are still accepted by /share and by add-source. pipeline/src/net.ts:102 resolves DNS before fetching; I did not test the fetch side.

## New in this build
**The origin rule works.**
- With no origin set:
  - localhost, 127.0.0.1, [::1], LOCALHOST and any port are answered (200);
  - 127.0.0.1.nip.io, localhost., 127.1, 0.0.0.0, "localhost:5317@evil.com" and an HTTP/1.0 request with no Host all get 421 in plain text;
  - static files also get 421.
- With STET_ORIGIN=http://stet.test:5319:
  - 127.0.0.1 and other.test get the plain 421 page;
  - stet.test:5319 works for the key, Send, the share address and the bookmarklet;
  - the cookie is not Secure (correct over http), and there are no absolute URLs in the HTML.
- P3: the startup line still prints "Stet on http://127.0.0.1:5319", an address that answers 421 (web/server.js).

**Read-only mode shows values as text.**
- With no key, a key that is too short, no data folder, or the writer lock, Settings shows a labelled list ("Ready by 07:00 / Time zone … / Stories in an edition At most 6") and no controls.
- The messages are specific to each case.
- Shot: r3/shots/settings-1280-light-top.png.

**The key form without JavaScript works.** It answers 303 to /settings?key=ok and sets the session cookie.

**Sign-out:** see N5. Escape on the dialog returns focus to the trigger.

**Lazy controls (R1, P2): visible but dead during the swap, and input is lost.**
- With the lazy chunks held back 1.5 s:
  - a click on the depth select opens nothing; a second click is needed;
  - focus plus ArrowDown on depth opens nothing;
  - "0930" typed into the time field is lost (it stays 07:00, no PUT);
  - "berl" typed after opening the zone list is lost. The panel says "Getting the zones." and has no field to type into.
- What works:
  - focus survives every swap: it lands on the live control's matching part;
  - there is no layout shift at the swap (0 entries);
  - the remove dialog opens once its chunk arrives, and Escape returns focus.
- With no delay, at 4x CPU, the controls become live at 713 to 831 ms against FCP at 280 to 330 ms. That is about a 0.4 to 0.5 s window, longer on a slow network.
- Code:
  - ui/select/select-trigger-light.svelte:24-26 wakes the select but does not open it;
  - ui/time-field/time-field.svelte: the light spans drop keys;
  - settings/+page.svelte:316-322: openZones shows no input until ZoneList loads.
- Fix: remember the pending open or keys and replay them after the swap. For the zone list, draw the search field at once.

**Share page.**
- Tags in a title are stripped: `<img onerror>`, `<b>` and `<script>` never run.
  - The text "window.__x=2" from inside the script tag shows as text, and a literal "&amp;" shows as typed. This is acceptable.
- An empty or whitespace url gives "Nothing came to send."
- A title alone is refused with a reason.
- An Android-style text= link is taken.
- Sending without JavaScript works (N15).
- P3: after a no-JS send, the redirect drops the title, so the heading falls back to the host.

**Offline outbox (R2, P2): a device that has the key is treated as keyless.**
- What works:
  - /share offline keeps the link and says so;
  - back online it is sent once (links.jsonl +1), and the outbox empties.
- What breaks:
  - offline, on The rest, a device that has the key gets "Set up link sending" instead of the send box, so no link can be kept from there (SendLink.svelte:77, fed by rest/+page.svelte:90);
  - on Settings offline, the box says "Sending needs the owner key, once on this device" to that same device (settings/+page.svelte:767 maps unknown to none; SendLink.svelte:72).
- Shot: r3/shots/offline-rest-keyed.png.

**Saved.**
- The empty state says "Saves are kept on this device only." once.
- The list says it once, at the foot.
- Stores written by the e7acb82 build (with sync) and by the first slice (348ec9e), each built in scratch and opened in the same browser profile, list the same items in the same order. Today shows them as saved, and a new save is added on top.
- P3: the retired keys stet:saved-tombs and stet:saved-sync were still in localStorage after the new build opened Saved and Today, although saved.svelte.ts:45 is meant to remove them.

## The 2 px move on "Show N more" (Today, 320)
- The cause is Cut.svelte:36: after the rows appear, `.trim-link.focus()` runs without preventScroll.
- The new first row's 44 px link target is taller than the button it replaces. When that row is not fully in view, Chrome scrolls it in, and everything above moves by the overhang.
- What I measured:
  - button at mid-screen: nothing moves;
  - button at the top edge: the page moves 10 px;
  - button at the bottom edge: the page moves 14 px.
- At the coordinator's scroll position the overhang was presumably 2 px.
- Fix: `focus({ preventScroll: true })`, then scroll only if the row is off screen.

## Weights
- Today: 54.7 KB brotli external JS plus 3.5 KB inline JS, so 58.2 KB against 60 KB (1.8 KB headroom).
  - Page data is 9.1 KB, inline CSS 6.2 KB.
  - There are 0 Tailwind rules on Today and Saved.
- Settings: 85.6 KB at load, of which 41.6 KB is its own (not shared with Today).
  - 50.2 KB more is loaded when idle: time field 12.9 KB, select and command 18.3 KB, zone list 6.9 KB, Confirm 3.5 KB, and others.
  - Own JS in total is 91.8 KB against the 70 KB aim. The load-time part is under the aim.
- Read-only mode still fetches the zone-list chunk when idle (P3).
- Detector: 0 findings on /, /saved, /rest, /settings and /share at 390x844 and 1280x800. On src, 1 advisory: app.html body rgb(0,0,0).

## Today and Saved against the first slice
- I compared pixels on the same data at 5 widths, light and dark, against 348ec9e built in scratch.
- Today: only the nav differs (The rest tab, Settings link). The same holds with a story opened and after a save.
- Saved: the nav, plus "Saves are kept on this device only." and the shorter count line ("1 item, newest first.").
- There is no style leak in either direction (see N8).

## The controls, judged as the owner would
These now look drawn for this design:
- Depth and kind selects (closed): a hairline box with a small chevron. The open list uses the proof-mark idiom: a bar for the chosen value, an underline for the active one. No grey fill, no check icon.
- Zone list: in the page under the field, serif rows, bar and underline. It reads as part of the page, not a floating kit popover. Shot: r3/shots/ctl-zone-open-390-dark.png.
- Time field: plain hairline box, tabular figures, an inverted ink block on the focused part.
- Checkbox: a hairline square with the pencil tick.
- Topic edit: an "Edit" link that opens Name and Words fields on hairlines.
- Dialog: a scrim now, a serif title, a hairline primary button and an underlined "Keep it".
- Read-only values: a labelled list on hairlines.

These still fall short:
- Kind select: the open list is item-aligned and juts 13 px left of its trigger, while the depth list drops straight below its trigger. The two selects place their lists differently. Shot: r3/shots/ctl-kind-open-390-dark.png.
- Zone search field: an inset box with a double ring inside the panel's own box. Three nested rules read as kit chrome. Shot: r3/shots/ctl-zone-open-390-dark.png.
- Device list: 21 identical rows, each with its own "Sign out". It is functional but heavy, and nothing ever prunes the sessions. Shot: r3/shots/ctl-device-390-light.png.

## Other new P3s
- The zone trigger's accessible name reads "Asia/ Tashkent" (the <wbr> becomes a space). settings/+page.svelte, zoneName snippet.
- The time-field parts are 22 to 23 px wide, under the 24 px minimum target. time-field-live.svelte segClass.
- The share confirm page hides the full address behind "+ The whole address". The user confirms a link without seeing its path by default.

## Not tested
- A real on-screen keyboard.
- Real screen readers (I used the accessibility tree).
- Windows High Contrast on hardware (emulated).
- https behind a real proxy, and Secure cookies there.
- Whether the pipeline refuses nip.io and sslip.io at fetch time.
