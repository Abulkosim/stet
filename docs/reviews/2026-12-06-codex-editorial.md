I’d keep **1, 2, 3, 5 and 6**, and reopen **4** against the cut list. Story 5 is the strongest service item. It gives builders a date, an eight-hour token lifetime and a concrete change to authentication code. The edition’s biggest editing failure is in **2, 3 and 4**. In each, a reader who taps for the headline gets a first WHY sentence about a different feature. Four of the six headlines also omit the strike entirely.

## The six slots

**1. Anthropic and OpenAI’s cryptography deadline — Keep.** The date earns the slot, but “system migration” hides what the companies are migrating *to*. Put “post-quantum cryptography” in the headline and strike just the old timing. The first WHY sentence answers whether the new standards share the weakness. It leaves the reader to connect the discoveries to the accelerated schedule. Lead with what the labs found, then distinguish their internal target from the reader’s next step. A builder needs to know which dependencies to inventory. The edition identifies no affected algorithm, so “everyone can address the challenges” promises more guidance than it delivers. Keep “no immediate threat to the public” close to the finding.

**2. Claude Code plugin installation — Keep, but choose the lead.** Installing a plugin from a repository address is worth a short item. The subject and command are clear, but the headline lacks an old state, and “in the terminal” spends words that a concrete `owner/repo` example would earn. The first WHY sentence jumps to an exit-code change and never returns to plugins. For the plugin lead, show what the reader can type and when the plugin becomes usable. The headless behavior is a credible headline in its own right because it can change a script’s control flow. If it stays as a secondary item, keep the condition precise: auto mode *could not check* an action.

**3. Codex Cloud chats — Keep.** Starting and resuming a Cloud chat from the CLI makes a coherent story. Both commands are new in the headline’s account, yet only the start command is marked as an insertion and nothing is struck. The first WHY sentence describes browsing tasks in Agent Command Center. The rest switches to approval policy. Use that space for the detail a reader needs on first use: how to select the Cloud environment and whether they must select it again. Keep the historical claim narrow. The text supports a new `--cloud` flag but gives no account of where users previously had to go.

**4. llama.cpp — Reopen the slot.** The headline offers model support and background shell tasks, with no strike. The first WHY sentence introduces a third story through a long C function name. Each angle serves a different decision: try a model, manage a running command or update a caller. Of the three, background tasks make the most complete item on the supplied evidence. The reader learns where to find a task, inspect its output and stop it. If Qwen support leads instead, keep the reported throughput tied to the named hardware, quantization and comparison model. If the API rename leads, put the old and new names in the edit, where the people who call that function can spot it.

**5. GitHub token expiration — Keep.** This has the edition’s clearest old state: expiration was already the default, and new apps could opt out. The headline repeats “new apps” and leaves the date hanging after the edit. The first WHY sentence is relevant, but it explains the risk of a leaked token before telling the builder what will happen after eight hours. Lead with refresh handling. Name both GitHub Apps and OAuth apps, and keep the newly registered scope visible so owners of existing integrations can decide at a glance whether to act.

**6. Gemini implicit caching — Keep.** The model scope and 12-hour limit earn their words. The missing strike is available in the copy: prefixes were kept in memory. “Increase cache hit rates” answers the right question, but a reader can understand the mechanism just as quickly: a later request can reuse a prefix after it leaves memory. Preserve “up to” and avoid promising a hit or a saving. The second WHY sentence tells a reader with a zero data retention exception to check the docs when the edition already has the answer: approved projects stay memory-only. State the exception once and cut the repeated details.

## The cut list

**GitHub Copilot server-to-server authentication is the first cut I’d bring back to challenge story 4.** General availability names a concrete change for integration builders. Before awarding the slot, I’d want one sentence saying who can now authenticate to what and what that enables. **Vercel CLI OIDC token exchange** gets the next look for the same reason. **StepFun Step 5** is worth reconsidering if the actual price or context limit changes a model-selection decision. Its cut entry names those topics but supplies neither figure. The titles justify a second read, not a definite swap.

“Ranked below the stories kept” gives no reason for the ranking. “Minor update” is scarcely better, particularly for a version-only entry like AI SDK 7.1.1. Give the most consequential change and say why it lost, or group routine releases as the edition already does. For the VS Code Copilot roundup, name the strongest individual update considered. For Ollama, name the kept story and the fact it duplicates. A separate runtime shipping support can matter even when the model also appears in llama.cpp.

“Could not fetch the source” is informative. It records an evidence limit. “Outside the topics” works for the public-servant access announcement, but it is hard to defend for an edge model in a briefing that covers new models. The missing distinction is whether the item gives builders something they can use. “Roundup of older news” is also a defensible cut when the editor has checked that its strongest item already ran.

The tally needs one line of reconciliation. The 19 listed cuts plus 76 routine items equal the reported 95 cuts. If that is the intended accounting, six keeps and 95 cuts explain 101 of 122 items seen, leaving 21 unexplained.

## Rules for the writer

- Make the first WHY answer the change in the headline.
- Name the product and the thing that changed.
- Strike the shortest old state the evidence supports.
- Read the sentence twice, once with each side of the edit.
- Give the affected reader a command, deadline, scope or consequence.
- Put exceptions beside the claim they qualify.
- Cut details that repeat a fact or start a second story.

## Rules for the picking editor

- Choose the six changes most likely to alter a builder’s decision or workflow.
- Make the weakest keep compete with the strongest cut.
- Rank individual changes inside release notes.
- Require a concrete reason for every close cut.
- Name the overlapping fact when calling something a duplicate.
- Reconcile the counts before publishing.

## Six rewritten headlines and first WHY sentences

**1.** Anthropic and OpenAI aim to move their systems to post-quantum cryptography [-several years from now-]{+in the first half of 2027+}.  
**WHY** — The labs accelerated their plans after separately finding weaknesses in existing cryptography, and both plan to move critical systems even sooner.

**2.** Claude Code’s `/plugin install` [-didn’t accept-]{+now accepts+} Git addresses.  
**WHY** — You can type `/plugin install owner/repo` and use the plugin immediately.

**3.** Codex CLI [-lacked-]{+adds+} `--cloud` for starting and resuming Cloud chats.  
**WHY** — Start a chat with `codex --cloud --env <ENV_ID>` and the CLI remembers your environment choice for that project.

**4.** In llama.cpp’s `llama-server`, running shell commands [-stayed in the foreground-]{+can move to the background+}.  
**WHY** — You can read a background command’s output or stop it from the task list beneath the chat form.

**5.** User-token expiration for new GitHub Apps and OAuth apps [-is optional-]{+becomes mandatory on January 5, 2027+}.  
**WHY** — To keep users signed in after an eight-hour access token expires, your app or SDK needs to use the refresh token.

**6.** On Gemini 4, the Gemini API [-kept implicit cache prefixes only in memory-]{+can retain evicted prefixes on encrypted SSD for up to 12 hours+}.  
**WHY** — A later request can reuse a prefix after it leaves memory, with no extra storage fee.