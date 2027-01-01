# Makosh Taskboard

A focused task board for [BB](https://github.com/get-bb/bb): persistent local
tasks plus Jira Cloud and Jira Server/Data Center issues, in one List and
Kanban view.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/taskboard) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace).

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install makosh-taskboard@mesteriis
```

## What it does

- **Local task CRUD** — create, edit, move and delete tasks that persist in the
  plugin's SQLite database on the BB server.
- **Jira Cloud and Server/Data Center** — connect either edition. Cloud uses
  account email + API token over the v3 REST API (`/rest/api/3/search/jql`
  with `nextPageToken` pagination). Server/Data Center uses a personal access
  token over the v2 REST API (`/rest/api/2/search` with `startAt` pagination)
  and a configurable HTTPS URL that keeps its context path (for example
  `https://jira.example.com/jira`).
- **List and Kanban** — ordered columns, drag-and-drop and a keyboard-accessible
  status menu, and a details panel that becomes a full overlay on narrow
  panels.
- **Fetch issues** — fetches all issues assigned to the authenticated user
  across Jira projects, without selecting a project or entering JQL. All pages
  are loaded, including results beyond 200 issues. List groups tasks
  by project key and offers a project filter. Previous connection scopes are
  ignored. Reassigned issues are hidden on refresh while their cached records,
  development runs and time history remain intact. Local tasks stay separate.
- **Transitions** — move a Jira task through its real workflow. A transition
  Jira rejects rolls back the optimistic move.
  For a move requested through `jira_transition_propose`, pass `resolutionId`
  when the workflow requires a resolution. The form shows the Jira option and
  its ID. A changed or unavailable option invalidates the approval.
- **Connections** — add, edit, test and delete connections. Credentials are
  write-only and never returned to the frontend.

## Architecture

The plugin follows `docs/architecture.md` at the repository root:

- `src/core` — domain types, ports and application logic; imports only `zod`
  and itself. The Jira REST client lives here and runs over `fetch`.
- `src/ui` — React components that take data and callbacks through props.
- `src/adapters/bb` — SQLite storage and AES-256-GCM credential storage.
- `server.ts` / `app.tsx` — BB entry points.

`tests/architecture.test.ts` enforces those import boundaries.

## Security

- Credentials (API token / PAT) are sealed with AES-256-GCM under a plugin
  vault key (a secret setting) and are never sent to the UI.
- Only HTTPS URLs are accepted.
- Every Jira request uses `redirect: error`, so the Authorization header is
  never forwarded to a redirect target.
- HTTP errors are sanitized to fixed text; no response body, URL path or header
  value is embedded in an error.

## Development

```sh
cd plugins/taskboard
npm install
npm run check   # typecheck + tests
npm run build   # bb plugin build
```

## Standalone browser demo (development)

The demo mounts the real `src/ui` against a synthetic in-memory API built on the
real core — no BB install, no credentials, no network.

```sh
cd plugins/taskboard
npm install
npm run build       # produces dist/app.css, which the demo reuses
npm run demo:build  # produces demo/demo.js
python3 -m http.server 4173
```

Open `http://localhost:4173/demo/`. It seeds a local "Product" board and a demo
Jira Cloud connection with three imported issues plus one local task on the
same board. Try the board selector, List/Board toggle, search and filters, a
task's details and Jira transitions, Board settings, and the connection
manager's Fetch/Test. Resize the window to check the narrow-panel overlay and
the dialog focus flow.

## Take into work

From a task's details, **Take into work** chooses an existing BB project plus a
start status and a completion target. Taskboard creates a worktree/branch and
a new agent thread with the task context (the project's existing provider and
model are kept), then opens that thread. The association is persisted in the
plugin database.

Completion is explicit: the agent calls the scoped `finish_work` tool (or you
press **Complete** in details). The task transitions to the completion target,
and an editable time-entry dialog opens with the elapsed duration prefilled.
**Confirm** submits a Jira worklog (Cloud or Server) or stores a local worklog
for local tasks; **Later** keeps the pending draft. Time is never auto-submitted,
and retries never duplicate threads, transitions or worklogs.

## License

[MIT](./LICENSE), adapted from the MIT-licensed Taskboard plugin by Mateo
Cerquetella (upstream commit 0ae0d539b3a46c1ffb158e119a7e3c23060f9a5b); see
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## Direct time tracking and agent access

Open any task and choose **Log time** to enter duration in seconds and a comment,
then Confirm. This works independently of development runs and does not move the
task. Jira tasks submit a Cloud/Server worklog; local tasks store time locally.
**Refresh worklog history** shows entries recorded through Taskboard (it does not
import pre-existing Jira worklogs). Failed/unknown submissions use the same safe
retry and owner-reconciliation controls as completion time entries.

Agents have `boards_list`, `tasks_list`, `worklog_prepare`, `worklogs_list`,
`time_entries_by_task` and `worklog_request_submit`. Prepare requires a stable
unique `entryId`; reuse it on retries and inspect uncertain results instead of
creating another entry. Preparing writes a draft; `worklog_request_submit` opens
a BB approval form in the agent's thread with the exact duration and comment,
and only the owner's approval (bound to the entry and its content hash, accepted
once) sends it. Entries made by an agent or a development run go only through
that form; the panel's Confirm sends only entries typed by hand, by id. Every
send is journaled (hash and length). A local agent with shell access could still
answer the form or create-and-confirm a "manual" entry itself: that is a rule
for the agent to keep, not something the plugin can enforce.

To log past work, include `startedAtIso` in `worklog_prepare`, for example
`2025-11-03T09:30:00+01:00`. The start must include a UTC offset or Z and
cannot be in the future. The form displays the supplied local time and offset.
An entry without this field keeps its original start rule (run or draft creation).
The start is immutable and included in the approval.

To review several dated Jira drafts together, pass the first `entryId` and the
remaining `additionalEntryIds` to `worklog_request_submit`. Each draft must be
pending, prepared by this thread, and on the same connection. The owner sees
up to 50 entries in order and the total. Split forms over 64 KiB. Editing any
row before approval invalidates the whole review. Jira receives individual
requests in order. A failure, cancellation or changed row stops further sends.
Inspect `time_entries_by_task` and Jira before retrying any remaining entries.

The read-only `jira_worklogs_list` RPC verifies worklogs on the connected Jira issue directly (including records created outside Taskboard).

## Jira Kanban

List is the default and the only cross-project view of assigned tasks. Jira
Kanban requires selecting a project with assigned tasks (from the last Fetch) and a real Kanban board. It
loads the board's configured columns in their Jira order, maps issues by status
ID (several statuses may share a column), and shows WIP limits. Board tasks use
the board filter plus the selected project, including teammates' tasks.
Unmapped/backlog statuses are reported without inventing extra columns.
Moving a card offers valid Jira transitions to the destination column's statuses.
Local boards retain their own editable Kanban columns.

Kanban project choices exclude projects represented only by cached teammates’ tasks. Host RPC wrapper changes and opening task details do not trigger a remote board reload.

In chat, ask «покажи задачи» to display a collapsed Taskboard card. Expand it to
load the board, then select a task to read its details. Reopening refreshes it.
