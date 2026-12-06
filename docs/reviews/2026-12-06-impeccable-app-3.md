# Impeccable third review of the app

Independent Opus agent, 2026-12-06, own Playwright scripts, real edition plus an extreme test edition. Recorded by the harness from the agent's report. Critique 28/40 (was 27), audit 16/20 (was 14), detector 0 findings on the pages, finish disposition: fix (one P1).

Re-test of the second review: N1, N2, N3, N5, N6, N8, N10, N11, N12, N14, N15, N20 and the finish items fixed. N4 mostly (pipeline). N9 and N13 partly. N7 not fixed, accepted (amendment 18).

Measured: contrast light 16.41 / 9.34 / 6.31 / 5.66 / pencil 6.47; dark 14.49 / 10.35 / 7.67 / 5.43 / 7.76. 23 tab stops on Today, none hidden. About 56 KB of JavaScript with inline scripts against 60. HTML 145 KB raw, 22.9 KB brotli. Layout shift 0. No overflow from 320 to 1600 in 10 px steps. Reduced motion: no animations.

## Findings

- R1, P1, `web/src/lib/save/saved.svelte.ts:8`. Re-saving an item just removed on Saved fails: the item is a `$state` proxy and IndexedDB cannot clone it. The page shows a false error and the item is lost on reload.
- R2, P2, `Today.svelte:41`. "Copy kept at 07:45 GMT+5on 6 December": a dropped space.
- R3, P2, `DeltaLine.svelte:13`. Screen-reader names run two words together on added headlines ("0.174.0starts").
- R4, P2, `Trim.svelte:30`. At 200% text and 320 px, Saved scrolls sideways 66 px: "Cut from No. 1, 6 December" cannot wrap.
- R5, P3, `app.css:300`. An insertion that directly follows a struck phrase and starts a line is indented 10 to 12 px (widths 402 to 504).
- R6, P3, `service-worker.ts:167`. Offline, an unknown URL says no edition is kept even when one is.
- R7, P3. The "No connection" notice stays after the connection returns.
- R8, P3. The opener draw overlaps a 53 ms long task.
- R9, P3. Forced colours: the current tab's underline disappears; marks keep their own blue.
- R10, P3. The focus ring on the circled stet touches its hint.
- R11, P3. "0 items kept on this device, newest first; 2 just removed".
- R12, P3. At 200% text code breaks after an inner hyphen ("llama-" / "server").
- R13, P3. Code inside an insertion at 400 (accepted).
- R14, pipeline. "Claude Code `claude -p` runs exit 1 when ..." is not grammatical and the insertion does not start with its verb.
- R15, P3. When nothing was cut the opener strikes "6 items" and inserts "6 stories".
- DESIGN.md's type scale misses 7 font sizes the stylesheet uses.

Not tested: real iOS Safari, iOS text size, install, a real screen reader, touch, storage eviction, two tabs saving at once.
