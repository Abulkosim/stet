# Direction: the marked proof

Chosen by the owner on 2026-12-05. The comp that was approved is in `design/directions/marked-proof`. The amendments at the end come from the review of that comp and are binding for the build.

## Thesis

The edition is a proof that an editor has already marked up. A proofreader's marks are the print ancestor of the diff: a strike deletes, a caret inserts, a row of dots under a word means "stet", let it stand. Stet uses that notation for the one thing it exists to say: what changed. It refuses the category default of a card per story with a thumbnail and a tag.

## Own-world

- Ground: proofing-stock white, slightly cool. Not cream.
- Ink: near-black for all type.
- One colour, one meaning: the editor's blue pencil. It draws every mark and nothing else. Choose a blue with real contrast on the white (it must pass 3:1 as a graphic and 4.5:1 where it sets text). No second accent. Topics are words, not colours.
- Marks are drawn SVG paths with a pencil's slight irregularity: the strike with its closing loop, the caret, the stet dots, the margin tick. No handwriting font. No rough.js look, no wobble on straight rules of the layout itself; only the editor's marks are hand-made.
- Type: one reading serif with a sturdy, typeset character for headlines and body (weights 400 to 500), and one plain grotesque for the apparatus (running head, source lines, navigation). Faces should feel like a typesetter's galley, not a magazine.
- Margin: a real margin column on the left or right edge of the phone is the editor's space. Marks and the save control live there. The text column never moves.

## The delta line

Every story's headline is its delta, set as an edited sentence:

- `changed`: the `before` words stay in the sentence, in ink at reduced strength, struck with the blue pencil; the `after` words follow at full strength, marked with a blue caret at the point of insertion.
- `added`: no strike. A caret and the new words.
- `removed`: the strike only.
- `stands`: stet dots under the words that stay.

The sentence must read naturally aloud if you skip the struck words. Screen readers get it through `<del>` and `<ins>` with proper labels.

## Story

The reader opens it in the morning, sees how much was cut to make it, reads six edited sentences, opens the ones that touch their work, and reaches an end.

## First viewport

1. A quiet running head: the wordmark "Stet" with the stet dots under it (the dots are the logo), the date on the right.
2. The opener, large, as the first edit on the page: the tally written as a sentence in which the volume is struck and the signal inserted, built from `edition.counts` (for example the items seen, struck; the stories kept, inserted). This is the thesis: the masthead is itself an edit. It also carries "No. 1".
3. The lead story: topic as a plain word, the delta line large, why it matters, the source line.
4. The top of the second story shows at the fold.
5. Bottom navigation: Today, The rest, Saved. Settings sits in the running head.

## Signature interaction and motion

- Saving is "stet". The save control is a small target in the margin. When a story is saved, a row of blue dots sits under its headline and a small "stet" mark sits in the margin. Show one story in this state.
- What was cut is literally deleted matter: each trim carries the deletion mark in the margin and its reason in a few words. Any trim can be stetted, which saves it.
- The end of the edition is a real end mark from the trade (the journalist's end sign), then one line that says how many items were cut, then the trims.
- One motion moment: on first load the pencil draws the strike and the caret across the opener, about 500ms, ease-out. Default state is already drawn. Nothing else moves.

## Honest risk

It is the literal reading of the name, and proof or newspaper looks are a common default. It stays out of that rut only if it is committed to the notation and stays off cream, red and pastiche.

## Raises from the hands it beat

- From the film cutting bench: everything cut stays reachable below the line, and state is a mark, never a hue.
- From the provenance ribbon: what is known and what is partial are set differently. A story with `evidence: partial` says so in the source line.
- From the zine explainer: one line per story is the line that matters, and it is the delta.

## Amendments after review

1. The delta sentence names its subject first. A reader who sees only that sentence must know which product or organisation changed and what is true now. "Gemini API keeps earlier turns cached when instructions change mid-session", not "Changing instructions or tools mid-session".
2. One gesture per change. The struck phrase gets the strike and its closing loop. The inserted phrase gets one caret at the point of insertion and otherwise reads as clean type. No duplicate signs in the margin.
3. The margin belongs to the reader's mark. Saved state lives in the control: a circled "stet" in the margin beside the headline. No dots under the headline. The dots stay under the wordmark only.
4. The opener stays an edit (the items seen are struck, the stories kept are inserted). It is the only place the marks describe the editing and not the news, and the only authored motion.
5. The end sign and its caption are centred on the screen, not on the text column. The space above the end sign is one deliberate pause, not a gap.
6. In what was cut, the reason is as easy to read as the title.

FORM: grounded candidate 1 of 7 (the owner's pick card). seed:b711ea1fc9d3efa5
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
