# Makosh TreadChat: one way to ask, a "Waiting for you" zone, Impromptu UI absorbed

Date: 2026-12-07. Plugin: `plugins/treadchat` (id `makosh-treadchat`, formerly GenUI).
Owner decisions are marked *(owner)*; the rest are proposals the owner accepted in
conversation, or calls left to the builder (marked *(builder)*).

## Intent

The owner reads agent threads in BB and answers agents' questions. Today the same kind
of question reaches them in different shapes: buttons in a reply, a form with checkboxes
in a reply, Claude Code's own question dialog over the composer, or Impromptu UI rows
above the composer. Two concrete pains:

1. **Inconsistency.** The shape depends on the agent's mood, not on the question.
2. **Lost questions.** A question is part of one reply. When another message arrives
   (a reminder, a subthread report) before the owner answers, the form scrolls away and
   the agent carries on; the owner has to ask the agent to repeat its questions. This
   happened in this very conversation.
3. **No combined answers.** Options that can be combined (Commit and Push) come as
   buttons, and a button answers one option only.

The owner wants one shape for each job, and one place for everything that waits for
their answer, which stays there until they answer it, whenever they get to it.

## Goals

- *(owner)* Everything that waits for the owner's answer or action lives in one zone
  above the thread's composer: questions, decisions, plan approvals, batches of task
  rows with buttons, picking a design from variants, starting a thread from a row.
- *(owner)* An item stays until the owner answers or dismisses it, however many messages
  arrive after it.
- *(owner)* Options that can be combined are checkboxes; mutually exclusive ones are a
  single-choice control. No answer buttons.
- *(owner)* Impromptu UI's mechanism moves into Makosh TreadChat; the Impromptu UI
  plugin is then removed from the marketplace and from the owner's BB.
- *(owner)* The right side panel is used where it helps.
- *(owner)* One component per job in replies; agent instructions name exactly one
  component for each job (table below).

## Non-goals

- *(owner)* Impromptu UI's change card ("commit, push and open PR" with a diff preview)
  is not carried over, nor its confirmed shell command action that serves it.
- No change to display components that have no duplicate (maps, 3D, quizzes, coverage,
  dependencies, benchmarks and the other tool-output viewers).
- No change to the in-app `genui.*` API of sandboxed apps.
- Claude Code's native question dialog is not disabled technically (it is not ours);
  agents are told not to use it.

## Deferred: widgets of the owner's own plugins *(owner, 2026-12-07)*

The owner wants their own plugins (Makosh Git, Telegram, Remote Hub, Mail and others)
to show their own widgets in chat, not only TreadChat's built-in components. Deferred
until the zone ships; not part of this design. Known starting points: TreadChat already
draws data from another plugin (Changes reads Makosh Git's `threadChanges` RPC), and BB
lets any plugin claim its own fence language with `app.slots.experimental_codeFenceRenderer`
(TreadChat claims `ui` and `app`). Such widgets will likely also want items in the zone
(reply to a mail, confirm a Telegram send). Not yet asked: which moments in a thread
need which widget, and what the owner wants to do with it there.

A2UI (https://a2ui.org/, an open protocol; MIT plugins `abenjamin765/bb-plugin-a2ui-renderer` and `cristoslc/bb-plugin-a2ui` in BB Community) is a candidate format for these widgets: a plugin sends a declarative JSON card and TreadChat draws it. Not decided.

## Anti-goals

- A second place to answer. If any interactive answer control is still drawn inside
  replies, the work has failed even if the zone works.
- Silent loss of a question: an item must never disappear because the agent published
  something else, unless the agent explicitly replaced that same item.
- Breaking old replies: components hidden from agents must keep rendering in replies
  already written.

## Constraints

- BB Plugin SDK: the zone uses `app.composer.customize({ scopes: ["thread"], banners })`
  (Impromptu UI already does this) and the thread side panel
  (`app.slots.threadPanelAction`). Persistence uses `bb.storage.database()` with
  migrations, as Impromptu UI does.
- Repository rules: `src/core`-style pure rules stay free of host code where the plugin
  already separates them (`core/`); ported code is recorded in `THIRD_PARTY_NOTICES.md`
  (Impromptu UI is MIT, by Daniel Bachhuber; the license is at the root of
  `danielbachhuber/bb-plugins`, not in the plugin directory). `LOCAL_FORK.md` records
  the merge.
- Both Claude and Codex agents must be able to use it: the agent interface is an agent
  tool, not a provider-specific dialog.
- The owner's answers reach the agent the way TreadChat answers do today: staged into
  the composer draft as an answers block (`core/answers.ts`, `ui/answerSheet.ts`) and
  sent when the owner sends. Nothing is sent without the owner pressing send.

## Approaches considered

1. **Forms in replies, pinned automatically.** The agent keeps writing a form in its
   reply; the plugin finds unanswered forms in the thread and mirrors them above the
   composer. Keeps the agent's habit, but leaves two places to answer and the agent
   cannot withdraw a stale question.
2. **A dedicated "ask" agent tool with its own store.** Managed lifecycle (publish,
   replace, withdraw), one place to answer, but a new interface for agents.
3. **Absorb Impromptu UI** *(owner's pick)*: take its proven above-composer rows, side
   panel cards, storage and button actions into TreadChat, and add TreadChat's form
   fields as the way a row asks a question. In practice this is approach 2 built on
   Impromptu's existing machinery, and it removes a second plugin that competes for the
   same space.

## The design

### The zone

- Above the composer of a thread: a compact list titled *Waiting for you* with the open
  items, newest group first, as Impromptu UI shows them today (numbered rows under
  headings, done and dismissed rows sink, a *Then* row waits until the rows above it are
  handled).
- A short question (one or two fields: a single choice or a few checkboxes) is answered
  in place in the zone.
- Anything long or visual opens in the right side panel: a form of several questions, a
  task card with an editable draft and its buttons, a design film strip with notes,
  starting a thread.
- Every item has *Dismiss*. A dismissed or answered item stays visible as done until the
  next publish clears done items *(builder: keep Impromptu's current rule)*.

### What an item can be

- **Question**: TreadChat input fields (single choice, checkboxes, text, number, date,
  editable list), any number per item. Combined options are checkboxes by rule.
- **Decision / plan approval**: the Plan and Decision content drawn in the panel, with
  the answer as a field (approve, change, reject; or the chosen option).
- **Task row** *(owner)*: Impromptu's item with badges, summary, details, draft and its
  buttons (send a message, start a thread, open a link).
- **Design pick** *(owner)*: Impromptu's film strip of variants with per-variant notes.
- **Start a thread** *(owner)*: Impromptu's thread action.

### How answers reach the agent

Answers to questions are staged into the thread's composer draft as one answers block,
in item order, beside anything the owner typed; the owner sends once. Action buttons on
rows send at once *(owner; see below)*.

### Agent interface

- One agent tool (name left to the builder, e.g. `ask_owner`) publishes, replaces (same
  key) and withdraws items for the current thread; it validates content and returns
  errors the agent can fix. The existing `bb impromptu-ui publish` CLI becomes
  `bb treadchat publish` for skills that build files *(builder: keep or drop based on
  whether any installed skill relies on it)*.
- Instructions: "When you need the owner's answer, publish it to the zone with the tool
  and say in your reply that a question is waiting above the input. Never ask through a
  form or buttons in the reply, and never through a provider's own question dialog."
- Impromptu UI's two skills (`impromptu-ui`, `refine-impromptu-ui`) move into the
  plugin under the TreadChat name, minus the change-card guidance.

## Blocking questions *(owner, 2026-12-07)*

Zone items do not block the agent. When the agent cannot continue without the answer (approving a plan, permission to publish, push, delete or spend), it publishes the same question with `wait: true`. The plugin then calls `bb.ui.requestInput({ threadId, rendererId: "treadchat-ask", title, payload: <the item>, timeoutMs: 7 * 24 * 60 * 60 * 1000 })`; the app registers `app.slots.pendingInteraction({ id: "treadchat-ask", component })`, which draws the same question fields in place of the composer. BB marks the thread as waiting for the owner and leaves a "Waiting for … / Submitted …" row in the timeline. Submit resolves the tool call with the answers as structured data (`{ answered: true, values }`) and marks the item answered in the store; nothing is staged into the draft. Cancel resolves `{ answered: false, reason: "dismissed" }`. On timeout the tool resolves `{ answered: false, reason: "timeout" }` and the item stays open in the zone as a normal (non-blocking) question. One look for both: the same field components. Only question items may wait; a task row or design pick with `wait: true` is a validation error. Instructions: "Set wait only when you cannot continue without the answer; otherwise publish without wait and carry on."

*SDK 0.6.132 detail (builder, checked against the installed declarations):* `requestInput` returns `{ outcome: "submitted", value }` or `{ outcome: "cancelled", reason }` (reasons include `user`, `timeout`, `thread-stopped`, `thread-deleted`). Called inside a native tool's `execute`, it detaches the call: the agent gets an immediate "waiting" notice and the eventual outcome reaches it later as a system message. So "resolves the tool call" above means: the outcome, shaped as `{ answered, values }` / `{ answered: false, reason }`, is what the plugin returns from its own wrapper and what the agent reads in that later message. `reason: "user"` is reported to the agent as `"dismissed"`.

## Review button *(owner, 2026-12-07)*

Under every agent reply a *Review* button (`app.slots.experimental_messageMetadata({ placement: "actionRow" })`, after A2UI Live Cards, MIT, `abenjamin765/bb-plugin-a2ui-renderer`) opens a card in the right panel: the agent's last question or summary from that reply (the reply text cut to the last paragraph that holds a question, or to 600 characters), the files changed in that turn with a preview (text: first 40 lines; images: shown as pictures) and an *Open* button that opens the file in BB, then *Approve*, *Request changes* (with a text field) and a field for the owner's own answer. The server reads the turn's files from `bb.sdk.threads.events.list` (`item/completed`) as the upstream plugin does. The card is per turn, not per message: every agent message of a turn opens the same card, showing the turn's last reply and all its files; without a question it shows that reply's last paragraph, titled "Last reply of this turn". At most three files are read per card (BB's file read cannot tell a file's size first); the rest are named with Open.

The buttons act at once, like the zone's action buttons: *Approve* sends "Approve." — in the owner's language of the thread: "Одобряю." is the text the owner asked for; *Request changes* sends "Нужны правки: <text>" and needs text; the own answer is sent as written. With no composer on screen (gallery, another window) nothing is sent and the card says "Open the thread to answer".

### One component per job in replies

Hidden components keep rendering in old replies; they are only removed from the agent
instructions and examples (and from the gallery's "use this" listing).

| Job | Keep | Hide from agents |
| --- | --- | --- |
| Asking, choosing, approving | the zone | Button as an answer, Choice, Radio, Select, Checklist, OptionCards, Swatches, Rating, Form, FollowUps, Decision in replies |
| Plan of work | Plan (step status becomes a Plan field) | Steps |
| Dates | Timeline (what happened), Roadmap (phases ahead) | Calendar |
| Tasks | Board (display only) | — |
| Level and numbers | Metric, Progress | Gauge, Status |
| Handoff | Acceptance, always one card; tool-output viewers inside it | — |
| Code | Snippet (file lines), Changes (thread work), Diff (foreign patch), Code (not from a file) | — |
| Fields and lists | KeyValue (one thing), Table (rows) | List |
| Images | Image, Gallery, ImageSearch (web photo) | Carousel |
| Folding | Tabs (equal parts), Details (optional) | Carousel |
| What-if calculators | Slider, Stepper with live recompute (they send nothing) | — |

The instructions' "pick the component" list is rewritten so that each line names one
component, with no "X or Y".

### Removal of Impromptu UI

After TreadChat ships the zone: remove `plugins/impromptu-ui`, its `marketplace.json`,
`.bb/plugins.json`, `subtrees.json`, README and `site/catalog.json` entries, then remove
the plugin from the owner's BB (owner's go-ahead at that time). Open views stored by
Impromptu UI are not migrated *(proposal)*.

## Calls made after the builder check *(proposal; owner to check while reading)*

- **Old replies.** Interactive fields in replies already written keep working as today
  (they are history and stage answers as before). New replies do not contain them,
  because agents no longer get those components. Nothing is migrated automatically.
- **When an item counts as answered.** On send: an item whose answer is staged shows as
  *answer in draft*; it becomes answered when the owner sends the message containing its
  answers block. If the owner removes the block from the draft, the item is open again.
  If the agent withdraws an item whose answer is staged, the staged answer is removed
  from the draft and the owner sees a note.
- **The agent reads results.** The tool has a read operation (what is open, answered,
  dismissed, the thread a row started), as Impromptu's `state` does today. The agent
  also receives the answers block itself when the owner sends.
- **Views and keys.** Impromptu's model stays: a thread holds several views (titled
  groups of items), each with a key. Publishing with the same key replaces that view;
  publishing another key adds a view and never hides open items of other views.
  Withdraw is per view or per item. "Next publish clears done items" applies within the
  same view only.
- **Shell commands are dropped.** The `command` action and the changes block (diff
  preview) are not ported: they exist for the change card the owner excluded. Work is
  done by the agent after a *message* answer. Evidence blocks on task cards are kept.
- **Cross-thread items stay as in Impromptu.** A row that started a thread can show
  above that thread's composer and its buttons can address it (`item.thread`,
  `threadId`, `linkedTo`): this is what makes *start a thread from a row* useful.
- **Plan and Decision.** In replies both are display only; approval or the choice is a
  zone item the agent publishes. Steps merge into Plan as a per-step status attribute
  of the Plan component in replies.
- **Where the zone exists.** The banner shows in any thread that has items. The tool is
  registered with the TreadChat instructions, i.e. where `configure` gives them.

## Answered after the builder check

- *(owner)* **Action buttons fire at once.** A row's *message* button (e.g. *Post and
  close*), the design-pick feedback, the closing *Then* step with its tally, and buttons
  addressed to another thread send immediately, as Impromptu does today, so the agent
  works while the owner handles the next row. Only answers to questions (fields) are
  staged into the composer draft and sent with the owner's message.

## Left to the builder

- Module layout inside `plugins/treadchat` (keep `core/` pure), storage schema and
  migrations, tool name and schema, how a zone item reuses TreadChat field rendering,
  tests (TDD per repository policy), gallery examples for the zone, and visual checks of
  the zone and panel in BB at desktop widths.
