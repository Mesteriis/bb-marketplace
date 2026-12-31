# Changelog

## 0.2.2

- Инструменты и инструкции не добавляются в карточки Империума.

## 0.2.1

- Dated standalone drafts keep the supplied time zone offset for review. The
  Jira request and time report use the corresponding instant. Existing drafts
  and development runs retain their start times.
- Owners can approve up to 50 dated Jira entries together. Every row appears
  before approval. Each send keeps its own claim and journal record, and a
  failed or uncertain send stops the sequence.
- A proposed Jira move can include a resolution selected from the workflow.
  The name and ID are reviewed and checked again before the move.

## 0.2.0

- Wiring tests for every path that writes to Jira (comment, time log from the form and from the panel, status change from the form, the panel RPC and a column move): the dependencies are built by the same composeDeps the server uses, with no injected fetch, and only the global fetch is replaced, so the tests check that the request really leaves and that the journal outcome is right. The server's composition moved to src/adapters/bb/compose.ts, no behaviour change. Also: an approved status change that Jira refuses with 401, 403 or 404 is journaled as failed and reported as a refusal; only an error after Jira accepted the move is reported as "may have happened".

- Every Jira status change made outside the approval form (the panel's transition and column move, take into work, Complete and finish_work) now leaves a journal entry: kind jira_transition, path panel_or_rpc, task, hash and length of the target status, outcome (submitted, failed when Jira refused, unknown otherwise). The behaviour of these actions is unchanged (the Sent from Taskboard list now shows the entries); they send only ids to Jira (task, transition or column); run_complete's optional summary stays local. They are still not guarded by the form, so a local agent with shell access could call them; the journal now shows that it happened, not who did it.

- Add jira_transition_propose: an agent asks to move a Jira task to another status (by transition id, transition name or target status name). Resolving it is a read; a BB approval form shows the move (issue, from and to status), and only the owner's approval, bound to the task, issue, transition and the status it leads to, makes the move once. If the workflow changed what that transition leads to meanwhile, nothing is sent. The move, a decline and a mismatch are journaled (hash and length) as kind jira_transition and listed in the panel. A mismatch, including a workflow that changed, is journaled; a failure after the request left counts as unknown. Residual risk: the panel's own RPCs (jira_transition, task_move on a Jira task, run_take, run_complete) still move a status without a form and, before the journal entry above, were not journaled, so a local agent with shell access could call them; "once" means once per approved form.

- `bb taskboard list [board]`, `show <taskId>`, `move <taskId> <column>` and `worklogs <taskId>` for the terminal and for agents without plugin tools. Reading and moving local tasks only: a Jira task is never moved from here, and nothing logs time or writes to Jira (those need the owner's approval in Taskboard). Terminal control sequences in task text are stripped.

- Time summary: a Time button opens totals of the worklogs recorded through Taskboard by day, week (Monday start) and project (Jira key prefix, or the board for local tasks) for this week, the last 7 days, this month or last month. Copy for spreadsheet (tab-separated) and Copy CSV put the entries on the clipboard; spreadsheet formulas are defused. Days are the owner's own, using the current UTC offset (entries within an hour of midnight around a daylight-saving change can land on the neighbouring day), and an entry belongs to the day the work started. At most 5000 entries are listed (the totals cover all, and the window says so). It does not include time logged in Jira outside Taskboard.

- Updates: a button in the panel lists Jira tasks first fetched into Taskboard since the owner last looked (not the moment Jira assigned them: a reassignment between fetches is not seen, and a board's first import is never news), and Jira tasks overdue or due within two days, judged by the owner's own calendar day. Tasks in a column named Done, Closed, Resolved, Completed (or Готово, Закрыто, Закрыт, Выполнено) are left out; with no such column nothing is assumed done. Computed from the tasks when asked: no background process, no outside call. Escape or a click outside closes the list. Mentions in Jira and system notifications are not included.

- Task details show the state of the agent thread of an active run (working, waiting, failed, archived, unknown; read from the host) with the branch, and a hint when it waits that the work may be ready for review. Read-only: nothing is completed or moved automatically. Pull request state is not shown yet.

- Add human_step_request: an agent asks the owner to do a step. It becomes a local task labelled "waiting for you", linked to the agent's thread; the owner's Mark done (optional note) closes it and sends an agent-only message to that thread, which wakes it. Nothing is sent to Jira or other outside systems; a local agent with shell access could mark a step done itself (named in SKILL). If the thread could not be reached, the owner can Notify again. A step whose task was deleted stops counting against its thread's limit of 10. The task list refreshes the label on the next load.

- A thread knows its task: the plugin's instructions name the task of a run's thread, or of a thread bound with the new task_bind tool (task_unbind removes it), on every session start, so it survives a restart. Only identity goes into the instructions (key, title, board, status, origin, priority, due), never the description or labels, as instructions are trusted more than a tool result; the text is untrusted JSON. A run's task wins, and only for the thread that run owns.

- Time logging follows the same approval rule as comments: entries made by an agent or a development run carry an immutable origin and thread and are sent only after the owner approves the BB form for that entry and its content hash (one-time, journaled). worklog_submit is replaced by worklog_request_submit; the panel's Confirm and the time_entry_submit RPC accept only an entry id, send the stored content and refuse agent and run entries. Migration note: a time entry prepared by an agent before this change cannot be told from a hand-typed one and is treated as manual (the panel's Confirm can send it); only entries created afterwards carry a trustworthy origin. Marking a doubtful entry as logged is journaled. New RPC time_entry_request_approval opens the form for an agent or run entry from the panel's Log time dialog (button Request approval).

- Jira comments in task details: read live when a task opens. The agent tool jira_comment_propose stores an immutable draft and opens a BB approval form with the exact text; only the owner's approval (bound to the draft id and its content hash, accepted once) sends it. There is no RPC or button that sends a comment. Every send is journaled (hash and length) and listed in the panel; a repeated or interrupted send never posts twice (unknown results are marked for the owner to check).

- Mention a task in the composer with @: search by title or Jira key; the picked task's key, status, board, labels and description go to the agent, labelled as untrusted data.

- Add agent tools task_create, task_update and task_move for local tasks (column by id or name). Jira boards and tasks are refused.

- An oversized Jira page no longer fails the sync: the page is retried with fewer issues, then without the subtasks and issuelinks lists (counts shown as unknown). Applies to the assigned-task fetch and the project Kanban.

- Read priority, due date, parent, subtask and link counts, estimate and fix versions from Jira on Fetch; show them in task details and return them to agents in tasks_list. Read-only.

- Time drafted at finish_work and Complete is the thread's real working time (merged active intervals from host thread events) instead of finish minus start; runs without recorded activity keep the elapsed fallback.

- Bound Jira input: response bodies over 8 MiB are refused and ADF text deeper than 40 levels is dropped, so a hostile server cannot exhaust memory or the stack.

- Add the read-only `jira_issue` agent tool: comments, attachment metadata, links, parent and subtasks of a Jira task, marked untrusted.

- Stop reloads caused by host RPC wrapper replacement or opening task details; limit project choices to assigned work.

- Require project selection in Jira Kanban; use real board columns, status mappings and board issues. Keep cross-project assigned tasks in List only.

- Add read-only Jira worklog verification and classify HTTP 400/422 rejections as known validation failures.

- Add direct task time logging and Taskboard worklog history, plus agent discovery, prepare and submit tools.

- Fetch all issues assigned to the authenticated Jira user across projects, without project/JQL setup or the former 200-issue cap.
- Group List and Kanban by project and add project filtering; preserve cached history when issues are reassigned.
- Keep task titles readable in the narrow List layout.
