Makosh Taskboard combines local tasks, Jira Cloud and Server/Data Center
issues, development threads and time tracking.

## Assigned-task List

List is the default and the only general view across Jira projects. Fetch loads
all issues assigned to the authenticated user, paging through the full result.
No project or JQL is required at connection time; older scopes are ignored.
Search and filters cover project, origin, status and labels. Reassigned issues
are hidden after refresh; cached records, development runs and time history
remain intact. Jira descriptions and titles are read-only. Fetch also reads
priority, due date, parent, subtask and link counts, estimates and fix
versions, shown in task details and returned by `tasks_list`. Parent is Jira's
parent field: on Server/Data Center it covers subtasks, not Epic Link.

## Jira project Kanban

Board offers only projects with tasks assigned to you after the latest Fetch.
Select a project and a real Kanban board when several
exist. Names, order, status-ID mappings and WIP limits come from the board's
actual Jira configuration. Several statuses may share one column; Taskboard
never adds synthetic or other-project columns to this view.

Issues come from the selected board and project, teammates' tasks included, and
stay out of the assigned-task List. Unmapped/backlog statuses add no columns.
Drag a card or pick a column, then choose an available Jira transition.

## Local tasks and connections

Local tasks support create, edit, move and confirmed delete. Local boards keep
editable columns and List/Kanban. Narrow panels show task details as
a full-width overlay; cards support keyboard access.

Cloud connects with email and API token; Server/Data Center with a personal
access token and an HTTPS URL, context path included. Connections support add,
edit, test, fetch and delete. Credentials are encrypted on the server and never
returned to the frontend. Deleting a connection keeps its cached tasks.

Deleting a Jira task removes only its local copy.

## Development workflow

Take into work chooses a BB project and start/completion statuses. Taskboard
creates an owned worktree with an issue-key branch, opens an agent thread and
persists its association. Completion uses the thread-scoped finish_work tool or
the Complete action. Idle or failed turns never complete a task.

Explicit completion transitions the issue and opens an editable draft of the
thread's real working time (intervals when the agent was active; waiting for
you is not counted). Runs with no recorded activity fall back to elapsed time.
Time is submitted only on Confirm; ambiguous results keep recovery state, never
blind resubmission.

## Direct time tracking and agent access

Log time on any task takes seconds and a comment, with no run or status change.
Confirm writes to Jira or local storage. Worklog history shows entries recorded
through Taskboard, not pre-existing Jira entries.
Failed and unknown results retain owner recovery controls.

Agents have boards_list, tasks_list, worklog_prepare, worklogs_list,
time_entries_by_task and worklog_request_submit: a BB form shows you the exact
entry and only your approval sends it. Entries from agents and runs go only
through that form; Confirm sends only entries you typed.

`jira_issue` reads a Jira task's parent, subtasks, links, attachment metadata
and 20 newest comments; read-only, marked untrusted.

`task_create`, `task_update` and `task_move` (column by id or name) record work
such as a found bug on a local board. Jira boards and tasks are refused.

Type `@` in the composer to mention a task by title or Jira key; the agent gets
its key, status, board, labels and description, marked untrusted.

Task details read Jira comments when opened. An agent proposes one with
`jira_comment_propose`; a BB form shows the exact text and only your approval
sends it, once. The panel lists events (hash, length, no text; not who answered).
A doubtful result is marked for you, never resent.
