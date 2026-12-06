Makosh Taskboard combines local tasks, Jira Cloud and Server/Data Center
issues, development threads and time tracking.

## Assigned-task List

List is the default view across Jira projects. Fetch loads
all issues assigned to the authenticated user, paging through the full result.
No project or JQL is needed at connection time.
Search and filters cover project, origin, status and labels. Updates lists Jira tasks
newly fetched and those overdue or soon due. Reassigned issues
are hidden after refresh; cached records, runs and time history stay intact. Jira descriptions and titles are read-only. Fetch also reads
priority, due date, parent, subtask and link counts, estimates and fix
versions, shown in task details and returned by `tasks_list`. Parent is Jira's
parent field: on Server/Data Center it covers subtasks, not Epic Link.

## Jira project Kanban

Board offers only projects with tasks assigned to you after the latest Fetch.
Select a project and a real Kanban board when several exist. Names, order,
status-ID mappings and WIP limits come from the board's Jira configuration.
Several statuses may share a column; no synthetic columns are added.

Issues come from the selected board and project, teammates' tasks included, and
stay out of the assigned-task List. Unmapped/backlog statuses add no columns.
Drag a card or pick a column, then choose an available Jira transition.

## Local tasks and connections

Local tasks support create, edit, move and confirmed delete; deleting a Jira task
removes only its local copy. Local boards keep
editable columns and List/Kanban. Narrow panels show details as an overlay.

Cloud connects with email and API token; Server/Data Center with a personal
access token and an HTTPS URL. Connections can be added, edited, tested, fetched
and deleted. Credentials stay encrypted on the server. Deleting a connection
keeps its cached tasks.

## Development workflow

Take into work chooses a BB project and statuses, creates an owned worktree with
an issue-key branch and opens an agent thread, whose state (working, waiting,
failed) task details show. Completion uses finish_work or Complete; idle or
failed turns never complete a task.

Explicit completion transitions the issue and opens an editable draft of the
thread's real working time (when the agent was active; your waiting is not
counted; runs without recorded activity use elapsed time). Time is submitted only
after approval; ambiguous results are never blindly resubmitted.

## Direct time tracking and agent access

Log time on any task takes seconds and a comment, with no run or status change.
Confirm writes to Jira or local storage. Worklog history shows entries recorded
through Taskboard; failed or unknown ones keep recovery controls.

Agents have boards_list, tasks_list, worklog_prepare, worklogs_list,
time_entries_by_task and worklog_request_submit: a BB form shows you the exact
entry and only your approval sends it. Entries from agents and runs go only
through that form; Confirm sends only entries you typed.

`jira_issue` reads a task's parent, subtasks, links, attachment metadata and 20
newest comments; read-only, marked untrusted.

`task_create`, `task_update` and `task_move` record work such as a found bug on
a local board; Jira boards and tasks are refused.

Type `@` in the composer to mention a task by title or Jira key; the agent gets
its key, status, board, labels and description, marked untrusted. A thread knows
its task on every start; `task_bind` and `task_unbind` bind an existing thread.

Task details read Jira comments when opened. An agent proposes one with
`jira_comment_propose`; a BB form shows the exact text and only your approval
sends it, once. The panel lists events (hash, length, no text; not who answered).
A doubtful result is marked for you, never resent.

`human_step_request` asks you to do a step: a local task "waiting for you"; Mark
done tells the agent's thread. Nothing goes to Jira. A local agent could mark
it done itself.
