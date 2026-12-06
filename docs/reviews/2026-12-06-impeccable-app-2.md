# Impeccable second review of the app

Independent Opus agent, 2026-12-06, own Playwright measurements against the real edition (5 stories, 35 cut items). Recorded by the harness from the agent's report. Critique 27/40 (was 25), audit 14/20, detector 0 findings, finish disposition: fix.

Re-test of the first review: F1 to F13, F15 to F17, compression, skip link all fixed (F4 mostly, F12 for the primary link only). F14 partly: code inside an insertion renders at 400 because the mono face has one weight.

Measured: contrast light ink 16.41, ink-2 9.34, ink-3 6.31, struck 5.66, pencil 6.47; dark 14.49, 10.35, 7.67, 8.22, 7.76. JavaScript about 53 KB brotli with the inline marks script and data (budget 60). HTML 140 KB raw, 21 KB brotli; 59 KB of the raw page is the closed cut list. Layout shift 0. No overflow from 320 to 1600. Time zone output identical under four browser zones. 0 of 103 tab stops hidden.

## New findings

- N1, P1, `web/src/app.css:564`. `.sources span` also matches the name spans inside each source link, so every multi-word source in "Details and sources" overlaps itself, shrinks and turns grey. Fix: `.sources li > span`.
- N2, P1, `service-worker.ts`, `+error.svelte`. Offline, tapping Today from Saved shows "This page did not load" although the edition is on the device. In-app navigation fetches `/__data.json`, which the service worker does not keep. The error copy is false.
- N3, P2, `app.css:767`. At 1000 px and up the wordmark link is 576 px wide; its focus ring wraps the date.
- N4, P2. 25 of 35 cut reasons are "below the cut on substance"; "Could not verify" reads as doubt about the news; titles up to 80 characters are clamped mid-phrase, on Saved too.
- N5, P2, `app.css:783`. Margin notes span grid rows 1 to 4 and share out their height: a Saved cut item's reason sits 40 px under its title; opening a story moves text 2 px.
- N6, P2, `app.css:201`. At 200% text code breaks inside a flag: "codex -" / "-cloud".
- N20, P2, `app.css:674`. Single-line cut-title links are 24 px tall.
- N7, P3. Code inside an insertion at 400.
- N8, P3, `marks/geometry.ts`. The strike starts in the word space, 2 px from the previous word.
- N9, P3, `app.css:290`. An insertion that starts a line is indented 0.46em, breaking the left edge.
- N10, P3, `app.css:476`. `text-wrap: pretty` with unbreakable code leaves a 121 px hole on line one.
- N11, P3, `format.ts`. The cut summary breaks a number from its noun.
- N12, P3, `app.css:105`. Dark struck colour reads almost as strong as ink.
- N13, P3, `marks/dom.ts`. The opener draw stutters during hydration.
- N14, P3. Opener caret 5 px from the edition line at 768; at wide widths the edition line is off the opener's last baseline.
- N15, P3. Phone tab order: header, bottom tabs, then content. Source-link names gain stray spaces for screen readers.
- Finish: no DESIGN.md; 5 icons with no provenance.

Amendments: 1 to 5, 8, 12, 14, 15 met. 6, 7, 10, 11, 13 partly. 9 not exercised on real data.

Not tested: iOS text size, real Safari, real install, real screen reader, storage eviction.
