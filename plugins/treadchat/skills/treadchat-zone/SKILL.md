---
name: treadchat-zone
description: Use when `bb treadchat` is available and either a skill or task produces a list of results the owner will act on one by one (findings, issues to triage, PRs to merge, drafts to post), or you are proposing two or more visual directions for a UI, to show screenshots of each with the original first for the owner to pick from and comment on. Shows them in the "Waiting for you" zone above the thread's composer instead of in chat. For a single question, use the ask_owner tool directly.
---
<!-- Adapted from Impromptu UI (MIT, Daniel Bachhuber): skills/impromptu-ui/SKILL.md -->

# TreadChat zone

## Overview

The "Waiting for you" zone is the one place above this thread's composer where everything that waits for the owner lives. `bb treadchat publish` puts a view there from a file: one row per item with its number, title, first two badges, and the first line of its summary. By default nothing runs from the list: clicking a row opens the item in the side panel, with its full summary, details, and every button. A view with `"layout": "list"` shows whole in the side panel instead (see "A list in the side panel" below). The panel does not open by itself. The owner acts from the zone instead of typing replies. Use it when there are several items with a decision on each.

For one question or one decision, do not write a file: use the `ask_owner` tool (see "One question, or one you must wait for"). For a plain answer, chat is still right.

## Is it available?

```bash
bb treadchat help >/dev/null 2>&1 && echo available
```

If it is not available, present the results in chat as you would have.

## Publish

Write the view to a file and publish it from this thread:

```bash
bb treadchat publish --file /tmp/<name>/view.json [--key <name>]
```

The list appears above the composer by itself, so put the item that most needs a decision first. Publishing again with the same key (default `default`) replaces the view and keeps what the owner already did to each item, matched by item `id`, as long as the item still asks the same thing. If you change an item's `title`, its `question` or its `actions`, it is a new question: it opens again, and an answer staged for the old one leaves the owner's draft (use a new `id` when you mean a different question). Changing only the summary, details, badges or draft keeps the owner's answer. Keep an item in the file after the owner has acted on it: its done state and result banner show only while the item is still in the view, and dropping it makes a handled item vanish instead of reading as done. Use a different key for a second, separate view in the same thread; both show above the composer, and publishing one never hides the open items of another. A validation error names the field to fix.

After publishing, say in chat how many items there are and that they are waiting above the composer. Do not repeat the list in chat.

## One question, or one you must wait for

The `ask_owner` tool publishes the same views without a file: `op: "publish"` with the view, `op: "withdraw"` for one item (`itemId`) or the whole view, `op: "state"` to read what is open, answered, dismissed or removed. A bad view comes back as `{ ok: false, issues }` and nothing is stored.

An item with a `question` is a form of fields the owner fills in, in place of buttons:

```json
{
  "title": "Release 2.4",
  "sections": [{ "items": [{
    "id": "scope",
    "title": "What goes into 2.4?",
    "question": { "fields": [
      { "id": "areas", "label": "Areas to include", "type": "multi", "options": ["API", "CLI", "Docs"], "required": true },
      { "id": "freeze", "label": "Code freeze", "type": "date" }
    ] }
  }] }]
}
```

- A field has an `id` (1 to 40 of a-z, 0-9, `_`, `-`), a `label`, and a `type`: `single`, `multi`, `text`, `number`, `date`, or `list`. `single` and `multi` need `options` (1 to 12). `required: true` blocks the answer until the field is filled. Options that can combine are `multi` (checkboxes); mutually exclusive ones are `single`. There are no answer buttons.
- A short question (one or two fields, all `single` or `multi`) is answered in its row; any other question (more fields, or a text, number, date or list field) opens in the side panel. The answers are staged into the owner's composer draft as one answers block, beside anything they typed; they reach you when the owner sends. A question item cannot be in a `list` layout.
- Do not wait by default: publish, say in chat that the question is waiting above the input, and carry on with what does not depend on it.
- Set `wait: true` only when you cannot continue without the answer (approving a plan, permission to publish, push, delete or spend), and only on a view that holds exactly one question item. You are told it waits; the owner answers in place of the composer, and the result reaches you later as `{ answered: true, values }` or `{ answered: false, reason }`. A wait publish without a `key` uses `wait-<itemId>`, so it does not replace your items under `default`. Reasons: `dismissed` (the owner cancelled the form, or took the item out of the zone with "Убрать вопрос": its state is then `removed`; publishing the same question again does not bring it back, you get `dismissed` at once, and a changed question opens again; if the owner takes the removal back with "Вернуть", the question is open in the zone as an ordinary one, but your wait is over), `timeout` (7 days), `thread-stopped`, `plugin-disposed`, `server-restarted` (these three leave the item open in the zone as an ordinary question), `withdrawn`, `replaced`, `answered-in-zone` (the owner answered it in the zone's list instead of the form), `thread-deleted`, `request-aborted`.

## The view file

```json
{
  "title": "Triage: acme/widgets milestone 4.2",
  "summary": "Markdown shown above the cards.",
  "sections": [
    {
      "title": "Ready to close",
      "items": [
        {
          "id": "issue-101",
          "title": "#101 Export widgets as CSV",
          "url": "https://github.com/acme/widgets/issues/101",
          "badges": [{ "label": "Done", "tone": "success" }],
          "summary": "Markdown, always shown.",
          "details": "Markdown, shown under the summary.",
          "draft": "This is done. #140 added Export.",
          "draftLabel": "Comment to post",
          "actions": [
            { "type": "message", "label": "Post and close", "text": "Post this comment on #101, then close it:\n\n{draft}", "primary": true },
            { "type": "message", "label": "Post", "text": "Post this comment on #101 and leave it open:\n\n{draft}" },
            { "type": "thread", "label": "Fix in a new thread", "project": "widgets", "title": "Fix #101", "prompt": "..." },
            { "type": "link", "label": "Open #101", "url": "https://github.com/acme/widgets/issues/101" }
          ]
        }
      ]
    }
  ]
}
```

- Rows above the composer are numbered in the order you publish them, so do not number titles yourself. Set `"numbered": false` on the view when the order means nothing.
- Sections are optional. A section's `title` shows as a heading over its rows, with open items first within it, so group by what the owner decides in order, such as "Fix before merge" and "Worth considering". Leave every title empty for one plain list.
- `id` is unique in the view and stable across republishing: `issue-101`, `finding-3`.
- `url` is what the item is about on the web (the issue, the PR, the review comment's `html_url`). The opened item's title links to it, so set it whenever there is one; a separate `link` button for the same page is then unnecessary. Only http and https URLs are accepted.
- `tone` is `neutral` (default), `info`, `success`, `warning`, or `danger`.
- At most 6 actions per item. `primary: true` makes a button stand out; use it for the likely choice.
- `draft` is text the owner can edit before it is sent: a comment to post, the task for a new thread. It is markdown: the opened item shows it once, rendered, under `draftLabel`, with a Raw toggle to edit the source. A `message` or `thread` button puts `{draft}` in its `text` or `prompt` where the draft goes, so several buttons ("Post and close" and "Post") share one draft, and each sends its own instruction with the draft as the owner left it. Do not repeat the draft in `summary` or `details`.
- On a card, for a short answer or a value of the owner's own, set `"draftFormat": "text"`: the draft becomes a one-line field, with no preview or Raw toggle, instead of the markdown editor. Keep the markdown editor for anything longer than a line. A `text` draft on a card can start empty (`"draft": ""` or left out), may have a `draftPlaceholder`, and needs at least one `message` or `thread` button that uses `{draft}`. Enter presses one of those (the `primary` one, if any), never another button:

  ```json
  {
    "id": "apples",
    "title": "Apples",
    "summary": "Last three orders were Fuji x8.",
    "draftFormat": "text",
    "draftLabel": "Something else",
    "draftPlaceholder": "Fuji x12, or another product",
    "actions": [
      { "type": "message", "label": "Fuji x8", "text": "Add Fuji x8 for Apples", "primary": true },
      { "type": "message", "label": "Honeycrisp x5", "text": "Add Honeycrisp x5 for Apples" },
      { "type": "message", "label": "Use this", "text": "For Apples, add this instead: {draft}" }
    ]
  }
  ```
- The row above the composer shows only the title, two badges, and the first line of `summary`. Make the first line the gist, and mark the likely choice `primary` so it stands out in the opened item. Put evidence and drafts further down the summary or in `details`.

| Action | What the button does |
|---|---|
| `message` | Sends `text` to this thread at once, as if the owner typed it, or to the thread named by `threadId` (see "An item in its own thread"). Use it when the work needs your judgment or context: posting a drafted comment, revising something. Write `text` so it names the item, because you will read it later with no other context. |
| `thread` | Starts a new thread in `project` (a name from `bb project list`, or `personal`) with `prompt` and `title`. The prompt must stand alone. Add `baseBranch` when the work belongs on a branch other than the project's default (see below). |
| `link` | Opens `url`. |

There is no button that runs a shell command: the work is yours. A `message` button hands the decision back to you, and you do it with your own permissions.

An item with `variations` is a visual review instead: see below.

A `thread` button with `baseBranch` starts its thread in a new worktree cut from that ref, after fetching it, and diffs the thread against it from the first turn. Use it whenever the new thread will open a pull request whose base is not the default branch. Give a remote branch, `origin/<PR head branch>`, not a local one, which may be behind:

```json
{
  "type": "thread",
  "label": "Fix in a PR against this PR",
  "project": "widgets",
  "title": "Fix #101's retry loop",
  "baseBranch": "origin/retry-on-timeout",
  "prompt": "acme/widgets#101 retries forever when the server times out. Make a branch off retry-on-timeout, fix it there, and open a PR whose base is retry-on-timeout."
}
```

Every card can be removed by the owner ("Убрать"): the card leaves the zone for good, a staged answer for it leaves the draft, and `state` reads it as `removed`. Do not publish it again unchanged; ask something new or go on without it. Once one of a card's buttons goes through, the card is done and its other buttons are disabled (links stay usable), so each card should be one decision: offer "Post and close" and "Post" as alternatives, not "Post comment" then "Close issue" as steps. Label each button with only what it does: "Post" already means the issue stays open, so leave off "and keep open", and leave off prefixes like "Instead:". A button with `"repeat": true` leaves the card open after it goes through, for a step the owner may take again, such as "Regenerate".

Buttons send at once, so you can work while the owner handles the next row. Only answers to `question` fields are staged into the composer draft and sent with the owner's own message.

## A closing step

When the items lead up to one last decision that depends on them, such as a code review's verdict after its findings, make that decision the closing step rather than the first card. Give it `"closing": true`:

```json
{
  "id": "verdict",
  "title": "Submit as Request changes",
  "closing": true,
  "summary": "Request changes for the paging bug; the other two are not blocking. So far: {tally}.",
  "actions": [
    { "type": "message", "label": "Submit as Request changes", "text": "Submit my pending review on acme/widgets#431 as Request changes. Findings: {tally}.", "primary": true },
    { "type": "message", "label": "Submit as Comment", "text": "Submit my pending review on acme/widgets#431 as a comment. Findings: {tally}." }
  ]
}
```

- It shows under the rows as a "Then" line instead of a row, and the count leaves it out. Its buttons wait until every other item is done or dismissed: opened early, it says how many items are still open. Put it in a section of its own at the end, so it reads last in the file too.
- `{tally}` in its summary or in a `message` or `thread` button's text becomes what was done with the other items, such as "2 Attach as draft comment, 1 dismissed". Recommend the verdict in the summary, and let the owner change it once they have been through the items.
- A view has at most one closing step, and it needs the "cards" layout.

## Code review findings

When the items are a pull request review's findings, lay the view out so the owner reads them before deciding the review:

- One item per finding, grouped into sections by how much it matters: "Fix before merge", then "Worth considering". Leave out a section with nothing in it.
- Open each finding's summary with what goes wrong for the user or the system ("Every archived widget comes back on the next sync"), then the code that causes it. Names of functions and variables after the consequence, not before.
- Quote the lines the finding is about, with the file and line, in `details`. A suggested fix goes in `details` too, under its own heading, never mixed into the quoted code. The zone has no diff block.
- A `thread` button that fixes a finding in a new pull request against the one under review gets `"baseBranch": "origin/<PR head branch>"`, so the new thread's diff shows only its own fix.
- Make the verdict (approve, comment, or request changes) the closing step, in a section of its own at the end, with your recommendation in its summary and `{tally}` in its buttons' text. Offer the other verdicts as its other buttons.

## Show the evidence behind proposed text

When an item proposes text whose claims come from sources, such as a grant section citing release notes, a resume line drawn from a list of accomplishments, or a review finding based on certain lines, give it `evidence`: one entry per claim, with the verbatim quotes that back it. Do not put sources or doubts about a claim in `details`.

```json
{
  "id": "need",
  "draft": "Two volunteers maintain acme/widgets in their evenings. Its release queue is four months behind.",
  "evidence": [
    { "id": "volunteers", "claim": "Two volunteers maintain acme/widgets in their evenings.", "support": "full",
      "sources": [{ "quote": "octocat and hubber review every pull request, both outside their day jobs.", "source": "maintainers.md > Who we are" }] },
    { "id": "release-queue", "claim": "Its release queue is four months behind", "support": "partial",
      "note": "The notes date the wait from June, three months ago, not four.",
      "sources": [{ "quote": "The 4.0 release has waited on two security reports since June.", "source": "release-notes.md > 4.0", "url": "https://github.com/acme/widgets/releases" }] }
  ]
}
```

- `claim` is copied exactly from the item's `draft`; `publish` refuses one it cannot find. Keep it to the words the sources back, within one line, and list claims in the order they appear.
- `support` is `full`, `partial`, or `none`. Be honest: a claim the sources only partly back is `partial`, and one with no source is `none`, with `sources` left empty.
- Each source is a verbatim `quote`, `source` naming where it is from (the file and heading, the page), and a `url` when it has one.
- `note` is a doubt about the claim, such as a source that disagrees or a fact that may be out of date. It shows beside the claim.
- The claims are underlined and numbered in the text, and the Evidence card lists each with its quotes. A claim the owner edits away moves to the bottom of the card with its quotes; when you publish the next round, drop or rewrite the evidence to match the new text.
- Evidence needs the "cards" layout.

## Work in rounds

When each item is a piece of work that goes back and forth, such as sections of a document you draft, the owner pushes back on, and you revise, give each item a `status` and a `history`:

```json
{
  "id": "need",
  "title": "Need",
  "status": { "label": "In progress", "tone": "warning" },
  "summary": "Round 2 leads with who maintains acme/widgets.",
  "history": [
    { "text": "Round 1: opened with the download counts.", "at": "2026-03-12T09:42:00Z" },
    { "who": "user", "text": "Lead with who maintains it, not downloads.", "at": "2026-03-12T09:48:00Z" },
    { "text": "Round 2: leads with the two volunteer maintainers.", "at": "2026-03-12T09:51:00Z" }
  ],
  "draft": "Two volunteers maintain acme/widgets in their evenings. ...",
  "draftLabel": "Proposed text",
  "note": { "placeholder": "What to change for the next round" },
  "actions": [
    { "type": "message", "label": "Accept", "text": "Accept Need as below:\n\n{draft}", "primary": true },
    { "type": "message", "label": "Revise", "text": "Revise Need. {note}\n\n{draft}" }
  ]
}
```

- An item with a `status` is finished only when you say so: republish it with `"complete": true` inside its `status`, as in `"status": { "label": "Added", "tone": "success", "complete": true }`. Its buttons stay usable until then, so the owner can revise it as many times as it takes. Mark it complete when the work is really done, not when Accept is pressed; if it does not fit yet, say why in the label, such as `"40 words over"`.
- `label` is what shows, `tone` colors it, and `complete` defaults to false. Once any item has a status, the header counts what is complete ("1 of 4 complete") instead of what is open.
- `history` is the back and forth, oldest first, shown under the summary. Add an entry for each round you propose and each push-back the owner gives (`"who": "user"`). `at` is an ISO time, shown as a time of day, or a short label shown as written.
- For the owner's push-back, give the item a `note` field and put `{note}` in the Revise button's `text`. A one-line field shows beside the buttons. An empty note sends nothing where `{note}` is, and `state` reads a sent note back. A note needs a card with a markdown draft or none.
- Each round, publish the item again under the same `id` with the new `draft`: the card starts over with it, replacing any edit the owner sent with the last round.

### An item in its own thread

When you start a thread for each item to work on with the owner, such as one per section of a document, give the item `"thread"` with that thread's id, and give the buttons that belong there, such as Revise, the same `threadId`:

```json
{
  "id": "need",
  "title": "Need",
  "thread": "thr_need01",
  "note": { "placeholder": "What to change for the next round" },
  "actions": [
    { "type": "message", "label": "Accept", "text": "Accept Need as below:\n\n{draft}", "primary": true },
    { "type": "message", "label": "Revise", "text": "Revise Need. {note}\n\n{draft}", "threadId": "thr_need01" }
  ]
}
```

- The item then shows in that thread's zone too, as the same card from your view, so both threads agree. That thread sees only its own items. Buttons without `threadId`, like Accept here, still come to you.
- In your thread, the item's row opens its thread instead of the side panel.
- `publish` refuses an id that is not a bb thread. A button sending to a thread archived since fails on the card with a note to unarchive it.
- Only you publish the view. The item's thread cannot, so when it finishes a round it must hand the new text back to you, such as with `bb thread tell <your thread id>`, and you publish the next round. Tell it so in its first prompt. From its own thread, `bb treadchat state` reads the item back, with the note the owner sent.

## Budgets, supporting notes, and a map

For work that has to fit, such as sections of a two-page document or a word-limited form, three more fields help:

```json
{
  "map": { "pages": [{ "label": "Page 1", "columns": [["summary", "need"]] }, { "label": "Page 2", "columns": [["approach", "team"]] }] },
  "sections": [{ "items": [{
    "id": "need",
    "meter": { "value": 180, "max": 200, "unit": "words" },
    "related": {
      "title": "From the release notes",
      "detail": "Ranked by the fund's criteria",
      "entries": [
        { "id": "security-queue", "text": "The 4.0 release has waited on two security reports since June.", "detail": "Matches: maintenance is at risk",
          "action": { "type": "link", "label": "Open", "url": "https://github.com/acme/widgets/releases" } },
        { "id": "dependents", "text": "1,400 public projects depend on acme/widgets.", "badge": { "label": "Used", "tone": "success" } }
      ]
    }
  }] }]
}
```

- `meter` is how much of its budget an item uses. It shows as a bar with its numbers, red once `value` passes `max`. Keep it current each round, from the real count, not an estimate.
- `related` is supporting material shown in its own card under the item: notes to draw from, ranked best first. Each entry has `text`, an optional `detail` line, an optional `badge` such as "Used", and at most one button, which can only be a `link`. A `message` or `thread` button on an entry is refused. To bring an entry into the work, add it to the item's draft yourself in the next round.
- `map` on the view lays the items out as the pages they fill: each page is one to three columns of item ids, top to bottom. A block's height comes from its item's `meter.max`, its fill from `meter.value`. Clicking a block opens its item. Every id must be an item in the view, once. It needs the "cards" layout.

## A list in the side panel

When each item is a quick yes or no that needs no reading, such as suggestions to add to a list, give the view `"layout": "list"`. The whole view then shows in the side panel as one list:

```json
{
  "title": "Grocery staples",
  "summary": "Due staples that are not on the Groceries list yet.",
  "layout": "list",
  "dismissLabel": "Skip",
  "sections": [
    {
      "items": [
        {
          "id": "oat-milk",
          "title": "Oat milk",
          "summary": "Last bought Mar 5",
          "draft": "Oat milk",
          "draftLabel": "Task to add",
          "actions": [
            { "type": "message", "label": "Add", "doneLabel": "Just added", "text": "Add {draft} to the Groceries list.", "primary": true }
          ]
        }
      ]
    },
    {
      "items": [
        { "id": "task-eggs", "title": "Eggs (dozen)", "url": "https://app.todoist.com/app/task/eggs-1001" },
        { "id": "task-bread", "title": "Sourdough bread", "url": "https://app.todoist.com/app/task/bread-1002" }
      ]
    }
  ]
}
```

- Items with actions are the decisions. They sit at the top as rows showing the title, badges, and the first line of `summary`, with their buttons and "Убрать" on the right.
- Items with no actions are the list as it stands: plain rows with the title (linked to `url`) and badges. They are left out of the open count, and `state` prints them as `[listed]`.
- An item with a `draft` shows it in place of its title, in a text field the owner can edit before pressing a button; Enter presses the primary one. `draftLabel` names the field for screen readers. `state` shows an edited name as `edited to "<text>"`.
- Once a button goes through, its row moves into the list, tagged with the button's `doneLabel` (such as "Just added"), or its `label` when there is no `doneLabel`. A removed row is gone from the list; the owner can take the removal back for 5 seconds.
- `dismissLabel` is read from old views and no longer shown: the owner has one action, "Убрать".
- Each `message` button starts a turn in this thread, so keep a list for decisions that are worth one.
- Section titles are not shown, so group items only by whether they have actions. An item has at most 3 actions besides removing, and a list view cannot hold a visual review, a question, a closing step, evidence, a thread, or a map.

## Visual review

When you would otherwise describe how a piece of UI could look, show it instead: two or more directions ("how might we improve this?"), or a single change you propose. An item that proposes a change to what the owner sees gets screenshots of the screen as it is and with the change, however small the change. Give an item `variations` in place of `actions`, or alongside a link:

```json
{
  "id": "review-rows-1",
  "title": "Task rows: 2 directions",
  "summary": "What reads as wrong now, in a sentence.",
  "variations": [
    { "label": "Original", "description": "As it is now.", "image": "/tmp/review/original.png" },
    { "label": "A. Sections", "description": "Overdue / Today headings, grey icons.", "image": "/tmp/review/a.png" },
    { "label": "B. Dates right", "description": "Sections, plus a short date on the right.", "image": "/tmp/review/b.png" }
  ]
}
```

- The first variation is always the original, as it is now. Then 1 to 5 alternatives, labelled with a letter and a few words.
- Each variation is a different design, because the owner picks one of them. To show one design in several states (another tab selected, a filter on, a menu open), put the states side by side in that design's one image, and say in its description what each shows. Never make the states separate variations. A round with one direction left is the original and that direction, two variations.
- Take every image the same way: the same story or screen, the same data, width, and crop, so only the design differs. Build each alternative as a story or behind a flag and screenshot it; do not draw mockups by hand. PNG, JPEG, WebP, or GIF, up to 8 MB each.
- Capture the element itself (Playwright's `locator.screenshot()`) rather than cropping a full-page capture afterwards. If you must crop, use `magick in.png -crop <w>x<h>+0+0 +repage out.png`, not `sips`, which does not pin the crop to the top-left. Read each image back before publishing to check nothing is cut off.
- `publish` copies the images, so moving or deleting the files afterwards is fine.
- Two variations, the original and one alternative, show as **Before and After** instead of a film strip: one image at a time in the same place, flipped with tabs or the arrow keys, an optional note, and **Build it** or **Send note only**. You receive `Before and after feedback on "<title>":`, then `Decision: **build it**` or `Decision: not yet`, and the note. Use this for each suggestion in a list of proposed changes: one item per change, each with its own before and after.
- With more variations, the owner picks one (or none), notes on any, and presses Send feedback. You receive one message: `Visual review feedback on "<title>":`, the pick, and each note. Build what it says, then publish the next round as a new item with a new `id` (`review-rows-2`) if another round is needed. A sent review cannot be sent again.

## Read back what the owner did

```bash
bb treadchat state [--key <name>]
```

Prints each item as `[open|done|dismissed|removed] <id> <title>` (`dismissed` only on records from before removal existed), then its status as `{In progress}` if it has one, with the last action and its result (and `sent to <thread id>` when it went to another thread), or with the `dismissLabel` it was dismissed under, such as `(Skip)`. An item with no actions in a list view prints as `[listed]`. Check it before a follow-up that depends on the owner's choices. The `ask_owner` tool's `op: "state"` returns less: per view its key, id and title, and per item its id, title, state and thread id (no last action, result or status). A staged answer is read from the owner's next message once they send it.

## Take a view down

```bash
bb treadchat hide [--key <name>]
```

Hides the view from above this thread's composer. Run it when a view's items are settled or a later round replaces it under a different key, rather than asking the owner to dismiss it. The view and what the owner did to it stay readable with `state`, and the next `publish` under the same key shows it again. `bb treadchat list` lists this thread's views with their keys and which are hidden.

## The Review button

Under every agent reply there is a Review button. It opens a card in the side panel with the reply's last question or summary and the files the turn changed, each with a short preview and an Open button, then Approve, Request changes (with text) and a field for the owner's own answer. These buttons send at once. You do not publish this card; it is built from the turn. It reads at most three files, so name the files that matter in your reply. When you finish a turn with a question for the owner, still publish it through `ask_owner`: the Review card quotes your reply but is not a place for you to ask.

## When it falls short

If the owner says a view should have appeared and did not, or that one could not do what the work needed, use the `refine-treadchat-zone` skill. It works out what went wrong with the owner and files an anonymized issue with the improvement.
