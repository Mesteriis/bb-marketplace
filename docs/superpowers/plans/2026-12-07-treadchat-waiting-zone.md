# Makosh TreadChat "Waiting for you" zone Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything that waits for the owner's answer lives in one zone above the thread's composer (with long items in the right panel), built by absorbing Impromptu UI into Makosh TreadChat, and agents get exactly one component per job in replies.

**Architecture:** Impromptu UI's view schema, SQLite store, banner and side panel are ported into `plugins/treadchat/zone/` and adapted to SDK 0.6.132. A new item kind, *question*, carries TreadChat input fields whose answers stage into the composer draft through the existing answer sheet. One agent tool (`ask_owner`) publishes, withdraws and reads items; the instructions are rewritten so that questions go only there and each display job names one component. Impromptu UI is then removed from the repository.

**Tech Stack:** TypeScript, React 19, BB Plugin SDK 0.6.132 (`bb.agents.registerTool`, `bb.storage.database()`, `app.composer.customize`, `app.slots.threadPanelAction`), zod 4, vitest, better-sqlite3 (tests).

**Spec:** `docs/superpowers/specs/2026-12-07-treadchat-waiting-zone-design.md` — read it in full before Task 1.

## Global Constraints

- Work only in `plugins/treadchat` and, in Task 10, the Impromptu UI removal paths listed there. Never edit another plugin's directory.
- TDD for every behaviour change: failing test first, see it fail, then the code (repository policy, `superpowers:test-driven-development`).
- `core/` stays free of host code: no `@get-bb/*`, `node:*`, React in `core/`.
- After every task: `npm run typecheck` and `npm test` in `plugins/treadchat` pass (vitest plus `test:vendor`). Before handing off: `npm run build` and, from the repository root, `node scripts/check-manifests.mjs` and `node scripts/check-subtrees.mjs`.
- Ported code: Impromptu UI is MIT, © Daniel Bachhuber (license at the root of `https://github.com/danielbachhuber/bb-plugins`, upstream revision `f88fc03ef1c1ab5ee086fe255bd6947e05fa87e7`). Every ported file keeps a first-line comment `// Ported from Impromptu UI (MIT, Daniel Bachhuber): <original path>`. `THIRD_PARTY_NOTICES.md` in `plugins/treadchat` gets the MIT text and the list of ported files in the same commit as the first ported file.
- Not ported (owner): the `command` action, `view/run-command.ts`, `view/changes.ts`, `view/changes-block.tsx`, and every schema field, button or skill text that only serves the commit/push/PR change card.
- Action buttons on rows send at once (owner). Only answers to *question* fields are staged into the composer draft.
- A hidden component keeps rendering in replies; it is only absent from agent instructions.
- No push, no tag, no `bb plugin install/update/remove` from this work. Commit on the work branch only.
- Models (owner): implementation on `claude-sonnet-5-5`; review after each task on `claude-opus-5-5`; the final whole-branch review on `claude-fable-5-2`.
- UI checked in a browser at desktop widths 1280 and 1600 px, light and dark, before Task 7 is done (repository UI rule).

## Review Focus

1. **Many items and a long thread.** 20 open items across 3 views and 200 messages later, every open item is still listed above the composer and none was hidden by a later publish with another key. Pinned by Task 5 (`store keeps open items of other views`).
2. **Answer staged, then the item changes.** The owner ticks boxes, then the agent republishes the same key or withdraws the item: the staged lines leave the draft and a one-line note says why. Pinned by Task 8 (`withdraw removes a staged answer`).
3. **Owner deletes the answers block from the draft.** The item returns to *open* and its fields keep the ticks. Pinned by Task 8 (`reopens when the block is erased`).
4. **A thread whose composer is not on screen.** Answering from the side panel of another window or the gallery stages nothing and says "open the thread to answer". Pinned by Task 7 (`no composer, no staging`).
5. **Malformed tool input from an agent.** Unknown field type, duplicate field ids, more than 20 fields, empty options: the tool returns one readable error per problem and stores nothing. Pinned by Task 6 (`rejects malformed questions`).

6. **A blocking question while the owner is away for days.** After 7 days the agent is released with reason `timeout` and the question remains in the zone. Pinned by Task 6 (`timeout leaves the item open`).

---

### Task 1: Hide duplicate components from agents; Steps merges into Plan

**Files:**
- Modify: `plugins/treadchat/core/catalog.ts` (`CatalogComponentSpec`, entries `Steps`, `Plan`, and the hidden ones)
- Modify: `plugins/treadchat/instructions.ts` (`componentLines`)
- Modify: `plugins/treadchat/ui/components/` file that renders Plan (find with `rg -n "\"Plan\"" ui`)
- Test: `plugins/treadchat/core/catalog-hidden.test.ts` (new), Plan render test next to its component

**Interfaces:**
- Produces: `CatalogComponentSpec.hidden?: true` — "not offered to agents; still validates and renders".

- [ ] **Step 1: Write failing tests** in `core/catalog-hidden.test.ts`:
  - `hidden components are absent from every instruction text`: for each of `Steps, Calendar, Gauge, Status, List, Carousel, Choice, Radio, Select, Checklist, OptionCards, Swatches, Rating, Form, FollowUps, Decision`, `UI_REFERENCE`, `UI_REFERENCE_MORE`, `CODE_WORK_INSTRUCTIONS` and `AGENT_INSTRUCTIONS` contain no `${name}(`.
  - `hidden components still validate`: a spec `Card("x", [Steps([{title: "a"}])])` compiles with no errors.
  - Plan test `Plan shows a per-step status`: `Plan([{title: "a", status: "done"}, {title: "b", status: "current"}])` renders both titles and a done/current marker (use the markers Steps uses today).
  - `Button stays offered only as an action`: the reference line for Button no longer contains "no action: a choice; its label is the answer".
- [ ] **Step 2: Run** `npx vitest run core/catalog-hidden.test.ts` — expect FAIL.
- [ ] **Step 3: Implement**: add `hidden` to the spec type; set it on the 16 entries above; `componentLines` skips hidden entries; add optional `status` (`done|current|blocked`) to Plan's step items and draw it; Button's summary becomes "an action button: primary, destructive, icon". Leave Button, Slider, Stepper, Toggle, Input, TextArea, DateInput, ListEditor, EditableTable listed (calculators and Form internals are rendered inside zone items in Task 7).
- [ ] **Step 4: Run** `npm run typecheck && npm test` — expect PASS.
- [ ] **Step 5: Commit** `feat(treadchat): one component per job — hide duplicates from agents; Plan takes step status`.

### Task 2: Instructions — one component per job, questions only in the zone

**Files:**
- Modify: `plugins/treadchat/instructions/inline-ui.md`, `instructions/code-work.md`, `instructions/tools/check_ui.md`, `instructions/tools/ui_examples.md`, examples under `instructions/examples/` that show hidden components
- Test: `plugins/treadchat/instructions.test.ts` (extend)

**Interfaces:**
- Consumes: Task 1 `hidden`.
- Produces: instruction text that names the tool `ask_owner` (defined in Task 6).

- [ ] **Step 1: Write failing tests** in `instructions.test.ts`:
  - `no "or" between two component names in the pick list`: `AGENT_INSTRUCTIONS` matches no `/\b[A-Z][A-Za-z]+ or [A-Z][A-Za-z]+\b/` on lines starting with `- `.
  - `questions go to the zone`: `AGENT_INSTRUCTIONS` contains `ask_owner` and the sentence `Never ask through a form or buttons in the reply, and never through a provider's own question dialog.`
  - `handoff names Acceptance once`: `CODE_WORK_INSTRUCTIONS` contains `Acceptance` and no `Steps(`.
  - the existing size limit (`assertInstructionLimit`) still passes.
- [ ] **Step 2: Run** `npx vitest run instructions.test.ts` — expect FAIL.
- [ ] **Step 3: Rewrite** the pick list to the spec's table, one name per line; replace the "Questions: …" paragraph with the zone rule (publish with `ask_owner`, say in the reply that a question waits above the input; combinable options are checkboxes; "Set wait only when you cannot continue without the answer; otherwise publish without wait and carry on."); drop examples of hidden components.
- [ ] **Step 4: Run** `npm run typecheck && npm test` — expect PASS.
- [ ] **Step 5: Commit** `feat(treadchat): instructions name one component per job and send questions to the zone`.

### Task 3: Port the view schema without commands; add the question item

**Files:**
- Create: `plugins/treadchat/zone/schema.ts` (from `impromptu-ui/view/schema.ts`), `zone/closing.ts`, `zone/evidence.ts`, `zone/review.ts`, `zone/thread-prompt.ts`, `zone/thread-environment.ts`, `zone/auto-open.ts`, `zone/focus.ts`
- Create: `plugins/treadchat/THIRD_PARTY_NOTICES.md` (MIT text, ported file list)
- Test: port `view/view.test.ts`, `closing.test.ts`, `evidence.test.ts`, `thread-environment.test.ts` to `zone/*.test.ts`; new `zone/question.test.ts`

**Interfaces:**
- Produces (exported from `zone/schema.ts`): `viewSchema`, `View`, `Item`, `Action` (union **without** `command`), `parseView(input: unknown)`, `describeIssues`, `messageTargets`, `itemThreads`, `fillDraft`, `fillNote`, plus
  - `fieldSchema`: `{ id: string (1-40, [a-z0-9_-]), label: string (1-120), type: "single" | "multi" | "text" | "number" | "date" | "list", options?: string[] (1-12 items, required for single/multi, each 1-80), required?: boolean }`
  - `questionSchema`: `{ fields: Field[] (1-20, unique ids) }`, as optional `question` on `Item`
  - `type Field`, `type Question`.

- [ ] **Step 1: Copy the four upstream test files**, drop cases about `command`/changes, and write `zone/question.test.ts`:
  - `accepts a multi question`: fields `[{id: "do", label: "What to do", type: "multi", options: ["Commit", "Push"]}]` parses.
  - `rejects malformed questions`: unknown type, duplicate ids, 21 fields, `single` with no options, an option of 81 chars — each gives one issue naming the field id; nothing else is reported.
  - `command actions are gone`: a view with `{type: "command", …}` fails to parse.
- [ ] **Step 2: Run** `npx vitest run zone` — expect FAIL (files missing).
- [ ] **Step 3: Port** the files with the header comment, remove the `command` branch and `shellQuote`, add the field and question schemas, write `THIRD_PARTY_NOTICES.md`; adjust imports to TreadChat's tsconfig.
- [ ] **Step 4: Run** `npm run typecheck && npm test` — expect PASS.
- [ ] **Step 5: Commit** `feat(treadchat): zone view schema from Impromptu UI, with question items and without shell commands`.

### Task 4: Answer text for question items (pure)

**Files:**
- Create: `plugins/treadchat/core/zone-answers.ts`
- Test: `plugins/treadchat/core/zone-answers.test.ts`

**Interfaces:**
- Consumes: `Field` shape (structural copy in `core/`, no import from `zone/`).
- Produces: `zoneAnswerLines(title: string, fields: readonly ZoneField[], values: Readonly<Record<string, string | readonly string[] | null>>): string` and `type ZoneField = { id: string; label: string; type: "single" | "multi" | "text" | "number" | "date" | "list" }`.

- [ ] **Step 1: Failing tests**:
  - `one line per answered field`: title `"Publish"`, fields do(multi), note(text); values `{do: ["Commit", "Push"], note: "after tests"}` → `"Publish\n- What to do: Commit, Push\n- Note: after tests"`.
  - `unanswered fields are left out`, `empty multi is left out`, `all empty returns ""`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(treadchat): answer lines for zone questions`.

### Task 5: Port the store; views keep each other's open items

**Files:**
- Create: `plugins/treadchat/zone/store.ts` (from `impromptu-ui/view/store.ts`), `zone/contract.ts` (RPC contract, renamed methods with prefix `zone_`)
- Test: `plugins/treadchat/zone/store.test.ts`

**Interfaces:**
- Produces: `MIGRATIONS`, `createStore(db): Store` with the upstream methods plus `withdrawItem(threadId, viewId, itemId)`, `markAnswered(threadId, viewId, itemId)`, `reopen(threadId, viewId, itemId)`; `ItemState = "open" | "staged" | "done" | "dismissed" | "withdrawn"`; `rpcContract` with methods `zone_list`, `zone_get`, `zone_action`, `zone_dismiss`, `zone_stage`, `zone_unstage`, `zone_answered`, `zone_feedback`.

- [ ] **Step 1: Failing tests** (better-sqlite3 in-memory, as upstream tests do):
  - `store keeps open items of other views`: publish view A (key `a`, 10 items), view B (key `b`, 10 items), then republish B with 5 items → A still has 10 open.
  - `same key replaces only that view`, `done items clear only within their view on republish`.
  - `staged → answered → reopen` transitions; `withdrawn` items are not listed as open.
- [ ] **Step 2: Run** — FAIL. **Step 3: Port** and extend; migrations start at the upstream schema plus one migration for the new states. **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(treadchat): zone store with per-view replacement and answer states`.

### Task 6: The `ask_owner` tool and `bb treadchat` zone commands

**Files:**
- Create: `plugins/treadchat/zone/server.ts` (`registerZone(bb: BbPluginApi): void`)
- Modify: `plugins/treadchat/server.ts` (call `registerZone`; add `ask_owner` to the `configure` tools list next to `check_ui`, `ui_examples`; add CLI subcommands `publish`, `state`, `hide`, `list` to the existing `treadchat` CLI)
- Create: `plugins/treadchat/instructions/tools/ask_owner.md` (tool description)
- Test: `plugins/treadchat/zone/server.test.ts`

**Interfaces:**
- Consumes: Task 3 schema, Task 5 store.
- Produces: agent tool `ask_owner` with input `{ op: "publish", view: View, wait?: boolean } | { op: "withdraw", key: string, itemId?: string } | { op: "state", key?: string }`; publish returns `{ ok: true, viewId, open: number }` or `{ ok: false, issues: string[] }`; state returns items with `state` and, for started threads, `threadId`. With `wait`, the plugin calls `bb.ui.requestInput({ threadId, rendererId: "treadchat-ask", title, payload: <the item>, timeoutMs: 7 days })`; the outcome is `{ answered: true, values }`, `{ answered: false, reason: "dismissed" }` or `{ answered: false, reason: "timeout" }` (see the design, "Blocking questions"); only question items may wait. Events `treadchat-zone-published` and `treadchat-zone-changed` with `{ threadId, viewId }`.

- [ ] **Step 1: Failing tests** with `createFakePluginHost({ pluginId: "makosh-treadchat" })`:
  - `ask_owner is offered with the instructions`: `configure` result `tools` equals `["check_ui", "ui_examples", "ask_owner"]`.
  - `publish then state`, `withdraw an item`, `rejects malformed questions` (Review Focus 5: issues listed, nothing stored).
  - `message buttons send at once`: `zone_action` on a `message` action calls `sdk.threads.send` once with the action text.
  - `wait resolves with the submitted values`: fake host `ui.requestInput` resolves `{ outcome: "submitted", value: { do: ["Commit", "Push"] } }` → result `{ answered: true, values: { do: ["Commit", "Push"] } }`, item answered.
  - `wait on a task row is rejected`.
  - `timeout leaves the item open`: `requestInput` resolves `{ outcome: "cancelled", reason: "timeout" }` → `{ answered: false, reason: "timeout" }`, item open (Review Focus 6).
  - CLI `bb treadchat publish --file` accepts a view file; `bb treadchat state` prints items.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (port `server.ts` publish/state/hide/list and the action handlers from Impromptu, minus `command`). **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(treadchat): ask_owner tool and zone commands`.

### Task 7: Zone UI — banner above the composer and the side panel

**Files:**
- Create: `plugins/treadchat/zone/banner.tsx`, `zone/view-panel.tsx`, `zone/list-panel.tsx`, `zone/review-panel.tsx`, `zone/draft-editor.tsx`, `zone/evidence-block.tsx`, `zone/question-fields.tsx`; port `components/ui/*` that these need and TreadChat lacks
- Create: `plugins/treadchat/zone/ask-interaction.tsx`, registered in `app.tsx` with `app.slots.pendingInteraction({ id: "treadchat-ask", component: AskInteraction })`; it draws question fields with the same components as the panel (`PluginPendingInteractionProps`: `interaction`, `submit(value)`, `cancel()`)
- Modify: `plugins/treadchat/app.tsx` (`app.composer.customize({ id: "zone", scopes: ["thread"], banners: [{ id: "zone", component: ZoneBanner }] })`, `app.slots.threadPanelAction({ id: "zone", title: "Waiting for you", layout: "flush", component: ZonePanel })`)
- Modify: `plugins/treadchat/package.json` dependencies that ported UI needs (check `@danielbachhuber/bb-plugin-component-library`'s license first; MIT/Apache → add and record in notices; otherwise replace its use with TreadChat's own components)
- Test: `plugins/treadchat/zone/banner.test.tsx`, `zone/question-fields.test.tsx`

**Interfaces:**
- Consumes: Task 4 `zoneAnswerLines`, Task 5 RPC, `ui/answerSheet.ts` (`sheetFor(threadId)`), TreadChat input components (`ui/components/form.tsx`, `choose.tsx`).
- Produces: `ZoneBanner`, `ZonePanel`; a question with ≤ 2 fields of type single/multi answers in the banner, others open in the panel.

- [ ] **Step 1: Failing tests**:
  - `banner lists open items newest view first`, `done items sink`.
  - `short question answers in place`: ticking Commit and Push stages `zoneAnswerLines(...)` into the sheet and calls `zone_stage`.
  - `long question opens the panel`: 3 fields → a row that opens the panel.
  - `ask interaction submits values`, `cancel calls cancel`.
  - `no composer, no staging` (Review Focus 4): with no composer for the thread, ticking shows "Open the thread to answer" and stages nothing.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** by porting the Impromptu components and rendering question fields with TreadChat's controls (single → radio list, multi → checkboxes, text/number/date/list → TreadChat inputs). Titles: banner "Waiting for you", panel tab "Waiting for you". **Step 4: Run** — PASS.
- [ ] **Step 5: Browser check** in BB at 1280 and 1600 px, light and dark: banner, a short question, a long question in the panel, a task row, a design film strip, a blocking question (`wait: true`). Save screenshots to `$BB_THREAD_STORAGE/zone-*.png`.
- [ ] **Step 6: Commit** `feat(treadchat): Waiting for you zone above the composer and in the side panel`.

### Task 8: Answer lifecycle — sent, erased, withdrawn

**Files:**
- Modify: `plugins/treadchat/ui/answerSheet.ts` (a zone entry kind with `block = "zone:<viewId>:<itemId>"`), `zone/banner.tsx`
- Test: `plugins/treadchat/zone/lifecycle.test.tsx`

**Interfaces:**
- Consumes: Task 5 `zone_answered`, `zone_unstage`; the sheet's existing sent tracking (`SentAnswer`).

- [ ] **Step 1: Failing tests**:
  - `answered when sent`: after the draft with the block is sent, `zone_answered` is called and the item shows done.
  - `reopens when the block is erased` (Review Focus 3): erase the block from the draft → `zone_unstage`, item open, ticks kept.
  - `withdraw removes a staged answer` (Review Focus 2): agent withdraws or republishes the key → the zone lines leave the draft and the banner shows "The agent withdrew this question".
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(treadchat): zone answers follow the draft: sent, erased, withdrawn`.

### Task 8b: Review under agent replies

**Files:**
- Create: `plugins/treadchat/zone/review-button.tsx` (the button in `app.slots.experimental_messageMetadata({ placement: "actionRow" })` and the panel card), `zone/turn-files.ts` (server side: files changed in a turn from `bb.sdk.threads.events.list` `item/completed`, with previews), `zone/file-preview.ts`; wire in `app.tsx` and `server.ts` (RPC `zone_turn_review`)
- Modify: `plugins/treadchat/THIRD_PARTY_NOTICES.md` (MIT text, ported files, upstream revision = HEAD of `abenjamin765/bb-plugin-a2ui-renderer` at port time, recorded in the file)
- Test: `plugins/treadchat/zone/turn-files.test.ts`, `zone/review-button.test.tsx`

**Interfaces:**
- Consumes: SDK `experimental_messageMetadata`, `bb.sdk.threads.events.list`; the composer send path used by zone action buttons.
- Produces: card = last question/summary (reply text cut to the last paragraph holding a question, else 600 characters), changed files (text preview: first 40 lines; images as pictures; *Open* in BB), *Approve* (sends "Одобряю."), *Request changes* (sends "Нужны правки: <text>", text required), own answer (sent as written). No composer on screen: "Open the thread to answer", nothing sent.
- Ported files carry `// Ported from A2UI Live Cards (MIT, abenjamin765): <path>`. Constraints as in other tasks.

- [ ] **Step 1: Failing tests**: `review lists files changed in that turn` (fake `item/completed` events), `approve sends at once`, `request changes needs text`, `no composer, nothing sent`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (port, adapt). **Step 4: Run** `npm run typecheck && npm test` — PASS. **Step 5: Browser check** at 1280 and 1600 px, light and dark; screenshots `$BB_THREAD_STORAGE/review-*.png`.
- [ ] **Step 6: Commit** `feat(treadchat): Review button under agent replies`.

### Task 9: Skills, docs and catalog text

**Files:**
- Create: `plugins/treadchat/skills/treadchat-zone/SKILL.md` (from `impromptu-ui/skills/impromptu-ui/SKILL.md` and `refine-impromptu-ui/SKILL.md`, commands renamed to `bb treadchat …`, change-card and `command` guidance removed)
- Modify: `plugins/treadchat/package.json` (version `0.6.0`; `bb.description` "Agents answer with UI inline in chat and ask you in one place above the composer."; skills declaration as Impromptu declares it), `PLUGIN_OVERVIEW.md`, `README.md` (top section), `CHANGELOG.md` (`## [0.6.0] - <date>`), `LOCAL_FORK.md` (Impromptu UI absorbed, its upstream and revision), `THIRD_PARTY_NOTICES.md`
- Modify: repository `marketplace.json` entry `makosh-treadchat` description = `bb.description`

- [ ] **Step 1: Run** `node ../../scripts/check-manifests.mjs` after the edits — expect `manifests ok`.
- [ ] **Step 2: Run** `npm run typecheck && npm test && npm run build` — PASS.
- [ ] **Step 3: Commit** `docs(treadchat): zone skill, overview, changelog 0.6.0, notices`.

### Task 10: Remove Impromptu UI from the repository

**Files:**
- Delete: `plugins/impromptu-ui/`
- Modify: `marketplace.json`, `.bb/plugins.json`, `subtrees.json`, `README.md`, `README.ru.md`, `site/catalog.json` (only the `impromptu-ui` entries), `docs/independent-bb-plugins.md` if it lists it

- [ ] **Step 1: Remove** the directory and entries; `git grep -n "impromptu-ui"` outside `plugins/treadchat` and historical docs returns nothing.
- [ ] **Step 2: Run** from the root `node scripts/check-manifests.mjs`, `node scripts/check-subtrees.mjs`, `node --test scripts/*.test.mjs` — all pass.
- [ ] **Step 3: Commit** `chore(marketplace): remove Impromptu UI, absorbed into Makosh TreadChat`.

### Task 11: Final review and handoff (no publishing)

- [ ] **Step 1:** Whole-branch review on `claude-fable-5-2` against the spec and the Review Focus; fix findings in new commits.
- [ ] **Step 2:** Report to the main thread: commits, checks with outputs, screenshots, what was not checked. Pushing, `bb plugin update makosh-treadchat` and `bb plugin remove impromptu-ui` wait for the owner.
