# Codex fourth critique of the new screens from screenshots (commit e83d259)

Date: 2026-12-06. Twelve screenshots. Verdict: The rest, Settings and Share each clean enough for a first release. The remaining notes are carried in docs/known-issues.md.

### Status of the previous blockers

| Blocker | Verdict | What the screenshots show |
|---|---|---|
| The rest opens too slowly on mobile | **Fixed** | The first headline starts about 300 px down, with 788 px available above the bottom bar. Three complete entries, including their source and Save link, fit in the opening view. |
| Repeated edition headlines interrupt the list | **Fixed** | The visible entries run continuously. “In No. 1” sits with the source and time, where it takes up little space. |
| Same-day source health is ambiguous | **Fixed** | “Last checked 6 December at 03:04 GMT+5” and “Last good read 6 December at 03:03” put the two events in a clear order. |
| Long raw URLs bury submission outcomes | **Fixed** | Even the long `example-blog.dev` address occupies one line. The refusal and its 403 code are readable immediately underneath. |

### Status of the other requests

| Request | Verdict | What the screenshots show |
|---|---|---|
| Stop the time field’s colon floating | **Fixed** | Both `07:00` and `06:30` read as a single time. |
| Close the gap after “Jump to” | **Fixed** | “The edition” follows the jump control closely enough to read as the start of the settings. |
| Keep topic keywords to one line | **Fixed** | All five previews stay on one line. The remaining issue is where the text cuts off. |
| Set the release range as continuous text | **Fixed** | “3 releases, 2.1.336–2.1.338” reads straight through. |
| Improve the add-source form’s rhythm | **Partly** | Kind and Address follow each other closely. The larger gap between the address hint and Name still makes Name look like the start of another group. |
| Move key help nearer its field | **Fixed** | “Where to find the key” sits directly below the key input and button. |
| Use “Full address” | **Fixed** | The share confirmation uses that wording beside the domain. |

### Visible issues by screen

| Screen | What a reader would notice and what to change |
|---|---|
| **1 · The rest, phone** | “Threads 86” looks like a plain label and then appears again as a heading just below. Give the four jump links the same quiet underline used for “In No. 1”. Leave the counts plain. |
| **2 · The rest, desktop** | The same links are easier to mistake for a line of publication statistics when all four sit on one line. The same underline addresses it. |
| **3 · Changelogs, phone** | The title and summary are nearly the same size and typeface. In the first entry, the three-line summary carries more visual weight than the release name. Reduce the summary by one type step and keep the release range as it is. |
| **4 · The rest, dark** | The section links have the same affordance issue as in light mode. No additional dark-mode defect is visible. |
| **5 · Settings top** | The empty space below Ready by and Time zone looks like a blank line after each field. Screen 11 shows what that space is for. Reduce the reserved feedback space enough to bring the fields closer while keeping the layout steady when “Saved. Undo” appears. |
| **6 · Topics** | Keyword previews end in fragments such as “cod…” and “post-qua…”. End at the last whole keyword that fits, then add the ellipsis. That preserves the one-line scan and gives every visible word meaning. |
| **7 · Sources, phone** | No additional visible defect. The source name, problem and last good read stay together in each row. |
| **8 · Sources, desktop** | Tighten the gap above “Name (optional)”. Keep the address hint close to Address and use a consistent gap between successive field groups. |
| **9 · Sending links** | The one-line limit also cuts off descriptive titles, including “New GitHub Apps and OAuth apps require expir…”. Allow a real title up to two lines while keeping raw addresses to one. Preserve the outcome directly beneath each. |
| **10 · Settings, no key** | The conspicuous gap is now *below* “Where to find the key”, before “Jump to”. Trim that gap while keeping the help fold beside its field. |
| **11 · Settings, saved** | No additional visible defect. “Saved. Undo” is attached to the changed time, and the next-edition sentence already shows 06:30. |
| **12 · Share confirmation** | No visible defect. The title, domain, “Full address” fold and two choices are all identifiable in the opening view. |

### Controls

| Control | Judgment |
|---|---|
| **Time field** | The compact width suits the value. Keep the current digit and colon spacing. |
| **Selects** | Time zone has room for a place and offset. The story count stays compact. Both chevrons are clear, and the focused Time zone field has a distinct outline. |
| **Checkbox** | The blue check reads as the reader’s mark. The empty Research box is distinguishable by shape alone. |
| **Text inputs** | The owner-key, link and source-address inputs have visible labels and boundaries. The spacing issue belongs to the add-source field group. |
| **Buttons** | “Use this key”, “Send” and “Send for the next edition” each sit beside the value or decision they act on. The outlined share action is readily distinguishable from “Not now”. |
| **Text links** | Save, Edit, Undo and the edition references have a consistent underline. Apply it to the category names on The rest as well. |
| **Folds** | The plus and wording make “Where to find the key” and “Full address” recognizable as disclosures. “Jump to” reads as a section chooser with its down chevron. |

**The rest** — clean enough for a first release  
**Settings** — clean enough for a first release  
**Share** — clean enough for a first release