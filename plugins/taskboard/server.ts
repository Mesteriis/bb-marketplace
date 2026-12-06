import { registerWorklogTools } from "./src/adapters/bb/worklog-tools.ts";
import { registerWorklogApprovalTool, runWorklogApproval } from "./src/adapters/bb/worklog-approval-flow.ts";
import { agentConfiguration } from "./src/adapters/bb/agent-config.ts";
import { createThreadBinder, registerThreadBindingTools } from "./src/adapters/bb/thread-binding.ts";
import { registerTaskboardCli } from "./src/adapters/bb/cli.ts";
import { createStateStore } from "./src/adapters/bb/state-store.ts";
import { createHumanStepStore } from "./src/adapters/bb/human-step-store.ts";
import { createThreadMessenger, registerHumanStepTools } from "./src/adapters/bb/human-step-tools.ts";
import { createThreadLease } from "./src/adapters/bb/approval-form.ts";
import { registerTaskMentionProvider } from "./src/adapters/bb/mention-provider.ts";
import { registerTaskTools } from "./src/adapters/bb/task-tools.ts";
import { registerJiraReadTools } from "./src/adapters/bb/jira-read-tools.ts";
// Makosh Taskboard — BB backend entry.
//
// Composition root: builds the BB implementations of the core's ports and
// exposes the core over BB RPC. Credentials (API token / PAT) never leave
// this process except as a one-way Authorization header to the configured
// Jira origin; public connection records carry only a hasCredential flag.
import { randomUUID } from "node:crypto";
import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  createCredentialStore,
  generateVaultKey,
  isVaultKey,
} from "./src/adapters/bb/credential-store.ts";
import { createSqliteStore, MIGRATIONS } from "./src/adapters/bb/sqlite-store.ts";
import {
  listAssignedJiraProjects,
  listJiraComments,
  markCommentPosted,
  discardComment,
  type CommentDeps,
  fetchJiraKanban,
  jiraKanbanClientFor,
  prepareWorklog,
  DomainError,
  applyTransition,
  createBoard,
  createConnection,
  createTask,
  deleteBoard,
  deleteConnection,
  deleteTask,
  fetchIssues,
  jiraClientFor,
  listBoards,
  listConnections,
  listTasks,
  moveTask,
  rpcSchemas,
  updateBoard,
  updateConnection,
  updateTask,
  cancelRun,
  completeRun,
  finishWork,
  markThreadActive,
  markThreadIdle,
  reconcileActivity,
  listPendingTimeEntries,
  listRunsForTask,
  listWorklogsForTask,
  submitManualTimeEntry,
  approvalThreadFor,
  completeHumanStep,
  getFeed,
  timeReport,
  type TimeReportDeps,
  markFeedSeen,
  type FeedDeps,
  taskRunStatus,
  type RunStatusDeps,
  type HumanStepDeps,
  type ThreadTaskDeps,
  type WorklogDeps,
  takeIntoWork,
  recoverLifecycle,
  markTimeEntryResolved,
  retryTimeEntry,
  updateTimeEntry,
  type BoardDeps,
  type ConnectionDeps,
  type LifecycleDeps,
  type SyncDeps,
} from "./src/core/index.ts";
import { createProjectProvider, createRunSpawner, createThreadStatusReader, createThreadActivityProbe, createWorklogSink } from "./src/adapters/bb/bb-lifecycle.ts";
import { createWriteLog } from "./src/adapters/bb/write-log.ts";
import { registerJiraCommentTools } from "./src/adapters/bb/jira-comment-tools.ts";
import { registerJiraTransitionTools } from "./src/adapters/bb/jira-transition-tools.ts";
import { createCommentDraftStore } from "./src/adapters/bb/comment-draft-store.ts";
import { createLifecycleStore } from "./src/adapters/bb/lifecycle-store.ts";

export const rpcContract = defineRpcContract(rpcSchemas);

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    vaultKey: {
      type: "string",
      label: "Credential encryption key",
      description:
        "32-byte base64 key that encrypts Jira credentials. Generated on first load; changing it means re-entering every credential.",
      secret: true,
      experimental_schema: z.string().refine(isVaultKey, "Must be a 32-byte key in base64"),
    },
  });

  let { vaultKey } = await settings.get();
  if (vaultKey === undefined) {
    vaultKey = generateVaultKey();
    await settings.experimental_set({ vaultKey });
  }

  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  const store = createSqliteStore(db);
  const credentials = createCredentialStore(db, vaultKey);
  const clock = { now: () => new Date() };
  const idgen = { newId: () => randomUUID() };

  const boardDeps: BoardDeps = { store, idgen, clock };
  const connectionDeps: ConnectionDeps = { store, credentials, idgen, clock };
  const writeLog = createWriteLog(db);
  const syncDeps: SyncDeps = { store, credentials, idgen, clock, writeLog } as SyncDeps;
  const approvalLease = createThreadLease();
  const commentDeps: CommentDeps = { ...syncDeps, drafts: createCommentDraftStore(db), log: writeLog };
  const lifecycleDeps: LifecycleDeps = {
    store,
    lifecycle: createLifecycleStore(db),
    projects: createProjectProvider(bb),
    runSpawner: createRunSpawner(bb),
    worklogs: createWorklogSink(syncDeps),
    threads: createThreadActivityProbe(bb),
    credentials,
    clock,
    idgen,
    writeLog,
  };
  const worklogDeps: WorklogDeps = { ...lifecycleDeps, log: writeLog };
  const runStatusDeps: RunStatusDeps = { ...boardDeps, lifecycle: lifecycleDeps.lifecycle, threads: createThreadStatusReader(bb) };
  const feedDeps: FeedDeps = { ...boardDeps, state: createStateStore(db) };
  const humanStepDeps: HumanStepDeps = { ...boardDeps, steps: createHumanStepStore(db), messenger: createThreadMessenger(bb) };
  const threadTaskDeps: ThreadTaskDeps = { store, lifecycle: lifecycleDeps.lifecycle, idgen, clock, binder: createThreadBinder(bb) };
  const recoveredDrafts = commentDeps.drafts.recoverSubmittingDrafts();
  if (recoveredDrafts > 0) bb.log.info("marked " + recoveredDrafts + " in-flight comment drafts as unknown");
  const recovered = recoverLifecycle(lifecycleDeps);
  if (recovered.unknownEntries > 0 || recovered.recoveredRuns > 0) {
    bb.log.info("recovered " + recovered.unknownEntries + " unknown time entries, " + recovered.recoveredRuns + " interrupted runs");
  }

  void reconcileActivity(lifecycleDeps).catch(() => bb.log.error("activity reconcile failed"));

  function toRefusal(error: unknown): Error {
    if (error instanceof experimental_PluginRpcRefusal) return error;
    if (error instanceof DomainError) {
      const code =
        error.kind === "not_found" ? "not_found" : error.kind === "conflict" ? "conflict" : "invalid";
      return new experimental_PluginRpcRefusal({ code, message: error.message });
    }
    const name = error instanceof Error ? error.name : "unknown";
    bb.log.error("request failed: " + name);
    return new experimental_PluginRpcRefusal({ code: "invalid", message: "The request failed; try again" });
  }

  async function run<T>(fn: () => T | Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw toRefusal(error);
    }
  }

  bb.rpc.register(rpcContract, {
    jira_projects: ({ connectionId }) => run(async () => ({ projects: await listAssignedJiraProjects(connectionId, syncDeps) })),
    jira_boards: ({ connectionId, projectKey }) => run(async () => ({ boards: await jiraKanbanClientFor(connectionId, syncDeps).boards(projectKey) })),
    jira_kanban: ({ connectionId, projectKey, jiraBoardId }) => run(() => fetchJiraKanban(connectionId, projectKey, jiraBoardId, syncDeps)),
    boards_list: () => run(() => ({ boards: listBoards(boardDeps) })),
    tasks_list: ({ boardId }) => run(() => listTasks(boardId, boardDeps)),
    connections_list: () => run(() => ({ connections: listConnections(connectionDeps) })),
    transitions_list: ({ connectionId, issueKey }) =>
      run(async () => ({ transitions: await jiraClientFor(connectionId, syncDeps).getTransitions(issueKey) })),
    board_create: ({ name }) => run(() => ({ board: createBoard(name, boardDeps) })),
    board_update: (input) => run(() => ({ board: updateBoard(input, boardDeps) })),
    board_delete: ({ boardId }) => run(() => { deleteBoard(boardId, boardDeps); return { ok: true as const }; }),
    task_create: (input) => run(() => ({ task: createTask(input, boardDeps) })),
    task_update: (input) => run(() => ({ task: updateTask(input, boardDeps) })),
    task_move: ({ taskId, status }) => run(() => moveTask(taskId, status, syncDeps).then((task) => ({ task }))),
    task_delete: ({ taskId }) => run(() => { deleteTask(taskId, boardDeps); return { ok: true as const }; }),
    connection_create: (input) => run(() => ({ connection: createConnection(input, connectionDeps) })),
    connection_update: (input) => run(() => ({ connection: updateConnection(input, connectionDeps) })),
    connection_delete: ({ connectionId }) => run(() => { deleteConnection(connectionId, connectionDeps); return { ok: true as const }; }),
    connection_test: ({ connectionId }) => run(async () => { await jiraClientFor(connectionId, syncDeps).myself(); return { ok: true as const }; }),
    jira_fetch: ({ connectionId }) => run(() => fetchIssues(connectionId, syncDeps)),
    jira_transition: ({ connectionId, issueKey, transitionId }) =>
      run(() => applyTransition(connectionId, issueKey, transitionId, syncDeps).then((task) => ({ task }))),
    projects_list: () => run(() => lifecycleDeps.projects.listProjects().then((projects) => ({ projects }))),
    run_take: (input) => run(() => takeIntoWork(input, lifecycleDeps).then((run) => ({ run }))),
    run_list: ({ taskId }) => run(() => ({ runs: listRunsForTask(taskId, lifecycleDeps) })),
    run_complete: (input) => run(() => completeRun(input, lifecycleDeps).then((timeEntry) => ({ timeEntry }))),
    time_entry_update: (input) => run(() => ({ timeEntry: updateTimeEntry(input, lifecycleDeps) })),
    worklog_prepare: (input) => run(() => ({ timeEntry: prepareWorklog(input, lifecycleDeps) })),
    time_entry_submit: ({ entryId }) => run(() => submitManualTimeEntry({ entryId }, worklogDeps).then((worklog) => ({ worklog }))),
    time_entry_request_approval: ({ entryId }) => run(() => {
      const threadId = approvalThreadFor(entryId, worklogDeps);
      if (approvalLease.isBusy(threadId)) throw new DomainError("conflict", "This thread already has a Taskboard approval pending; answer it first");
      // The owner answers in the thread; the panel does not wait for it.
      void runWorklogApproval(bb, worklogDeps, approvalLease, entryId, new AbortController().signal, null)
        .then((text) => bb.log.info("time log approval: " + text))
        .catch(() => bb.log.error("time log approval failed"));
      return { threadId };
    }),
    time_entries_pending: () => run(() => ({ entries: listPendingTimeEntries(lifecycleDeps) })),
    jira_worklogs_list: ({ taskId }) => run(async () => {
      const task = store.getTask(taskId);
      const board = task ? store.getBoard(task.boardId) : null;
      if (!task || task.origin !== "jira" || !task.originKey || !board?.connectionId) throw new DomainError("not_found", "Connected Jira task not found");
      return { worklogs: await jiraClientFor(board.connectionId, syncDeps).listWorklogs(task.originKey) };
    }),
    worklogs_list: ({ taskId }) => run(() => ({ worklogs: listWorklogsForTask(taskId, lifecycleDeps) })),
    time_entries_by_task: ({ taskId }) => run(() => ({ entries: lifecycleDeps.lifecycle.listTimeEntriesByTask(taskId) })),
    time_entry_retry: ({ entryId }) => run(() => ({ timeEntry: retryTimeEntry(entryId, lifecycleDeps) })),
    time_entry_resolve: (input) => run(() => ({ worklog: markTimeEntryResolved(input, worklogDeps) })),
    jira_comments_list: ({ taskId }) => run(() => listJiraComments(taskId, syncDeps)),
    comment_drafts_list: ({ taskId }) => run(() => ({ drafts: commentDeps.drafts.listDraftsByTask(taskId) })),
    time_report: (input) => run(() => timeReport(input, { ...boardDeps, lifecycle: lifecycleDeps.lifecycle } satisfies TimeReportDeps)),
    feed_get: ({ today }) => run(() => ({ items: getFeed(feedDeps, today) })),
    feed_mark_seen: () => run(() => { markFeedSeen(feedDeps); return { ok: true as const }; }),
    task_run_status: ({ taskId }) => run(async () => ({ status: await taskRunStatus(taskId, runStatusDeps) })),
    human_step_get: ({ taskId }) => run(() => ({ step: humanStepDeps.steps.get(taskId) })),
    human_step_done: (input) => run(() => completeHumanStep(input, humanStepDeps)),
    write_log_list: ({ taskId }) => run(() => ({ entries: commentDeps.log.listByTask(taskId) })),
    comment_resolve: (input) => run(() => ({ draft: markCommentPosted(input, commentDeps) })),
    comment_discard: (input) => run(() => { discardComment(input, commentDeps); return { ok: true as const }; }),
    run_cancel: ({ runId }) => run(() => { cancelRun(runId, lifecycleDeps); return { ok: true as const }; }),
  });

  // Real working time: the host announces when a thread starts and stops working.
  bb.events.on("thread.active", ({ thread }) => { markThreadActive(thread.id, lifecycleDeps); });
  bb.events.on("thread.idle", ({ thread }) => { markThreadIdle(thread.id, lifecycleDeps); });
  bb.events.on("thread.failed", ({ thread }) => { markThreadIdle(thread.id, lifecycleDeps); });

  // Explicit, thread-scoped completion. Idle or failed turns never complete a
  // run: only this tool (or the UI's Complete action) does.
  bb.agents.registerTool({
    name: "finish_work",
    description:
      "Mark this thread's task work as complete and record what was delivered. Only available on threads that have an active Taskboard run.",
    parameters: z.object({ summary: z.string().min(1).max(4000) }),
    async execute(params, ctx) {
      try {
        await finishWork({ threadId: ctx.threadId, summary: params.summary }, lifecycleDeps);
        return "Task completed. A time entry is now pending. The owner approves it in a BB form: you can ask for that with worklog_request_submit using the entry id from time_entries_by_task, or the owner requests it in Taskboard.";
      } catch (error) {
        const message = error instanceof Error ? error.message : "finish_work failed";
        return { content: [{ type: "text", text: message }], isError: true };
      }
    },
  });

  registerTaskMentionProvider(bb, boardDeps);
  const worklogTools = [...registerWorklogTools(bb, lifecycleDeps), ...registerWorklogApprovalTool(bb, worklogDeps, approvalLease), ...registerJiraReadTools(bb, syncDeps), ...registerJiraCommentTools(bb, commentDeps, approvalLease), ...registerJiraTransitionTools(bb, { ...syncDeps, log: writeLog }, approvalLease), ...registerTaskTools(bb, boardDeps), ...registerThreadBindingTools(bb, threadTaskDeps), ...registerHumanStepTools(bb, humanStepDeps)];

  registerTaskboardCli(bb, { ...boardDeps, lifecycle: lifecycleDeps.lifecycle });
  bb.agents.configure((context) => agentConfiguration(context, worklogTools, threadTaskDeps));
}
