# Codex second critique of the new screens from screenshots

Date: 2026-12-06. Twelve screenshots after the move to library controls. Verdict: not yet, all three areas; seven of twelve earlier points fixed.

I don’t have the earlier critique’s exact wording. These are the twelve headline issues I can reconstruct from your change notes and the screenshots, in screen order.

| # | Earlier issue, reconstructed | Verdict |
|---|---|---|
| 1 | On the phone, give the item title the full column and identify its related story. | **Fixed.** Save sits below the title, and the edition link names the story. |
| 2 | Give the desktop list a clear reading hierarchy. | **Partly.** The titles have a readable measure. The section rule, submission form and list still imply different page widths. |
| 3 | Tell readers what changed in a release. | **Partly.** The first three entries do. The Gemini entry goes straight from its title to the edition link. |
| 4 | Quiet the link treatment, including in dark mode. | **Partly.** The title underlines are gone. The repeated, fully underlined edition headlines still compete with them. |
| 5 | Lead Settings sections with their current values. | **Fixed.** Time, zone, story limit and next delivery are visible before the first field. |
| 6 | Show the topic name and its matching words together. | **Fixed.** The relationship is clear within each row. The rows are still expensive to scan. |
| 7 | Surface source exceptions on the phone. | **Fixed.** The five failures are grouped, with a reason and last good read for each. |
| 8 | Make desktop source health scannable. | **Fixed.** Source names and diagnoses have stable columns, and quiet sources have their own heading. |
| 9 | Make sending a link easy to find and understand. | **Partly.** The field comes first. Device setup still takes over most of the screen. |
| 10 | Explain read-only access before showing locked settings. | **Fixed.** The opening sentence explains both what the reader can do and what the key unlocks. |
| 11 | Put the save receipt beside the change and provide Undo. | **Fixed.** The receipt is immediately beneath the time field, with the new value and Undo together. |
| 12 | Make the page being shared the focus of confirmation. | **Partly.** The title gets the right position and scale. Literal HTML makes the most prominent text on the page look broken. |

### The rest

**1. Phone.** The title size is right. At the stated 390px viewport it reads at roughly 16 CSS pixels with 24px leading. I would keep that size. The first item feels oversized because it has four lines of title, two lines of underlined related headline and two lines of attribution. Both headlines tell me the CI run now fails. Use a short relationship label such as “In No. 1” and underline only the linked story name. Give a thread a shorter display title where the source provides a whole post as its title.

The first item starts about **435px down**. A large part of that is avoidable. The introduction spends three lines explaining the ranking, the four section links wrap 3+1, and “Send a link” gets its own row followed by a large gap. Cut the ranking sentence, arrange the index in two aligned pairs per row, and bring the Threads heading closer to the submission disclosure. That buys browsing room before touching the type.

**2. Desktop.** The Threads rule runs all the way under the submission column, while the actual list and its Save actions end roughly 300px earlier. The rule promises a full-width section and then leaves its right side empty. End it at the list edge. The outlined Send form is also the strongest object above the fold, even while its helper tells me this device needs a key. On a device without the key, show a single “Set up link sending” link there. Tighten the gap after each metadata line so the eye can find the next title sooner.

**3. Changelogs, phone.** “Claude Code 2.1.338” followed by the sentence about exit behavior is the clearest item structure in the set. The difficulty comes one line later, when the related story introduces **2.1.337** at nearly equal prominence. Keep the release and its change together, then give the related story a visibly quieter line. Split the source and time from the release range instead of letting a middle dot hang at the end of a wrapped line. For the Gemini row, surface a change description when the data has one. A date and an edition link give little reason to open the changelog.

**4. Dark, phone.** The dark palette holds up. The same hierarchy problem is sharper here because two long pale underlines beneath the first title make a conspicuous band. Shorten the underlined span, keep the metadata legible, and preserve the blue for a reader action such as a saved mark. The dark screen needs the same opening-space reduction as screen 1.

### Settings

**5. Top, phone.** “Jump to” looks like an unanswered form field immediately before the actual form. Give section navigation a text treatment with a chevron. Keep the boxes for editable values. The edition summary repeats 07:00 and gives the zone twice before the reader reaches either control. Lead with the next delivery in one sentence, for example “Next edition Monday 7 December at 07:00 GMT+5, up to 6 stories.” The controls below supply the editable detail. Reduce the empty space between fields.

**6. Topics, phone.** The introduction names all four enabled topics, then the rows name them again. “4 of 5 topics on” is enough before the list. The first row takes about 205px of height, much of it spent on a separate “+ Edit” line. Put Edit at the right of the topic-name row, keep the checkbox and name together, and let the words sit directly beneath. The plus suggests adding a topic. For editing, the word alone is clearer. The blue checkbox tick already expresses the reader’s hand in Stet’s own vocabulary.

**7. Sources, phone.** The failure list is compact enough to keep. The defect is in the information itself. “Replicate blog / nothing new for a week / Last new item 6 December” gives two incompatible accounts on a screen dated 6 December. Even with test data, that makes the health report hard to trust. Reconcile those values. Also join “Health as of the last run, at” to its timestamp more naturally, for example “Last checked 6 December at 03:04 GMT+5.” That removes a line break after “at” and gets the reader to Failing sooner.

**8. Sources, desktop.** The two-column failure list works at this width. The weak point is the transition to “Add a source,” where the 640px-wide address box, a large blank interval before Name, and a 256px-wide kind selector turn the lower half into a generic admin form. Keep the long address field, bring Name closer to its helper text, and give the form heading a clearer break from the health report. In the right-hand index, the current “Sources” entry differs only slightly in weight. Use the same short active underline as the main navigation.

**9. Sending links, phone.** There is about 85px of empty space after Send, followed by five setup steps that occupy most of the remaining viewport. The summary says one link is waiting and one failed. Those are the things I would want to inspect after sending. Put recent submissions and their states directly below the form. Collapse the iPhone/iPad and Android instructions under named disclosures. Keep the address and Copy together inside the relevant instructions.

**10. No owner key, phone.** Keep the opening explanation and key form. Correct the disabled field treatment below them. The locked time field retains a dark outline much like the editable field on screen 5, while the locked zone selector gets a pale border and still shows a chevron. The two controls give different answers about whether I can act. In read-only mode, render the values as labeled text. Keep the key input as the page’s obvious editable field.

**11. After saving, phone.** The receipt is in the right place. “Saved. Undo” would be enough here because 06:30 is visible immediately above it and in the summary. Comparing screens 5 and 11 also reveals the cost of the empty receipt space in the untouched form. Reserve a compact single line beneath the field that needs it. Keep keyboard focus visible, but give the zone selector one distinct focus outline. Its heavy rounded outer ring around a thin square inner border currently looks like two controls nested together.

**Control judgment.** The checkbox looks drawn for Stet. The select, time field and buttons still look like themed kit components. The select has a large empty interior and a standard trailing chevron. The time field’s widely spaced `07 : 00` looks like three pieces inside a box. Tighten the segments so they read as one time. The plain outlined URL and key inputs are appropriate for writing into. Keep their outlines and comfortable touch height. Give adjacent Send and Use this key buttons a consistent action weight, and use lighter text controls for navigation and disclosure. The biggest improvement would come from making a jump link, a value selector and a submit action distinguishable at a glance.

### Share

**12. Confirmation, phone.** The literal `<b>` and `</b>` are the release blocker. They appear in the largest type on the page and determine its line breaks. Extract plain text from the incoming title and render it as text. Use the hostname as a fallback for an empty title. Below it, the standalone hostname and full URL repeat the domain on consecutive lines. Keep the hostname visible and make the full address inspectable. “Send for the next edition” and “Not now” already make the choice clear. The empty space below them is appropriate for a one-decision page.

**The rest — not yet.** The mobile opening consumes half the viewport, and repeated edition headlines still interrupt browsing.  
**Settings — not yet.** Locked controls look actionable, share setup overwhelms submission status, and the source-health dates contradict each other.  
**Share — not yet.** Incoming title markup is visible in the confirmation headline.