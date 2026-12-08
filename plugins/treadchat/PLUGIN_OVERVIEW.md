## What you get

- Charts, tables, diagrams, maps, timelines, kanban boards and roadmaps built from what the agent found, in BB's colours and in light or dark mode.
- Inputs that work in place: drag a slider, tick a box or edit a table and the result recomputes in the page, with no extra model call.
- One place to answer: questions, plan approvals, batches of rows with buttons and design picks wait in a "Ждут ответа" tab beside your message above the composer (a list in groups, the item with its fields at the right), and in a tab of the side panel (a feed of what is unanswered), until you answer or remove them, however many messages arrive meanwhile. Answers to a question go into your draft, beside what you type, and reach the agent when you send it; a row's action button sends at once. Agents no longer ask through buttons, forms or choices inside a reply.
- A blocking question: when the agent cannot go on without your answer (approve a plan, permission to push or delete), it asks with `wait`. The question takes the place of the composer, BB shows the thread as waiting for you, and the answer reaches the agent as a later message; the zone above the composer does not show it meanwhile. A question that waits 7 days times out and returns to the zone as an ordinary question.
- A Review button under every agent reply opens a card in the side panel with the reply's last question or summary and the files changed in that turn, with previews, then Approve, Request changes and a field for your own answer. These send at once.
- Tool output as components: test reports, logs, stack traces, lint and type errors, coverage, dependency audits, CI runs and benchmarks, read from the files the agent saved instead of pasted into the reply.
- Your project, read live from BB: the thread's changes, commits, pull request, worker threads and worktrees.
- Evidence you can check: acceptance grids that say what was verified and by whom, image comparisons with a pixel difference, and transcripts aligned word by word.
- Small sandboxed apps for what the components can't express, such as a game or a simulation, with no network access. They keep their saved state with the reply and can put an answer in your message from a click.

## How it works

Once the plugin is on, agents in the threads you read learn the components and pick them on their own. They ask you through the `ask_owner` tool (publish, withdraw, read state), or publish a view from a file with `bb treadchat publish`; `bb treadchat state`, `hide` and `list` read it back, take it down and list it. The setting `zoneProviderId` (default `claude-code`) is the provider a zone row's `thread` button opens its new thread with; empty means the project's default. A reply carries a short `ui` block that BB draws while the reply streams. The TreadChat Gallery page in the sidebar shows all 86 components with more than 170 examples. `bb treadchat render` prints any reply with its UI as plain markdown. To keep one component for each job, the instructions no longer offer Choice, Radio, Select, Checklist, OptionCards, Swatches, Rating, Form, FollowUps, Decision, Steps, Calendar, Gauge, Status, List and Carousel, nor Button as an answer; they still render in replies already written. The plugin also carries two agent skills, `treadchat-zone` and `refine-treadchat-zone`, adapted from Impromptu UI.

## Requirements and costs

- Not yet verified in a running BB: the zone, the blocking question and the Review button were tested in code and in a browser harness only.
- BB 0.45 or later.
- About 6,400 tokens of instructions in each session whose replies you read. Worker threads that agents spawn get none.
- Web lookups, on by default and switchable in the plugin's settings: photo search on Wikimedia Commons, lead photos of Wikipedia articles a map names, place names through Photon and map tiles from OpenStreetMap. These services see your IP address and what is looked up.
- Components read files only from the thread's workspace, its thread storage and /tmp. The Review button reads at most 3 files per card (the rest are named, with Open) and previews only files inside the workspace or thread storage.
- Number fields in a question are plain text inputs. The side panel does not open by itself when something is waiting; click a row in the list or open the zone's tab yourself.
- Uses BB's experimental code-fence renderer slot where available. Older BB versions use a DOM overlay with a 1.5-second settlement heuristic; changes to BB's page layout can show those blocks as code until the plugin catches up. On the slot path, sandboxed apps draw their markup while streaming and run only after their fence closes.

Source and documentation: https://github.com/ComicBit/bb-plugin-genui
