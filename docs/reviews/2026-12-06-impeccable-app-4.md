# Impeccable review 4: The rest, Settings, Share (feat/widen)

Independent reviewer, 2026-12-06. Tested the build in web/build dated 05:50 (commit 0103da9 working tree) with Playwright and chromium_headless_shell-1255, my own scripts, the real data copied to scratch, and hostile data folders (d2: 60-character unbroken source name, Japanese, Arabic and Cyrillic text, an HTML title, a URL-only title, threads 40 plus 25 more, videos 0, repos 0 listed with 7 more, 200 sources, no status.json, 30 sent links in every state plus two bad lines; d3: damaged catalog, status, settings and inbox state; d4: an edition without `rest` and no catalog; d5: 40 added sources).

Caveat: web/src changed while I tested (35 files modified after 06:10, including the origin check and /share). Findings are against the 05:50 build. F1 and F2 look like they are already being changed; re-test them on the next build.

## Scores

Critique: 26/40. 1 Visibility of status 2. 2 Match with the real world 3. 3 User control 2. 4 Consistency 3. 5 Error prevention 2. 6 Recognition 3. 7 Flexibility 3. 8 Aesthetic and minimalist 3. 9 Error recovery 2. 10 Help 3.

Audit: 14/20. Accessibility 2 (status bar hides focus, errors not announced, focus lost). Performance 3 (Today about 55 KB of compressed JS with inline code, under 60; Settings with 200 sources has 55 to 82 ms load tasks). Theming 4 (tokens hold in light and dark; blue only on marks, wordmark dots and the caret). Responsive 3 (/share scrolls sideways on a long host; CJK and URL titles are clipped). Implementation integrity 2 (writes fail without ORIGIN; the source list does not follow changes; one error key is never shown).

Detector: 0 findings on web/src. 0 findings on /rest, /settings and /share at 390x844 and 1280x800.

Measured: contrast light 16.41 / 9.34 / 6.31, dark 14.49 / 10.35 / 7.67 on every new text role; input borders 6.31 light and 7.67 dark. Today: 51.2 KB brotli of external JS (15 files), plus the 3.5 KB marks script and 0.5 KB head script, plus 11.7 KB of SvelteKit page data. No SendLink, OwnerKey or Settings code loads on Today. No sideways scroll on /rest or /settings from 320 to 1600, or at 200% text at 320 and 390. CLS without input is 0. Reduced motion stops every animation. Keyboard: every control can be reached and has a 2px ink ring. Every target is at least 44 px. No XSS: titles, notes, names and share parameters are set as text. The key is not in page data, __data.json, the service worker caches, storage or any URL. document.cookie shows only `stet_keyed=1`. Writes from another origin are refused: a no-cors POST, a CORS POST, a text/plain form post and GETs (405); nothing was appended. Saved sync works between two contexts, both saving and removing. Offline, in-app navigation between Today, The rest, Saved and Settings works from the kept copies with the notice, and writes say they need a connection.

## Findings (defects, most serious first)

F1. P1. All write screens, all widths. I ran the server with the brief's command, which is also the deploy unit's environment (no ORIGIN), opened http://127.0.0.1:5317/settings and entered the right key. It returned 403 "Changes are taken only from Stet's own pages." No write works from the browser: key, settings, links or sync. The paste box says "Not sent: Stet could not be reached." The bookmarklet and the Shortcut recipe in Settings point to https://127.0.0.1:5317/share, which does not exist on an http server. Expected: writes work when the app is run as documented, or the docs and the unit set the origin, and Settings says when the origin is wrong. Cause: adapter-node assumes https when ORIGIN and PROTOCOL_HEADER are unset (build/server/chunks/handler-JshKPYZE.js:1749), and guard.ts:33 and api/owner/+server.ts:10 compare against that guess. deploy/stet-web.service and deploy/README.md (web.env) do not set ORIGIN. The paste box maps the 403 to "could not be reached" (SendLink.svelte, the `res.status` line). Screenshot: shots/origin-refused-390.png. I set ORIGIN for every later test.

F2. P1, security. /share, any width. With the key cookie, opening /share?url=X with Sec-Fetch-Site "none" appends X to the inbox with no tap. Links tapped in other apps (mail, chat) open the browser with Sec-Fetch-Site "none" and the SameSite=Strict cookie. So anyone who gets the owner to tap a link can put any public URL into the next edition as "sent by you", with its rank boost. The parameter is also searched for a URL: url=`javascript:...//https://a.org` sent https://a.org without asking. Expected: /share never writes on GET; one tap on Send. File: routes/share/+page.server.ts:15-23 at HEAD (being rewritten now). Screenshot: shots/s-share-key-own.png. Emulated with page.goto. A real cross-app open was not tested.

F3. P1. Settings, 390 and 1280. I added https://jvns.ca/atom.xml. The status said "Added jvns.ca." but no row appeared in the source list until I reloaded. I clicked Remove on an added source. The status said "Removed …" but the row stayed, its Remove button vanished, and focus fell to the body. Expected: the list follows the change at once, and focus moves to a sensible place. Cause: rows come from the server's `view.groups` (settings/+page.svelte:348), not from `current`. The Remove button is shown from `current` (line 360). Screenshot: shots/w-settings-1280-mid.png (after reload).

F4. P1, WCAG 2.2 AA 2.4.11. Settings, 390. After any change, the fixed "Saved … Undo" line sits over the tab bar. Tabbing forward, 13 of 70 focused fields were fully hidden behind it (for example topic-1, words-4, add-name). Expected: scroll padding includes the status line, or the status line does not cover content. Files: app.css:149 (scroll-padding-bottom counts only the nav), settings.css:103. Screenshot: shots/obscured-390.png. 1280 is fine.

F5. P1, WCAG 4.1.3. Settings, all widths. A field error is not announced. The `.field-said` paragraphs are not live, and focus stays on the Add button. Meanwhile the role=status line keeps the previous success with its Undo. After 192.168.1.1, credentials, javascript: and gitlab.com were refused, it still read "Added @AnthropicAI. The next run reads it. Undo", and that Undo would remove a source the reader did not touch. Turning off the last topic puts the error under the topic's Name field and sets aria-invalid on the name input, not on the checkbox. Expected: the error is announced or focused, the status line clears or says "Not saved", and the invalid mark goes on the control that was changed. File: settings/+page.svelte:96-117 (`change`), 270-283. Screenshot: shots/f-lasttopic-390.png.

F6. P2. Settings, Ready by. I typed 0930 into the time field and it saved three times: 21:00, 21:03, 21:30. Each save is its own Undo step, and settings.json briefly held times nobody chose; a tick in between would read one. Expected: save once, when the field is complete and left (blur), and keep one Undo step. File: settings/+page.svelte:248.

F7. P2. Settings, add a source. With 40 added sources, adding a 41st does nothing: no error, no status, and the address stays. Cause: addSource returns field 'add-url' (model.ts:122), but the page shows only errors.url and errors.name (settings/+page.svelte:335). Screenshot: shots/k-41st.png.

F8. P2. /share, 320 and 390. A link whose host is 60 characters long scrolls the page 78 px sideways (scrollWidth 468). Cause: `.share-host` has no overflow-wrap (share/+page.svelte:100). Screenshot: shots/s-share-long.png.

F9. P2. /share, no key on the device. After Send, the owner key form is unstyled: label, help and message all set in the body serif with no spacing. `.field-label` and `.field-help` live in settings.css, which /share does not import. Screenshot: shots/s-share-nokey-after.png.

F10. P2. The rest, 320 to 1280. A Japanese title shows about 14 characters at 390 and is clipped at the column edge at 1280, with no ellipsis and no outbound mark. A URL-only title is cut the same way. Cause: `.tail { white-space: nowrap }` (app.css:594). A CJK title is one "word", so the whole title becomes the tail. Screenshots: shots/h-rest-320-threads.png, shots/h-rest-1280-threads.png.

F11. P2. /share offline. Sharing a link with no connection shows the generic "This page is not available offline". The link is not shown or kept, so it is lost. Expected: show the link and say sending needs a connection, or keep it. File: service-worker.ts:217 (/share is not handled). Screenshot: shots/o-load-share.png.

F12. P2. Settings, after "Use this key" and after Remove. Focus drops to the body. With the key, the key section disappears and nothing says the key was taken. Expected: focus moves to the next section or to a status that says "This device has the key". Files: settings/+page.svelte:240 (keyed), 361.

F13. P2, content (pipeline owns it). The rest, every width. Post titles are cut mid-sentence with no ellipsis: "uses Gated", "the one offered by", "P-256 will now be", "Anthropic's". As link headlines they read as broken. Expected: an ellipsis, or a flag the row can show. Screenshot: shots/w-rest-1600-mid.png.

F14. P3. Layout shifts on input (CLS stays 0, but the bar says no shift): the paste box message grows from one line to two (0.0117 at 390), and an add-source error pushes the list (0.0144). Measured with real keystrokes.

F15. P3. Wrong reasons in messages. On a server with no data folder, /share says "this server has no owner key set". A link over 2000 characters gets "not a public web address". Credentials and javascript: get "Addresses on a private network are not read". A 500 on the rest's data says "Stet could not be reached".

F16. P3. "Nothing has been changed yet: these are the defaults." stays after the first saved change, until reload. Screenshot: shots/f-status-390.png.

F17. P3. Every topic name field has the accessible name "Name", five times over. The Words fields carry the topic's name; the Name fields should too.

F18. P3. Copy. "Added by you. Added. The next run reads it." In sent links, the note follows the date as a bare fragment: "Sent 5 December. a note". A removal made on another device shows as "1 just removed, still listed until you leave this page".

F19. P3. The offline "not available" page offers Today and Saved but not The rest, which is kept.

F20. P3. Settings, 1280 and 768. The Remove button starts at the checkbox edge (183 px), not under the source name (210 px).

F21. P3, could not verify. The wrong-key limiter is keyed by client address. Behind a reverse proxy everyone shares one address, so a stranger's five wrong guesses lock the owner out, for up to an hour. The app also accepts http://169.254.169.254.nip.io as a feed; only the pipeline's DNS check can stop it.

## Taste notes (not defects)

- The rest reads close to a feed reader at 1280 and up: identical underlined title rows, and a notes column that holds only "Save". It works as browsing, but the world reaches it only through type. Titles underlined at rest across 80 rows make a heavy grey grid.
- Settings is clean, standard and operable, which mode-operate wants, but it is generic. 67 rows repeat "Read at 06:45, 0 items in the window." Showing health only for the exceptions would quieten it. "Needs a look" is the right idea.
- A topic reads as "On" first and then "Name". A checkbox labelled with the topic's name would read better. The Words box shows two lines of a list of 15 to 40 words.
- The time control shows "09:30 PM" (the browser's locale) in a product that writes 24-hour times everywhere else.
- At 200% text the Settings title is the same size as its subtitle (Title role min(2rem, 9.5vw)), and the 52 px margin is not given back.
- On /share, about 64 px of empty space sits between the link and Send in the confirm state.
- "25 more were seen and are not listed." is a dead end; say why, or where they went.
- Data seen in the real folder (pipeline): catalog.generatedAt is 7 December while the last run is 6 December, and a post by @AnthropicAI is titled "OpenAI's @merettm…".

## Not tested

Real iOS Safari, Android, the share target, the Apple Shortcut and the bookmarklet on a real browser. A real cross-app Sec-Fetch-Site (emulated with goto). A screen reader. Real forced-colours rendering (headless shell only emulates the media query). Touch. A reverse proxy and https. The pipeline reading what the app wrote. Storage eviction. WebKit.

## Disposition

Fix. Five P1s (F1 to F5) and eight P2s (F6 to F13). Not a pass.

Scripts and screenshots are in /tmp/claude-1000/s/902498789807/scratchpad/review4/ (shots/ holds 152 images). Every server I started on 5317 to 5319 is stopped.
