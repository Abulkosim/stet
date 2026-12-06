# Impeccable critique, audit and finish review of the app

Run by an independent Opus agent on 2026-12-05 against the built app and the real edition No. 1. Recorded by the harness from the agent's report. Scores: critique 25/40, audit 14/20, detector 0 findings, finish disposition: fix.

Measured and good: contrast passes everywhere (lowest 4.80:1, struck text in light), layout shift 0 on load, save, expand and reload, JavaScript 42 KB brotli against a 60 KB budget, offline reload in 87 ms, no horizontal overflow at 320 px, reduced motion plays nothing.

## Findings

- F1, P1. "Details and sources" pushes its own result off-screen. The hidden half of "why" appears above the tap point and moves the toggle 156 px, under the fixed nav. `web/src/lib/components/Story.svelte:38`, `web/src/app.css` `.why-rest`. Fix: render the rest of "why" as the first paragraph of the opened body; nothing appears above the toggle.
- F2, P1. Saved keeps only the headline, while the copy promises reading without a connection. `web/src/lib/save/store.ts`, `web/src/routes/saved/+page.svelte`. Fix: store and show the whole story.
- F3, P1. Keyboard focus hides under the fixed bottom nav on 26 of 120 tab stops (WCAG 2.4.11). Fix: `scroll-padding-bottom` for the nav height under 720 px.
- F4, P1. At 200% text, headlines break in the middle of words because the margin column scales with text (`--margin: max(56px, 3.5rem)`). The date runs into the wordmark and the wordmark dots into the letters. Fix: cap the margin, `hyphens: auto` on the delta and why, drop the save control below the headline when the column is narrow, a dot gap that does not scale.
- F5, P2. On first load the opener is drawn by CSS, erased, then drawn by the pencil. Story marks visibly swap from line-through to the drawn stroke. Fix: suppress the opener's CSS marks before first paint when this visit will animate; fade the swap.
- F6, P2. "Read in full" reads as a link. Fix: "Full text read", "Part of the text read", "From the listing only".
- F7, P2. One screen mixes a local date with UTC times.
- F8, P2. Save buttons are named from the hidden headline, not the visible sentence. For added deltas the label "new:" lands inside the sentence.
- F9, P2. A failed save shows nothing on screen.
- F10, P2. On cut items a deletion mark is the save control, with no label.
- F11, P2. Cut titles are links that do not look like links.
- F12, P2. The primary source link is 16 px tall.
- F13, P2. Amendment 1 broken on real data: "Interactions API now supports ..." does not say Gemini.
- F14, P3. Inserted words are both heavier and marked; code inside stays at 400.
- F15, P3. The active-tab bar sits on the nav's top edge and reads as a stray underline on the text above.
- F16, P3. At 1280 the end sign is 20 px off the column centre.
- F17, P3. After an unsave the Saved header count contradicts the list.
- Audit P2. HTML is served uncompressed (94 KB, 21 KB with gzip), 21 KB of it a hydration copy of the edition.
- Audit P2. iOS system text size is ignored; no `-apple-system-body`.
- Audit P3. No skip link. A dead `.topic` rule.
- Ceiling. On the phone the direction is fully reached. At 1280 the page is the phone column with empty sides.
