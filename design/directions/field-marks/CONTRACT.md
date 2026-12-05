# Direction: field marks

## Thesis

The edition is a pocket field guide to what changed today. A field guide exists so you can identify a thing fast and tell it from its look-alikes. Roger Tory Peterson's system did that with small arrows that point at the field marks, the few features that distinguish one species from the next. Stet points at the few words that distinguish today from yesterday. It refuses the category default of a card per story with a thumbnail and a tag.

## Own-world

- The frame takes the guide's cover: one saturated cover colour from real pocket guides (the golden yellow of the Golden Guides, or a deep cloth green or blue; choose one and commit) owning the masthead as a full field with dark type. The pages are plate white. Not cream.
- Colour does jobs the way a guide's does. The thumb index: a guide marks its families with coloured tabs on the page edge. Here each topic has a tab colour, shown as small tabs on the right screen edge that work as a section index (like a contacts index scrubber), and nowhere else. Four or five colours at most, taken from range-map and plate inks. No coloured stripes down the side of boxes.
- The pointer: a thin ruled line with a small arrowhead from a margin label to the exact words it marks, drawn in SVG and aligned to the real text. This is the signature. One system, used on the delta only.
- Type: guides pair a compact humanist sans for names with an old-style serif for the accounts, with real small caps for run-in heads. Choose faces with that naturalist's-handbook character. Weights 400 to 500.
- Entry anatomy is fixed, as in a species account, with run-in heads set in small caps inside the paragraph: what changed, why it matters, similar (related stories, when the data has them), seen at (sources, primary first).
- Saved is the life list. The save control is a small ruled tick box beside the name, as in a guide's checklist. Saved means ticked.

## The delta

Every story's headline is its name in plain words. Under it sits the specimen: the delta sentence set large, with pointers from the margin to the exact words. For `changed`, one pointer labelled "was" to the `before` words and one labelled "now" to the `after` words. For `added`, one pointer labelled "new". For `removed`, "gone". For `stands`, "holds".

## Story

The reader opens it in the morning, sees the day's sightings, reads what marks each one out, opens the ones that touch their work, and reaches an end.

## First viewport

1. The cover field: the name Stet, "a field guide to what changed", the date and edition number, and the tally from `edition.counts` in one plain line.
2. The lead entry: its topic tab colour at the edge, the name, the specimen sentence with its pointers, why it matters, seen at.
3. The top of the second entry shows at the fold.
4. The thumb index on the right edge. Bottom navigation: Today, The rest, Saved. Settings sits in the cover field.

## Signature interaction and motion

- The pointers are the signature. They must land on the right words at every width.
- The end of the edition is a real close, then "Also seen": the trims as a guide's checklist, each with a tick box and the reason it was left out, and the noise counts as "common, not listed".
- One motion moment: on first load the pointers of the lead entry draw from label to word, about 500ms, ease-out. Default state is already drawn. Nothing else moves.

## Honest risk

A field guide lives on its illustrated plates and this content has no pictures. Without them the guide may read as a plain structured list. The pointers and the thumb index have to carry the world alone.

## Raises from the hands it beat

- From the film cutting bench: everything cut stays reachable below the line, and state is a mark (the tick), never a hue.
- From the provenance ribbon: what is known and what is partial are set differently. A story with `evidence: partial` says so in "seen at".
- From the literary quarterly: few colours, each with a fixed job, and nothing decorative in the reading text.

FORM: grounded candidate 6 of 7 (the assigned direction). seed:b711ea1fc9d3efa5
