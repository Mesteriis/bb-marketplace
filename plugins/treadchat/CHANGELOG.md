# Changelog

What changed in each version of the Generative UI plugin for BB. Update an install with `bb plugin update genui`; agent sessions started after the update get new components and instructions.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.6.5] - 2026-12-08

### Changed
- **A blocking question is answered in one place.** While an `ask_owner` call with `wait: true` is waiting, the question shows only in BB's card in the chat: the zone above the composer draws no row for it and leaves it out of its count and of the button's badge. When the wait ends with the question still open (timeout, server restart, thread stopped), it comes back to the zone as an ordinary question. The server marks the item `waiting` in the views it sends and announces the change at both ends of the wait.
- **The side panel is a feed of what is unanswered**: titles with the view and the time, no answer forms, nothing answered. A click on a question the zone answers in place opens and selects it in the zone above the composer; a blocking one is only labelled "ответ в карточке в чате". Items the chat cannot answer (design picks, drafts, task lists, evidence, long questions) open their full view in the panel, with "← К ленте" to go back; the zone's "Открыть в правой панели" stays for them and is gone for questions it answers itself.

## [0.6.4] - 2026-12-08

### Changed
- **Every question goes through `ask_owner`, even a yes/no.** Push, install, "continue?" and a pick from options included. A reply never ends on a question in text; it says the question waits above the input. A provider's own question dialog stays off. `wait: true` only when the agent cannot go on without the answer. The rule is in the inline-UI instructions and the tool description.
- **Subthreads get the zone's rules and tools too.** Threads another agent started (they have a parent) now receive the instructions, `check_ui`, `ui_examples`, `ask_owner` and the code-work section, since the owner reads them. Threads a plugin runs by itself (workflows, automations) still get nothing; side chats still do.

### Fixed
- **The count badge of the zone's button is no longer cut off.** BB's action row clips what leaves the button; the badge now sits inside the button's box (top-right corner, 14 px, 10 px digits) and the icon is nudged so the digit covers at most a quarter of it. The browser check (`scripts/zone-shot.mjs`) clips the row like BB does and fails if the badge leaves the button.

## [0.6.3] - 2026-12-08

### Changed
- Folded by the owner, the zone draws nothing at all: a note that the agent changed or withdrew a question waits until the zone opens. When the agent withdrew everything, so nothing is left to open, the note still shows, since the answer it took out of the draft would otherwise vanish unexplained.
- **Folded, the zone draws nothing above the composer.** The header row of 0.6.2, whose frame lacked its bottom edge and tore away from BB's own composer, is gone: folded (by "Сообщение", Esc, or the button) or with nothing waiting, nothing is rendered above the field, with no frame and no gap, including when something was only answered in the last day.
- **The button in the composer's action row is an icon with a count**, no words: a compact 28 px icon button like BB's own, with a badge of the open items (`tabular-nums`, "9+" above nine), `aria-label` and tooltip "Ждут ответа: N", `aria-expanded`. It opens and folds the zone; with no open item there is no button.
- **The open zone is a finished card**: a full frame and rounded corners on all four sides. Its contents are unchanged ("Сообщение" in the header still folds it).

## [0.6.2] - 2026-12-08

### Changed
- **The zone above the composer is a tab beside the message.** "Сообщение | Ждут ответа N" is one header row; "Сообщение" folds the zone to it, "Ждут ответа" opens it. Open, the list at the left is grouped (Вопросы, Задачи, Дизайн, Отвечено) and the selected item with its fields is at the right; a line under both says how many answers go with the message (answers are still staged into the draft and sent with BB's own button), next to "Убрать вопрос". With nothing waiting the zone is the header row alone when something was answered in the last day, else it takes no room. A button "Ждут ответа · N" in the composer's action row opens and folds it too.
- The fields are no longer run together: a label above each, 6 px between the options, 18 px between the fields, rows of 7×10 px with a hover, one choice as boxed segments, several as checkboxes in a column. The side panel and the blocking form share them.
- Keyboard: Tab through the list and the fields, arrow keys up and down the list, Delete or Backspace on a row removes it, Esc folds the zone to "Сообщение".

### Added
- **Remove for good.** "Убрать" (the cross on a row, "Убрать вопрос", Delete) takes an item out of the zone for good, whatever its state, with no "Restore": a toast "Убрано · Вернуть" keeps the way back for 5 seconds. A staged answer leaves the draft, a blocking question frees the agent with the reason `dismissed` (cancelling the blocking form removes the item too; taking the removal back leaves an ordinary question, the wait stays over), and `ask_owner` `state` reads the item as `removed` (CLI: `[removed]`). Publishing the same question again leaves it removed; a changed one opens again. New RPCs `zone_remove` and `zone_restore`; the old `dismissed` state of existing records still reads, and a dismissed row is among the answered ones and can be removed.
- The side panel's Dismiss and Restore are gone too: one action, "Убрать".

### Fixed
- **An answer is marked sent only if its lines went out in the message.** Sending used to mark every staged answer as answered, so an owner who rewrote the draft (the answers block erased, or edited and then replaced by their own text) sent only their own words, the agent got no answer, and the zone showed the item `done`. Now the sheet remembers the last draft it saw before the send; the answers whose lines are not in it are erased like any removed block (the item is open again, its ticks stay) and are not recorded as sent. Replies' older `ui` blocks follow the same rule.
- A staged answer that is not in the draft (its block could not be written) shows "Ответ не попал в сообщение — выбрать снова" in its row instead of the hidden "answer in the message".
- **An answer reads in the draft only by its whole block.** One shared line (a title two items have in common, or a line the owner typed) used to keep an erased answer alive and mark it sent. Now the draft must hold the answer's title and then its `- label:` lines in order (values may be edited, blank lines allowed), and each stretch of the draft counts for one answer only, matched in reply order; this decides sent or erased, the "Ответ не попал в сообщение" row and the removal of an erased block.

### Removed
- The "N more below" cue and its per-frame measurement: the list scrolls by itself.

## [0.6.1] - 2026-12-08

### Performance
- Zone storage: the threads a view's items show in are kept in an indexed table (`view_threads`), so listing a thread's linked views no longer scans every stored view; links of existing views are carried over by the migration.
- Zone retention: the views, item states and images of deleted threads are removed (an archived thread keeps them, so its questions come back with it) (at start, then at most hourly after a publish), and the images of visual reviews are capped at 200 MB in total, oldest views first.
- Web lookup cache: statements are prepared once per database handle, and the cache keeps its byte total in memory instead of summing the whole table on every write.
- A keystroke in the composer no longer re-renders the Waiting for you banner and its rows, the side panel, the Review card or the blocks in replies: the composers reach the answer sheet through one component that draws nothing. Rows, the Review card's file blocks and the banner body are memoized, the banner's row list is computed only when the views change, and a Review picture's data URL is checked once when the review arrives.
- The banner and the side panel share one copy of a thread's views, read once. The server's events now carry the view they announce (as that thread lists it, or `null` when it is gone), so the zone no longer lists the views again after its own change; typing in a question's field no longer causes any `zone_list` call. `zone_list` leaves out views the agent hid, unless an answer for one sits in the draft.
- Review card: a turn's events are found by the turn's start and read forward from there, instead of paging back from the newest event; a turn older than about 600 events shows its files rather than "Nothing changed in this turn".
- Replies answered or not: a thread's conversation outline is tabulated once per change, so each block's check is a lookup instead of a walk of the whole outline.
- Browser storage and memory stay bounded: the answer sheet is written to localStorage at most once per 300 ms while you type (and at once when the page is hidden); the keys of the last 200 threads' sheets, 2000 blocks' sent answers and 200 threads' auto-open marks are kept, the least recently used are removed; the sheets and panel focus held in memory, and the page's search, photo, wiki and place caches, are capped.
- The banner's "N more below" cue measures layout at most once per frame while the list scrolls or resizes, instead of on every scroll event.
- Client size: three.js and the 3D scene renderer are no longer in the app bundle. They are one separate module, served at `/scene3d.js` (built by `npm run vendor:scene3d`, like the video player) and loaded when a Scene first shows. `app.js` goes from 2,024,744 to 1,329,367 bytes (gzip 585,942 to 407,225); the server bundle grows by the module (`server.js` 1,445,826 to 2,137,432 bytes; read once by the server process, not sent per thread). If the module cannot be fetched, the Scene says so and tries again a few times.

## [0.6.0] - 2026-12-07

### Fixed
- Republishing a zone view under the same key keeps an item's state only while its title, question and buttons are unchanged; a changed item opens again and an answer staged for the old one leaves the draft ("The agent changed this question"). A blocking question can no longer be lost to an old answered item with the same id.
- Dismissing a blocking question in the zone tells the agent `dismissed`, not `answered-in-zone`; a call the agent aborts no longer withdraws a view a newer publish stored.
- `ui_examples` no longer returns examples for components hidden from agents, and its examples use none of them.

### Added
- **Waiting for you.** A zone above the composer, and a tab in the thread's side panel, holds everything that waits for your answer: questions, plan approvals, rows with buttons and design picks. Items stay until you answer or dismiss them. Answers to questions are staged into the composer draft and sent with your message; a row's action button sends at once.
- **`ask_owner` tool** for agents: `publish`, `withdraw` and `state`. `wait: true` on a single question blocks the agent on it: the question takes the place of the composer, BB shows the thread as waiting for you, and the answer arrives as a later message (`{ answered, values }` or `{ answered: false, reason }`); it times out after 7 days and then stays in the zone as an ordinary question.
- CLI `bb treadchat publish`, `state`, `hide` and `list`, and the skills `treadchat-zone` and `refine-treadchat-zone`.
- Setting `zoneProviderId`: the provider a zone row's `thread` button starts its new thread with.
- **Review button** under every agent reply: a card in the side panel with the reply's last question or summary, the files the turn changed (previews, at most 3 files per card) and Approve, Request changes and an answer field.

### Changed
- Impromptu UI (upstream `danielbachhuber/bb-plugins`, directory `bb-plugin-impromptu-ui`) is absorbed into this plugin; its `command` action and change card are left out. See `LOCAL_FORK.md` and `THIRD_PARTY_NOTICES.md`.
- The agent instructions name one component for each job. Choice, Radio, Select, Checklist, OptionCards, Swatches, Rating, Form, FollowUps, Decision, Steps, Calendar, Gauge, Status, List and Carousel are no longer offered to agents, and Button is for actions, not answers; they keep rendering in replies already written. Agents are told to ask through `ask_owner`, not through forms or buttons in a reply or a provider's own question dialog.
- Plan takes a status for each step (in place of Steps).

### Not verified
- The zone, the blocking question and the Review button are not yet checked in a running BB.

### For the maintainer
- Impromptu UI is still in this marketplace (`plugins/impromptu-ui`); removing it from the marketplace and from BB is a separate step.

## [0.5.0] - 2026-12-07

### Changed
- Renamed to **Makosh TreadChat** in the Mesteriis marketplace: plugin id `makosh-treadchat`, CLI `bb treadchat` (was `bb genui`), sidebar page *TreadChat Gallery*. Settings do not carry over from the `genui` install. Apps keep the `genui.*` API.

### Fixed
- The gallery's log fixtures are in git, so the Logs examples load in an install from the marketplace.

## [0.3.1] - 2026-10-22

### Fixed
- Code and Snippet stay drawn after their tab or Details is hidden and shown again. BB's code viewer left a blank box in their place when it came back (BB 0.46 ships @pierre/diffs 1.2.9, fixed upstream in 1.3.0); the plugin now makes a new viewer while it is hidden. Diff was not affected ([#12](https://github.com/ComicBit/bb-plugin-genui/pull/12)).

## [0.3.0] - 2026-10-22

### Added
- **Apps keep their state.** In a ```` ```app ```` block, `localStorage` works and is saved with the reply, so a game's best score or a tool's settings survive scrolling away and reloading the page (256 KB per app, 1 MB for all apps together, the oldest dropped first); `sessionStorage` works while the app is on screen. Before, both threw an error on first use in BB's sandbox.
- Apps no longer fail silently where the sandbox says no: `alert`, `confirm`, `prompt` and `window.open` show a short note under the app; forms run their submit handlers without reloading the app; an https link opens in BB, a `#part` link moves within the app, and other links say why they go nowhere.
- **Apps can answer.** `genui.answer(text)`, called from a click or key press, puts the app's answer in your message like any other pick; nothing is sent until you send. `genui.openLink(url)` opens an https page in BB.
- Apps follow the *Animations* setting (CSS motion stops, `prefers-reduced-motion` matches, `genui.reducedMotion` is true), open at the height they last had after a page reload, and draw their layout as it streams in instead of only "Building app…"; none of an app's scripts run until it is complete.
- Apps have *Full screen* and *Download as HTML* buttons at their top right.
- An SVG kit for diagrams drawn in apps: text, box and connector classes, `tone-good`, `tone-warn`, `tone-bad`, `tone-info` and `tone-accent` tints from BB's theme, and an arrowhead (`marker-end="url(#genui-arrow)"`).
- `ui_examples(["app"])` gives agents the app contract and two complete example apps. `check_ui` checks app pages (`language: "app"`, or by itself when the text starts with `<`): script syntax errors, top-level `await` included, at the app's own lines; anything that needs the network as errors; dialogs, links that can't open, indexedDB, `genui` calls outside a handler and `100vh` heights as warnings with the fix.
- **Copy as markdown** beside a reply's *Source* toggle, and *Markdown* in the gallery footer: the block as plain markdown with the values you changed and the photos already found.
- `Chart` types **histogram** and **box** for raw observations such as latencies or benchmark runs. A histogram's `labels` are its bin edges, or `[]` for automatic bins; groups stand side by side. A box plot draws one horizontal box per group with the median, whiskers at 1.5 IQR, outliers and n. Empty or non-numeric values are left out with a note.
- **Map trips.** A place can name a Wikipedia article (`wiki: "Belém Tower"`): its card shows the article's lead photo with author and licence, only when that Commons file has a named author and a Creative Commons or public-domain licence (looked up on en.wikipedia.org and Commons, behind *Web lookups*). Places can carry `day`: pins and cards get a colour per day, a legend and day headings, and a route joins each day's stops. `tour: true` drops the pins in order over about six seconds once the map is on screen, with Pause/Resume and Replay; it never scrolls the page or moves the map, and shows everything at once with reduced motion or *Animations* off. With a route, a caption says the line is not directions.
- **Where the numbers come from.** Table, Chart and Metric take `source:` (`"illustrative"`, `"user-provided"`, a note or an https URL), shown as a quiet caption and in the markdown version. When their data comes from `Load` and no source is given, the caption names the file and opens it on click; a row of Metrics from one file names it once.
- Buttons say what pressing them really does. A glyph at the end names the action: a paper plane for an answer, the external-link arrow when it opens a link, the copy icon when it copies. Hover or keyboard focus shows BB's tooltip saying it: `Add to your message`, or `Add “Open a PR for this branch” to your message` when the label doesn't show the answer; `Take it out of your message` once picked; `Send “…”` where a pick is sent at once; `Open https://…`; `Copy “fix/upload-race”`. A cut-off label is quoted. A link shows the address the browser opens, so `https://github.com@evil.com/` reads `https://evil.com/`, and a link that isn't http or https says it can't be opened. The later lines of a quoted text are indented, so none reads as another action. The tooltip holds still under the system's reduced-motion setting. This covers Button (with Decision's, Dependencies' and Pipeline's buttons), List rows, FollowUps, a Form's *Send*, a Plan's *Approve*, the Findings fix buttons, the Entity link, Waterfall's *Open* and Board cards ([#11](https://github.com/ComicBit/bb-plugin-genui/pull/11)).

### Changed
- **Your message is the answer sheet.** Nothing you pick in a reply is sent on its own any more. Choice buttons, a Form's fields, a Plan's *Approve*, a Decision's option, a follow-up and a reply row of a List go into your message box as one block of plain lines, kept up to date as you change them, beside anything you type; you send everything with BB's own send button. A reply that asks several questions, in one block or several, can now be answered in full: answering one no longer closes the others. Delete the block from your message to clear those picks; edit it and it is your text.
- Choices are toggles: a pick shows as selected, picking it again takes it back out, picking another switches. A muted *In your message* line marks a question that is answered in your draft. Picks survive a page reload.
- Forms have no submit button: your first change puts every field in your message as `Label: answer` lines. A checklist or other multi-select says what you picked and what you didn't (`Which formats? CSV, JSON (not: XLSX, PDF)`). Plans lost their note field: write changes in your message.
- After you send, every answered block folds into what it sent, several answers per block where it asked several questions.
- Replies written before this version still render: their `submit:` labels are ignored. Without a composer for the thread on screen, a pick is still sent at once, and a Form keeps a *Send* button.
- In the Gen-UI Gallery, an example shows what its picks would put in your message.
- **Agents show what is better seen than read, and write real prose around it.** The old instructions made agents put UI almost everywhere with one sentence above a card; the first rewrite fixed the prose but made blocks look optional, and agents fell back to markdown tables. The new text says what you want shown (numbers, comparisons, flows, code, tool output, dates, places, steps, practice, choices) and that a markdown table, numbered steps or pasted code is the wrong form for it; a block is skipped only when the whole reply is a few sentences with nothing to see, and "in doubt, add the block". Prose says what the block means, without recapping it. A list maps every kind of content to its component.
  On a 64-prompt battery built to need about 60 different components (2 runs each, headless), Haiku 5.5 now uses UI on 103 of 110 prompts that call for it (52 before, 99 with the oldest text) and the fitting component on 93; Sonnet 5.5 on 109 of 110, the fitting component on 102. Prose on those replies is about 120–165 words instead of 28–52, one-line-over-a-card replies fell from 74 to 3, and UI on questions that want a short answer fell from 6 in 36 to 2. A blind Sonnet judge preferred the new replies to the previous release's 181 to 67. In real BB threads (one run each), UI where the content calls for it went from 28 to 47 of 55 on Haiku, 47 to 54 on Sonnet and 28 to 46 of 54 on Claude Code, and the number of different components used from 29 to 41, 42 to 56 and 23 to 45.
- Claude Code sessions use UI as often as omp ones: Claude Code's own system prompt says replies show as markdown in a terminal, and the instructions now say replies are read in BB.
- UI belongs only in the reply that ends the agent's turn: progress notes while it works, thinking and tool input stay plain text, and it must not ask you to decide something while it keeps working (the cause of most UI found in progress notes). Questions go in one Form, or one run of buttons for an either/or, with no submit labels or answer texts written by the agent.
- The instructions cost 6,432 input tokens per session instead of 6,949 (measured against a session without them). Load formats are listed once, in the code-work section, instead of again in each component's summary; the icon list, the math function list and two lines that repeated the tools' own descriptions are shorter or gone.
- The reference sections grew by about 300 characters for `source:`, the histogram and box types, Map trips and the app line (not yet measured in a session).
- A Button's or a List row's own `icon:` stays in front and the action's glyph goes at the end, so a link keeps its arrow when it has an icon too. A send, link or copy glyph given as `icon:` only appears for that action, once ([#11](https://github.com/ComicBit/bb-plugin-genui/pull/11)).
- List rows and FollowUps that answer show the paper plane instead of the chevron or the arrow. Board cards that open their issue show the link arrow by the key, and BB's tooltip replaces the browser's ([#11](https://github.com/ComicBit/bb-plugin-genui/pull/11)).
- Buttons that open a file in BB show a file icon instead of the external-link arrow: Snippet, Changes, Tests, the code-health reports (Findings, Coverage, StackTrace, Acceptance and Provenance evidence), the picture viewer, and Compare when its image is a file. The arrow is left for web pages ([#11](https://github.com/ComicBit/bb-plugin-genui/pull/11)).
- A row that names a file shows the file icon once. A Findings file group, a review's artifact and Acceptance's file evidence open the file from their icon and path, and Provenance's file evidence has the header of a code excerpt ([#11](https://github.com/ComicBit/bb-plugin-genui/pull/11)).

### Fixed
- `Chart` series written as `{name: {values, tone}}` failed with "series needs a list of numbers", though the reference shows that form.
- A thread opened again (after a while, on a fresh page, or over a slow remote connection) no longer shows gaps under its pictures that then snap shut. A block BB mounts again shows the pictures it already read in this page instead of reading them again, an Image is laid out at its picture's last natural size before the picture arrives (Hotspots keeps its last shape the same way; SVGs still lay themselves out), and a block holds the height it settled at until its pictures arrive and decode instead of giving up after 4 seconds and remembering the placeholder's height. A picture the browser can't decode is read again the next time its block mounts ([#10](https://github.com/ComicBit/bb-plugin-genui/pull/10)).
- The choices of a reply already answered no longer show for a moment and then fold when a thread is opened again more than 10 seconds after it was left: answered replies are remembered across pages ([#10](https://github.com/ComicBit/bb-plugin-genui/pull/10)).
- A review artifact that is a web address opens as a link, with the link arrow, instead of showing as a file that can't be opened ([#11](https://github.com/ComicBit/bb-plugin-genui/pull/11)).
- Less movement under you when scrolling a thread full of cards, most of all on a phone:
  - A diagram drawn here before keeps its height exactly until BB draws it again. Before, its loading placeholder could be taller, so the card shrank twice: once when the font loaded, and again when the diagram came near the screen (BB draws Mermaid only within 256 px of it). A diagram never drawn here keeps its tallest placeholder, so it moves once, when it draws.
  - `Code` and `Snippet` open at the height their code will take. BB's code viewer shows a fixed 128 px placeholder while it highlights, so short code shrank (by 60–78 px for one or two lines) and long code grew (up to 256 px) once drawn. The plugin learns how tall each number of lines is from the code BB has drawn on this device; until it has seen two lengths, nothing is held.
  - `PullRequest()` opens at about its final height: its placeholder has the layout of the title, branches and three facts, instead of two short rows. On a 402 px phone a card holding it grew by 45 px instead of 217 px when GitHub answered.
- With threads side by side or stacked in BB, a picture, diagram or app opened full screen covers the pane of the thread it came from instead of the whole window across every pane; the rest of the window dims, and a tap there closes a picture or diagram.

## [0.2.6] - 2026-10-21

### Added
- An **Animations** setting, on by default, beside *Web lookups*. Off, nothing in inline UI moves: entrances, chart draws, height glides, smooth scrolls, CSS transitions and pulses stop, and 3D scenes and shaders hold a still frame. The system's reduced-motion setting is honoured either way.

## [0.2.5] - 2026-10-21

### Fixed
- Installing from GitHub (`bb plugin install git:github.com/ComicBit/bb-plugin-genui@^0.2.0` or the repository URL) failed since 0.2.0: BB installs only `dependencies` before building, and three.js and the GLSL parser were listed as dev dependencies, so the build couldn't find them. Both are now runtime dependencies.

## [0.2.4] - 2026-10-21

### Added
- This changelog.

## [0.2.3] - 2026-10-20

### Fixed
- A zoomed picture or diagram can be dragged in every direction in the full-screen viewer. Along a side where it was still smaller than the screen (a wide diagram zoomed on a phone, or any diagram zoomed a little on a large screen), it was kept centred and the drag was ignored. Zoomed back out to fit, it is centred again. Compare uses the same geometry.

## [0.2.2] - 2026-10-20

### Fixed
- Diagrams pan after a pinch on touch screens. BB's mobile sidebar and side-panel swipes took the gesture: the outer finger of a pinch, or a sideways drag, slid a panel over the thread. Every surface you drag or pinch now opts out of BB's swipes: diagrams, the full-screen viewer, Compare, Map, and Scenes and Shaders you can orbit.
- A zoomed diagram keeps its zoom when BB redraws the message.

## [0.2.1] - 2026-10-20

Not released separately on GitHub; included in 0.2.2.

### Added
- One full-screen viewer for every picture a component shows (Image, Gallery, ImageSearch, Entity, Hotspots, OptionCards, Compare, Acceptance and Provenance evidence): zoom with the wheel, a trackpad pinch, two fingers or a double tap; drag to pan; step through a component's pictures; close with Escape, the close button or a tap beside the picture. Where tapping a picture already does something, an expand button opens it.
- Diagrams pinch-zoom (or ⌘/Ctrl + scroll) in place, and open full screen in the plugin's own viewer, which zooms and pans on iOS too.
- The README carousel shows the 3D components moving.

### Fixed
- Some images couldn't be opened at all (an Image only opened for workspace files, and Entity, Hotspots, OptionCards and Provenance pictures never did), and none could be zoomed.
- Tapping a diagram node that has details in full screen opens its detail inside the full-screen view instead of closing it.
- Fallback widgets open links in BB's in-app browser with the right thread context ([#6](https://github.com/ComicBit/bb-plugin-genui/pull/6)).

## [0.2.0] - 2026-10-20

### Added
- **3D**, after [Zeron](https://github.com/zeronsh/zeron)'s `ui.scene` and `ui.shader`:
  - `Scene` (three.js): solids, surfaces, meshes, lines, paths, points with hover hints, labels, grids, axes, glTF models, HDR environments and sprites; materials with roughness, metal, glow with bloom, and glass with refraction and dispersion; soft shadows; drag to orbit, pinch or ⌘/Ctrl + scroll to zoom. `t => [...]` animates it frame by frame.
  - `Shader`: Shadertoy-style GLSL passes with feedback buffers, `iMouse`, an orbitable `iCamera`, `inputs` bound to state, textures and `iNoise`; `light`, `alpha` and `opaque` blends and bloom.
  - At most six WebGL contexts at once; the others show their last frame at the same size.
  - Math functions: `sin cos tan asin acos atan atan2 sqrt floor ceil clamp lerp range random`, `PI` and `TAU`.
  - Eight gallery examples.
- `check_ui` tries a block's inputs the way a reader would (slider and stepper ends, toggles, every option, emptied and filled lists, cleared text, Set buttons) and reports the errors one causes, e.g. `After setting $n to 0: …`. Scenes are checked at two times and every shader pass is parsed, with errors by pass and line.
- Style arguments (`color:`, `background:`, `size:`) explain why they are refused and point to `tone:`.
- `Chart` series take a tone: `{values, tone}`.

### Changed
- Text, callouts, table cells and step details grow as the reply streams, with an open `**` or code span styled from its first word. Paths, place names, icons and labels you could tap wait for their closing quote.
- Content that appears while a block streams only fades in, at the stream's pace (120–400 ms), and never shifts the conversation.
- Blocks render through BB's code fence renderer slot ([get-bb/bb#5387](https://github.com/get-bb/bb/pull/5387)) where BB has it; older BB keeps the DOM overlay. Built against `@get-bb/plugin-sdk` 0.6.54.
- The plugin's page code grows from 0.9 MB to 1.6 MB (three.js). The GLSL checker runs on the server only.

### Fixed
- An old rejected steer at the end of BB's outline no longer counts as an answer to a reply's buttons.
- Absolute thread-storage, workspace and `/tmp` paths a spec shows can be opened.

## [0.1.0] - 2026-10-11

First release: agents answer with ```ui blocks (86 components in 10 groups, from cards, tables and charts to maps, boards, roadmaps and quizzes), interactive without extra model calls, reading files instead of retyped numbers, and sandboxed ```app blocks for anything else.

[0.3.1]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.2.6...v0.3.0
[0.2.6]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.2.0...v0.2.2
[0.2.1]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.2.0...12acfd6
[0.2.0]: https://github.com/ComicBit/bb-plugin-genui/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/ComicBit/bb-plugin-genui/releases/tag/v0.1.0
