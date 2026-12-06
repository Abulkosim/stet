# Direction comps: common brief

Two directions are comped on the same real content so the owner can choose. These are throwaway comps, not the app. Static HTML and CSS, one page each.

## The screen

Today's edition on a phone. Viewport 390 x 844, light scheme. The page scrolls: masthead, six stories, a real end, then what was cut. One scroll position must also show a story in its saved state.

Content: `design/edition/2026-12-05.json`. Use it as is. Every word of story text on the page comes from that file. Do not invent stories, numbers, sources or quotes. Interface labels are yours to write, in plain words.

## Information on the page, in order

1. Masthead: the name Stet, the edition number and date, and the tally from `edition.counts` (sources read, items seen, stories kept). The tally is the product's claim: much was read, little was kept.
2. Stories, ranked. For each: the topic in plain words, the delta (what changed, built from `delta.before`, `delta.after`, `delta.line`), one or two sentences of why it matters, the primary source by name, how many other sources were merged, whether the full text was read (`evidence`), and the save control. The lead story gets the most room. At least one story shows its expanded body (`whatChanged`, `details`, `quote`, the full source list with real links).
3. The end of the edition. A finite edition is the product; make the end felt.
4. What was cut: `trims` with the reason each was cut, and the `noise` counts. Anything here can be saved too.
5. Navigation, standard for a phone: Today, The rest, Saved, and a way to Settings. Labels stay plain; the world may style them but must not rename them into something a reader has to learn.

## Rules for both comps

- Read `.claude/skills/impeccable/reference/craft-floor.md` and `mode-read.md` before writing code, and the unslop skill ([heydamir/unslop](https://github.com/heydamir/unslop), `skills/unslop/SKILL.md`) with its `references/signs.md`. Their bans hold here.
- Owner's standing taste rules: quiet chrome; font weights 400 to 500, 600 rarely; no looping or pulsing motion; no pills or chips for metadata; no coloured stripe down the side of a box; no cards as the page structure; one rich moment per screen, the rest quiet. No kicker label above a heading. No emoji or unicode glyphs as icons; draw SVG.
- Not a feed reader, not a dashboard, not a newspaper pastiche. No cream paper with a red accent, no blackletter masthead, no small tracked monospace labels.
- This is a Read surface. The world owns the frame (masthead, openers, marks, navigation, the end). The reading text stays calm: a real reading face, 16 to 18px body, contrast at least 4.5:1, nothing behind the text.
- Fonts: self-host with `.claude/skills/impeccable/scripts/impeccable font-fetch <Family>`. Do not use Fraunces, Playfair Display, Cormorant, Lora, Crimson, Newsreader, Syne, Space Grotesk, Space Mono, IBM Plex, Inter, DM Sans, DM Serif, Outfit, Plus Jakarta Sans, Instrument Sans or Instrument Serif. Monospace only for code and version numbers.
- No layout shift: set font metrics and sizes so nothing jumps when fonts load. Theme the browser surfaces too: selection, focus rings, underline offset, tabular numerals.
- Motion: at most one authored moment, on load, with the final state as the default and `prefers-reduced-motion` respected. Screenshots are taken with motion settled.
- Real links: every source name links to its real URL from the JSON.
- Writing: plain, short, concrete. No marketing words.

## Deliverables, in your own folder only

- `index.html`, `style.css`, `fonts/`, any inline SVG. No build step, no framework, no CDN.
- Screenshots in `shots/`, taken with `.claude/skills/impeccable/scripts/impeccable shot` (or Playwright's bundled chromium headless shell if that fails; never download a browser): `phone-first.png` (the first viewport, 390 x 844 at 2x), `phone-full.png` (the full page), `phone-saved.png` (a viewport showing a saved story), `phone-end.png` (the end of the edition and the start of what was cut).
- Look at your own screenshots before you finish. Open each file and check it shows what its name says. Fix what you see: overflow, widows, cramped spacing, text touching edges, marks misaligned with the words they point at. Then run `.claude/skills/impeccable/scripts/impeccable detect --json <your folder>` and fix the mechanical findings.
- `NOTES.md` is blocked for subagents; put your notes in your final message instead: faces chosen and why, palette values, what you would change with more time, and any detector findings you left.

Machine limits: 2 cores, 3 GB RAM. One browser at a time, closed as soon as the shot is taken. No git commands that change state. Write only inside your own direction folder.
