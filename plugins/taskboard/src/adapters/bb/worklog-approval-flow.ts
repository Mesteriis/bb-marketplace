import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  DomainError,
  MAX_WORKLOG_BATCH,
  WRITE_APPROVAL_TIMEOUT_MS,
  approvalDecisionSchema,
  durationText,
  idSchema,
  postApprovedWorklog,
  recordWorklogEvent,
  worklogContentHash,
  type ApprovalPayload,
  type TimeEntry,
  type WorklogDeps,
} from "../../core/index.ts";
import { askOwner, type ThreadLease } from "./approval-form.ts";
import { runBatchApproval } from "./worklog-batch-flow.ts";

/**
 * Shows the owner the exact time entry in a BB form in the entry's thread and
 * sends it only if the owner approves that entry and its content hash. Returns
 * a sentence for the agent; nothing is sent on any other outcome.
 */
export async function runWorklogApproval(bb: BbPluginApi, deps: WorklogDeps, lease: ThreadLease, entryId: string, signal: AbortSignal, callerThreadId: string | null): Promise<string> {
  const entry = deps.lifecycle.getTimeEntry(entryId);
  if (entry === null) return "Time entry not found. Nothing was sent.";
  if (entry.state === "submitted") return "This time entry was already logged.";
  if (entry.state !== "pending") return "This time entry is " + entry.state + ": the owner must resolve it in Taskboard. Nothing was sent.";
  if (entry.threadId === null) return "This time entry has no thread to show the approval form in. Nothing was sent.";
  if (callerThreadId !== null && callerThreadId !== entry.threadId) return "Only the thread that owns this time entry can request its approval. Nothing was sent.";
  const release = lease(entry.threadId);
  if (release === undefined) return "This thread already has a Taskboard approval pending. Nothing was sent.";
  try {
    const task = deps.store.getTask(entry.taskId);
    if (task === null) return "The task is no longer available. Nothing was sent.";
    const hash = worklogContentHash(entry);
    const payload: ApprovalPayload = {
      kind: "worklog", draftId: entry.id, hash, target: task.originKey ?? "Local task", taskTitle: task.title,
      headline: "Log " + durationText(entry.durationSeconds) + (task.origin === "jira" ? " to Jira" : " locally") +
        (entry.startedAtIso ? " · " + entry.startedAtIso.replace("T", " ") : ""), body: entry.comment,
    };
    const review = AbortSignal.any([signal, AbortSignal.timeout(WRITE_APPROVAL_TIMEOUT_MS)]);
    const result = await askOwner(bb, entry.threadId, "Approve time log", payload, review);
    if (result.outcome !== "submitted") {
      recordWorklogEvent(entry, "declined", deps);
      return "The time log request was cancelled. Nothing was sent.";
    }
    const decision = approvalDecisionSchema.safeParse(result.value);
    if (!decision.success || decision.data.draftId !== entry.id || decision.data.hash !== hash) {
      recordWorklogEvent(entry, "mismatch", deps);
      return "The approval did not match this time entry. Nothing was sent.";
    }
    if (review.aborted) {
      recordWorklogEvent(entry, "declined", deps);
      return "The approval expired or was revoked. Nothing was sent.";
    }
    const current = deps.lifecycle.getTimeEntry(entry.id);
    if (current === null || worklogContentHash(current) !== decision.data.hash) {
      if (current !== null) recordWorklogEvent(current, "mismatch", deps);
      return "The approval did not match the current content. Nothing was sent.";
    }
    try {
      await postApprovedWorklog({ entryId: entry.id, hash: decision.data.hash }, deps);
      return "The time was logged.";
    } catch (error) {
      if (error instanceof DomainError && (error.kind === "invalid" || error.kind === "conflict")) return "The time log was not sent: " + error.message + ".";
      if (error instanceof DomainError && (error.kind === "auth" || error.kind === "not_found")) return "The time log was not accepted: " + error.message + ". The owner can retry in Taskboard.";
      return "The result is unknown and the time may already be logged: the owner must check Jira in Taskboard before any retry.";
    }
  } finally {
    release();
  }
}

const requestSchema = z.object({
  entryId: idSchema,
  additionalEntryIds: z.array(idSchema).min(1).max(MAX_WORKLOG_BATCH - 1).optional(),
}).strict();

/** The agent's only path to log time: ask the owner to approve a prepared entry. */
export function registerWorklogApprovalTool(bb: BbPluginApi, deps: WorklogDeps, lease: ThreadLease): string[] {
  bb.agents.registerTool({
    name: "worklog_request_submit",
    instructions: "Wait for the owner to answer the BB approval form. Never submit or cancel the form on their behalf, and never log the time by any other route (shell, RPC) - only the owner's approval sends it.",
    description: "Ask the owner to approve a prepared time entry or finished run. For 2–50 dated agent entries from this thread on one Jira connection, pass the first entryId and remaining additionalEntryIds in order. The BB form shows every entry. Only the owner's approval sends the exact reviewed content. An edit during review cancels approval. After a partial result inspect time_entries_by_task before any retry.",
    parameters: requestSchema,
    async execute(input, ctx) {
      const parsed = requestSchema.safeParse(input);
      if (!parsed.success) return { content: [{ type: "text" as const, text: "Invalid arguments. Nothing was sent." }], isError: true };
      if (parsed.data.additionalEntryIds) {
        return runBatchApproval(bb, deps, lease, [parsed.data.entryId, ...parsed.data.additionalEntryIds], ctx.signal, ctx.threadId);
      }
      return runWorklogApproval(bb, deps, lease, parsed.data.entryId, ctx.signal, ctx.threadId);
    },
  });
  return ["worklog_request_submit"];
}

export type { TimeEntry };
