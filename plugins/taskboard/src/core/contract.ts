import { jiraBoardSchema, jiraColumnSchema, jiraProjectSchema } from "./jira-kanban.ts";
// The RPC wire contract: plain zod schemas. server.ts wraps them for BB RPC;
// another host wraps the same schemas for its own transport.
import { prepareWorklogSchema } from "./manual-worklogs.ts";
import { z } from "zod";
import { commentDraftSchema } from "./jira-comments.ts";
import { humanStepSchema } from "./human-steps.ts";
import { RUN_THREAD_STATES } from "./run-status.ts";
import { FEED_KINDS } from "./feed.ts";
import { writeLogEntrySchema } from "./write-approval.ts";
import { taskRunSchema, timeEntrySchema, worklogSchema } from "./lifecycle.ts";
import {
  boardCreateInputSchema,
  boardUpdateInputSchema,
  boardViewSchema,
  columnSchema,
  connectionCreateInputSchema,
  connectionSchema,
  connectionUpdateInputSchema,
  idSchema,
  issueKeySchema,
  taskCreateInputSchema,
  taskMoveInputSchema,
  taskSchema,
  taskUpdateInputSchema,
  transitionSchema,
} from "./model.ts";

export const rpcSchemas = {
  jira_projects: { input: z.object({ connectionId: idSchema }).strict(), output: z.object({ projects: z.array(jiraProjectSchema) }).strict() },
  jira_boards: { input: z.object({ connectionId: idSchema, projectKey: z.string().min(1).max(200) }).strict(), output: z.object({ boards: z.array(jiraBoardSchema) }).strict() },
  jira_kanban: { input: z.object({ connectionId: idSchema, projectKey: z.string().min(1).max(200), jiraBoardId: z.number().int().positive() }).strict(), output: z.object({ columns: z.array(jiraColumnSchema), items: z.array(z.object({ task: taskSchema, statusId: z.string() })) }).strict() },
  boards_list: {
    input: z.object({}).strict(),
    output: z.object({ boards: z.array(boardViewSchema) }).strict(),
  },
  tasks_list: {
    input: z.object({ boardId: idSchema }).strict(),
    output: z.object({ columns: z.array(columnSchema), tasks: z.array(taskSchema) }).strict(),
  },
  connections_list: {
    input: z.object({}).strict(),
    output: z.object({ connections: z.array(connectionSchema) }).strict(),
  },
  transitions_list: {
    input: z.object({ connectionId: idSchema, issueKey: issueKeySchema }).strict(),
    output: z.object({ transitions: z.array(transitionSchema) }).strict(),
  },
  board_create: {
    input: boardCreateInputSchema,
    output: z.object({ board: boardViewSchema }).strict(),
  },
  board_update: {
    input: boardUpdateInputSchema,
    output: z.object({ board: boardViewSchema }).strict(),
  },
  board_delete: {
    input: z.object({ boardId: idSchema }).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  task_create: {
    input: taskCreateInputSchema,
    output: z.object({ task: taskSchema }).strict(),
  },
  task_update: {
    input: taskUpdateInputSchema,
    output: z.object({ task: taskSchema }).strict(),
  },
  task_move: {
    input: taskMoveInputSchema,
    output: z.object({ task: taskSchema }).strict(),
  },
  task_delete: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  connection_create: {
    input: connectionCreateInputSchema,
    output: z.object({ connection: connectionSchema }).strict(),
  },
  connection_update: {
    input: connectionUpdateInputSchema,
    output: z.object({ connection: connectionSchema }).strict(),
  },
  connection_delete: {
    input: z.object({ connectionId: idSchema }).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  connection_test: {
    input: z.object({ connectionId: idSchema }).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  jira_fetch: {
    input: z.object({ connectionId: idSchema }).strict(),
    output: z
      .object({ imported: z.number().int().min(0), total: z.number().int().min(0).nullable(), truncated: z.boolean() })
      .strict(),
  },
  jira_transition: {
    input: z.object({ connectionId: idSchema, issueKey: issueKeySchema, transitionId: idSchema }).strict(),
    output: z.object({ task: taskSchema }).strict(),
  },
  projects_list: {
    input: z.object({}).strict(),
    output: z.object({ projects: z.array(z.object({ id: z.string().min(1), name: z.string().min(1) }).strict()) }).strict(),
  },
  run_take: {
    input: z.object({ taskId: idSchema, projectId: z.string().min(1), startStatusId: idSchema, nextStatusId: idSchema }).strict(),
    output: z.object({ run: taskRunSchema }).strict(),
  },
  run_list: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ runs: z.array(taskRunSchema) }).strict(),
  },
  run_complete: {
    input: z.object({ runId: idSchema, deliveredSummary: z.string().max(4000).optional() }).strict(),
    output: z.object({ timeEntry: timeEntrySchema }).strict(),
  },
  worklog_prepare: {
    input: prepareWorklogSchema,
    output: z.object({ timeEntry: timeEntrySchema }).strict(),
  },
  time_entry_update: {
    input: z.object({ entryId: idSchema, durationSeconds: z.number().int().min(1).max(31_536_000), comment: z.string().max(4000) }).strict(),
    output: z.object({ timeEntry: timeEntrySchema }).strict(),
  },
  time_entry_submit: {
    // Manual entries only, by id: the stored content is sent. Agent and run entries need the BB form.
    input: z.object({ entryId: idSchema }).strict(),
    output: z.object({ worklog: worklogSchema }).strict(),
  },
  time_entry_request_approval: {
    // Opens the approval form in the entry's thread (agent and run entries); the answer is given there.
    input: z.object({ entryId: idSchema }).strict(),
    output: z.object({ threadId: idSchema }).strict(),
  },
  time_entries_pending: {
    input: z.object({}).strict(),
    output: z.object({ entries: z.array(timeEntrySchema) }).strict(),
  },
  jira_worklogs_list: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ worklogs: z.array(z.object({ id: z.string(), durationSeconds: z.number(), comment: z.string() })) }).strict(),
  },
  worklogs_list: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ worklogs: z.array(worklogSchema) }).strict(),
  },
  time_entries_by_task: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ entries: z.array(timeEntrySchema) }).strict(),
  },
  time_entry_retry: {
    input: z.object({ entryId: idSchema }).strict(),
    output: z.object({ timeEntry: timeEntrySchema }).strict(),
  },
  time_entry_resolve: {
    input: z.object({ entryId: idSchema, remoteId: z.string().max(200).optional() }).strict(),
    output: z.object({ worklog: worklogSchema }).strict(),
  },
  jira_comments_list: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ comments: z.array(z.object({ id: z.string(), author: z.string(), createdAt: z.string(), body: z.string() }).strict()), total: z.number().int().min(0) }).strict(),
  },
  comment_drafts_list: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ drafts: z.array(commentDraftSchema) }).strict(),
  },
  comment_resolve: {
    input: z.object({ draftId: idSchema, remoteId: z.string().max(200).optional() }).strict(),
    output: z.object({ draft: commentDraftSchema }).strict(),
  },
  write_log_list: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ entries: z.array(writeLogEntrySchema) }).strict(),
  },
  time_report: {
    input: z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), utcOffsetMinutes: z.number().int().min(-840).max(840) }).strict(),
    output: z.object({
      totalSeconds: z.number().int().min(0),
      byDay: z.array(z.object({ day: z.string(), seconds: z.number().int() }).strict()),
      byWeek: z.array(z.object({ weekStart: z.string(), seconds: z.number().int() }).strict()),
      byProject: z.array(z.object({ project: z.string(), seconds: z.number().int() }).strict()),
      rows: z.array(z.object({ day: z.string(), project: z.string(), key: z.string(), title: z.string(), seconds: z.number().int(), comment: z.string(), remote: z.boolean() }).strict()).max(5000),
      rowsTruncated: z.boolean(),
    }).strict(),
  },
  feed_get: {
    input: z.object({ today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict(),
    output: z.object({ items: z.array(z.object({ kind: z.enum(FEED_KINDS), taskId: idSchema, boardId: idSchema, key: z.string(), title: z.string(), dueDate: z.string().nullable(), atIso: z.string().nullable() }).strict()) }).strict(),
  },
  feed_mark_seen: {
    input: z.object({}).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  task_run_status: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ status: z.object({ taskId: idSchema, runId: idSchema, threadId: z.string().max(200), branchName: z.string().max(200).nullable(), thread: z.enum(RUN_THREAD_STATES), hint: z.string().nullable() }).strict().nullable() }).strict(),
  },
  human_step_get: {
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ step: humanStepSchema.nullable() }).strict(),
  },
  human_step_done: {
    input: z.object({ taskId: idSchema, note: z.string().max(2000).optional() }).strict(),
    output: z.object({ step: humanStepSchema, notified: z.boolean() }).strict(),
  },
  comment_discard: {
    input: z.object({ draftId: idSchema }).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  run_cancel: {
    input: z.object({ runId: idSchema }).strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
} as const;
