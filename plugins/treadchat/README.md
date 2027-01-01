# Makosh TreadChat

Makosh TreadChat is the Mesteriis marketplace build of Generative UI (GenUI):
plugin id `makosh-treadchat`, directory `plugins/treadchat`, CLI `bb treadchat`.
It replaced the earlier Makosh TreadChat thread-workspace plugin, which was
removed. The upstream authors, Apache-2.0 license and notices below are kept;
the in-app API (`genui.answer`, `genui.openLink`, `genui.reducedMotion`) keeps
its upstream name. See `LOCAL_FORK.md` for provenance.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/treadchat) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace). BB still uses `makosh-treadchat` for commands and settings.

[Standalone repository](https://github.com/avm-bb/makosh-treadchat/tree/main) · [Upstream](https://github.com/smsunarto/bb-plugins/tree/main/plugins/genui) · [Fork notes](https://github.com/avm-bb/bb-marketplace/blob/main/plugins/treadchat/LOCAL_FORK.md)

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install makosh-treadchat@mesteriis
```

## Upstream fork notes

The upstream package in `smsunarto/bb-plugins` imports
[ComicBit/bb-plugin-genui](https://github.com/ComicBit/bb-plugin-genui) version
0.3.1 at commit `c9700a34a9cc24961d17771590274e0703dc481c`.
The upstream Apache-2.0 license and bundled font license are preserved.

Local changes: workspace package metadata and dependency management, local
build/test commands, and agent text stored in `instructions/` for Agent Instructions → Plugin prompts.
The parser, renderer, gallery, and runtime behavior are retained from upstream.
Repository integration adds generated icons, a gallery story, and Apache license
checks. Lint reports inherited upstream diagnostics as warnings; the local
integration files retain the repository error levels. Formatter baselines retain
upstream layout and exact prompt text; newly authored code uses the repository format.

To test a local checkout, run `bb plugin install .` from the plugin directory in a separate BB test profile. Removing a live installation deletes its settings.

## Waiting for you

Version 0.6.0 absorbs Impromptu UI (see `LOCAL_FORK.md`). Everything that waits for your answer lives in one place: a "Ждут ответа" tab above the composer, beside "Сообщение" (the list in groups at the left, the selected item with its fields at the right, a line saying how many answers go with the message, "Убрать вопрос"; an icon button with the count in the composer's action row opens and folds it; folded, nothing is drawn above the composer), and a tab in the thread's side panel that is a feed of what is still unanswered (titles only: a click opens a question in the zone above the composer; design picks, drafts and task lists open their full view in the panel).

- Agents publish with the `ask_owner` tool (`publish`, `withdraw`, `state`), or from a file with the CLI `bb treadchat publish --file view.json [--key name]`; `bb treadchat state`, `bb treadchat hide` and `bb treadchat list` read a view back, take it down and list this thread's views. The view format and its skills are in `skills/treadchat-zone` and `skills/refine-treadchat-zone`.
- An item is a question (fields: single choice, checkboxes, text, number, date, editable list), a task row (summary, editable draft, buttons that send a message, start a thread or open a link), or a design pick (variants with notes). Items stay until you answer or remove them; removing takes an item out for good, and "Вернуть" in the toast takes it back for 5 seconds.
- Answers to a question are staged into your composer draft as one block and sent when you send; a row's action button sends at once.
- A question the agent cannot go on without is published with `wait: true`. It takes the place of the composer, the thread shows as waiting for you, and the answer (or the reason there is none) reaches the agent as a later message. While it waits it is answered only in that card: the zone above the composer and its count leave it out. It times out after 7 days and then returns to the zone as an ordinary question.
- A Review button under every agent reply opens a card with the reply's last question or summary and the files the turn changed (previews; Approve, Request changes and your own answer send at once).
- The setting `zoneProviderId` (default `claude-code`) is the provider a `thread` button starts its new thread with; empty uses the project's default.
- To keep one component for each job, the agent instructions no longer offer Choice, Radio, Select, Checklist, OptionCards, Swatches, Rating, Form, FollowUps, Decision, Steps, Calendar, Gauge, Status, List and Carousel, nor Button as an answer. They still render in replies already written.

Limits: not verified in a real BB yet; the Review card reads at most 3 files and previews only files in the workspace or the thread's storage; number fields are plain text inputs; the side panel does not open on its own.

---

<div align="center">

# Generative UI for BB

**Your agents answer with charts, diagrams, maps, plans and forms you can use, drawn right in the chat.**

<img src="docs/media/carousel.webp" width="800" alt="A carousel of components rendered in BB: an animated 3D solar system, a funnel chart, a hand-drawn flow diagram, a glass prism splitting light, a route on a map, a weighted decision, light trails from a GPU shader, a kanban board, a roadmap, a glTF chess pawn lit by an HDR, a transcript aligned word by word, an image comparison, a code review, a raymarched shader, a test report, a quiz and place cards.">

<sub>Every frame is a real component, rendered by BB from an example in [`gallery/`](gallery); the 3D slides are captured moving.</sub>

</div>

---

Agents in BB answer in markdown: a table for a comparison, a numbered list for a plan, a wall of pasted output after a test run. With this plugin they answer with the component the content calls for, and you can use it. Drag a slider and the numbers recompute. Click a box in a diagram to read about it. Pick an option or fill in a form and your answer goes into your message, beside anything you type; you send it when you're ready.

There is nothing to set up. Once the plugin is on, agents in your threads know the components and use them on their own.

## What an answer looks like

The agent writes a short block in its reply:

````
```ui
$seats = 10
$plan = "Pro"
price = $plan == "Pro" ? 29 : 12
Card("Estimate", [Form([
  Row([Choice($plan, ["Basic", "Pro"], label: "Plan"), Slider($seats, 1, 50, label: "Seats")]),
  Metric("Total", "$" + fmt(price * $seats))
])])
```
````

BB shows a card with a plan switch, a seat slider and a live total. Moving the slider recomputes the total in the page, without another model call. Your first change puts `Plan: Pro` and `Seats: 12` in your message box; every later change keeps those lines up to date, and they reach the agent when you send.

## What you get

- **88 components in 11 groups**, from cards, tables and charts to maps, kanban boards, Gantt roadmaps, quizzes, real 3D scenes, GPU shaders and sandboxed mini-apps. Browse all of them, with 180+ examples, on the **TreadChat Gallery** page in BB's sidebar.
- **Interactive without extra model calls.** Sliders, toggles, editable tables and filters re-evaluate the UI in the page. Buttons, forms and plan approvals put your answers in your message, however many questions a reply asks; nothing is sent until you send it.
- **Files instead of retyped numbers.** The agent saves what a tool printed and the component reads it: test reports (vitest, jest, JUnit), logs, ESLint / `tsc` / SARIF findings, coverage (lcov, istanbul, coverage.py, Go), `npm outdated` and `npm audit`, CI runs, HAR files, hyperfine benchmarks. Code is shown from the file, at the lines asked for. Tables, charts and metrics say where their numbers came from: the file they loaded, or the `source:` the agent gave.
- **Your BB project, read live.** `Changes()`, `Commits()`, `PullRequest()`, `Threads()` and `Environments()` show the thread's diff, its branch, its pull request, its workers and your worktrees, straight from BB. `PullRequest(["owner/repo#123", …])` shows any pull requests an answer names, across repositories.
- **Evidence you can check.** Acceptance grids that say what was really verified and by whom, image comparisons with a pixel difference, transcripts aligned word by word with their word error rate, and the chain from a commit to what is actually installed or deployed.
- **At home in BB.** Components use BB's own colours and type, follow light and dark mode, render while the reply streams, and keep their state as you scroll back. They follow your system's reduced-motion setting, and the plugin's _Animations_ setting turns motion off altogether.

<table>
  <tr>
    <td><b>Layout</b></td>
    <td>Card · Row · Stack · Grid · Tabs · Details · Divider · Carousel</td>
  </tr>
  <tr>
    <td><b>Content</b></td>
    <td>Text · Callout · Metric · Badge · Icon · KeyValue · Image · File · Entity · Sources · List</td>
  </tr>
  <tr>
    <td><b>Data</b></td>
    <td>Table · Chart (bar, line, area, pie, scatter, radar, funnel, heatmap, histogram, box) · Sparkline · Progress · Gauge · SegmentedBar · Steps · Timeline · Calendar · CalendarHeatmap · Tree · Code · Snippet · Diff · Diagram</td>
  </tr>
  <tr>
    <td><b>Media</b></td>
    <td>ImageSearch · Gallery · Map · Hotspots</td>
  </tr>
  <tr>
    <td><b>Inputs</b></td>
    <td>Slider · Stepper · Toggle · Choice · Radio · Select · Checklist · ListEditor · Input · TextArea · DateInput · Rating · OptionCards · Swatches · EditableTable · Button · Form · FollowUps</td>
  </tr>
  <tr>
    <td><b>Widgets</b></td>
    <td>Timer · Quiz · Flashcards · Walkthrough</td>
  </tr>
  <tr>
    <td><b>Project</b></td>
    <td>Changes · Commits · PullRequest · Threads · Tests · Json</td>
  </tr>
  <tr>
    <td><b>Dev</b></td>
    <td>Logs · StackTrace · Findings · Coverage · Dependencies · Pipeline · Benchmark · Waterfall · Treemap</td>
  </tr>
  <tr>
    <td><b>Manage</b></td>
    <td>Board · Roadmap · Status · Plan · Decision · Estimate · Environments</td>
  </tr>
  <tr>
    <td><b>Evidence</b></td>
    <td>Acceptance · Compare · Transcript · Provenance</td>
  </tr>
  <tr>
    <td><b>3D</b></td>
    <td>Scene (solids, glass, surfaces, glTF models, HDR lighting; animated by <code>t =&gt; [...]</code>) · Shader (Shadertoy-style GLSL, multi-pass)</td>
  </tr>
</table>

For anything the components can't express, such as a small game or a simulation, the agent writes an `app` block: a self-contained HTML page that runs in a sandboxed frame with no network access. Apps use BB's theme and an SVG kit for diagrams, keep their `localStorage` with the reply, follow the _Animations_ setting, can put an answer in your message from a click (`genui.answer`), and open full screen or download as an HTML file. Agents get the full contract from `ui_examples(["app"])`, and `check_ui` checks an app before the reply.

## Getting started

Requires BB 0.45 or later. Agent sessions started after the install pick up the components. To update later, run `bb plugin update makosh-treadchat`; what changed in each version is in [CHANGELOG.md](CHANGELOG.md).

To try it, ask an agent something with a shape: _"Compare Postgres, SQLite and DuckDB for a local analytics tool"_, _"Plan a two-day trip to Lisbon"_, _"Run the tests and show me what failed"_. Or let the plugin open a subthread for you:

```sh
bb treadchat ask "Plan a two-day trip to Lisbon"
```

## What it costs, and what it touches

- **Tokens.** Sessions whose replies you read get about 15 KB of instructions (6,432 tokens, measured) that teach the components. Subthreads another agent spawns get them too (the owner reads those); threads a plugin runs by itself, such as workflows, get none. A UI costs no extra model call: it is part of the reply. BB sends the instructions again each time it restarts the agent process for a thread, and those copies stay in the context until it is compacted.
- **Web lookups**, on by default and controlled by the plugin's _Web lookups_ setting. They run on the BB server, never in the page: photo search on Wikimedia Commons (ImageSearch), the lead photo of a Wikipedia article a Map place names (en.wikipedia.org and Commons), place names to coordinates with Photon (Map), map tiles from OpenStreetMap, and https images a UI shows, fetched through a proxy that refuses private addresses. Each service sees your IP address and what is looked up (the search words, the article titles, the place names, the map area), never the rest of the thread. With the setting off, nothing is fetched and the components say so.
- **Files.** Components read only the thread's workspace, its thread storage and `/tmp`.
- **Size and GPU.** The 3D components bundle three.js, so the plugin's page code is about 1.6 MB (0.9 MB without them). A Scene or Shader holds a WebGL context only while it is near the screen, at most six at once; the others show their last frame as an image.
- **Elsewhere.** `bb treadchat render` prints a thread's last reply with every UI turned into plain markdown, for the terminal or for tools that read BB's SDK. In BB, _Copy as markdown_ beside a block's _Source_ toggle copies the same text, with the values you changed.

## How it fits into BB

On BB versions with `experimental_codeFenceRenderer` (merged in [get-bb/bb#5387](https://github.com/get-bb/bb/pull/5387)), BB hands `ui` and `app` fences directly to the plugin. UI renders while streaming and shows final diagnostics when the fence closes or the reply ends. Apps draw their markup while streaming but run only when their fence closes; an interrupted, unclosed app remains readable source. BB preserves the renderer instance throughout streaming and falls back to its code block if a language has conflicting plugins or a renderer crashes.

BB 0.45 and other versions without the slot still use the DOM overlay. That fallback considers a block complete after its text stops changing for 1.5 seconds: it cannot distinguish a closed fence from a pause or interruption. Changes to BB's page layout can turn those UIs back into code until the plugin catches up. State keys stay the same across the two rendering paths.

The full picture, from the instructions agents receive to how blocks stay steady while BB recycles rows as you scroll, is in [docs/architecture.md](docs/architecture.md).

## Develop

```sh
npm install
npm run typecheck && npm test
bb plugin build && bb plugin install .   # then, after changes: bb plugin reload makosh-treadchat
```

- `core/` is the spec language (lexer, parser, validator, an interpreter with no `eval`) and `core/catalog.ts` the list of components.
- `ui/components/` holds one renderer per component; `gallery/` the examples the gallery page and the `ui_examples` tool show.
- `node scripts/gallery-shot.mjs Map --mobile` screenshots one example; `node scripts/readme-media.mjs` rebuilds the carousel above from a running BB.

## License

[Apache-2.0](LICENSE). The diagram font, Excalifont, is under the SIL Open Font License ([assets/fonts/Excalifont-OFL.txt](assets/fonts/Excalifont-OFL.txt)). Every image in `gallery/` was drawn or rendered for this project.

`Video(src, poster?, caption?)` plays a workspace or thread-storage recording with playback, volume, speed, fullscreen and picture-in-picture controls. Use a workspace path or `$BB_THREAD_STORAGE`; download remote clips to the thread host first. Playback requires a codec supported by the browser. Posters use the same file or HTTPS image loading as `Image`. Thread clips stream through SDK preview leases, including range requests for seeking; no full-file RPC transfer or 25 MiB cap. Prefer H.264 MP4 for portability. Gallery samples use bounded blobs. Clips wait for Play.

The on-demand player uses `@bb-plugins/video-player`, shared with the HTML plugin: unmodified [Video.js](https://github.com/videojs/video.js) (`@videojs/html` 10.1.0), copyright 2025-present Video.js contributors, under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
