import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  WRITE_APPROVAL_TIMEOUT_MS, approvalDecisionSchema, postApprovedWorklog, prepareWorklogReview,
  recordWorklogEvent, stillMatches, type WorklogDeps,
} from "../../core/index.ts";
import { askOwner, type ThreadLease } from "./approval-form.ts";

/** The same owner form and per-entry durable claims as single submissions.
 * Jira does not provide an atomic batch. Never continue past a doubtful result. */
export async function runBatchApproval(bb: BbPluginApi, deps: WorklogDeps, lease: ThreadLease, ids: string[], signal: AbortSignal, threadId: string): Promise<string> {
  const review = prepareWorklogReview(ids, threadId, deps);
  if (!review) return "Expected distinct pending, dated Jira entries prepared by this thread on one connection. Nothing was sent.";
  const { items, payload } = review;
  if (new TextEncoder().encode(JSON.stringify(payload)).length > 64 * 1024) return "The form is too large. Request fewer entries. Nothing was sent.";
  const release = lease(threadId);
  if (!release) return "This thread already has a Taskboard approval pending. Nothing was sent.";
  try {
    const stop = (count: number, outcome: "mismatch" | "declined") => {
      for (const item of items.slice(count)) recordWorklogEvent(item.entry, outcome, deps);
      const why = outcome === "declined" ? "Approval cancelled or expired." : "The approval or entries changed.";
      return count === 0 ? why + " Nothing was sent." : `Logged ${count} of ${items.length}. ${why} No further entries were sent.`;
    };
    const active = AbortSignal.any([signal, AbortSignal.timeout(WRITE_APPROVAL_TIMEOUT_MS)]);
    if (active.aborted) return stop(0, "declined");
    const result = await askOwner(bb, threadId, "Approve Jira time entries", payload, active);
    if (result.outcome !== "submitted" || active.aborted) return stop(0, "declined");
    const decision = approvalDecisionSchema.safeParse(result.value);
    if (!decision.success || decision.data.draftId !== payload.draftId || decision.data.hash !== payload.hash ||
        !items.every(item => stillMatches(item, threadId, deps))) return stop(0, "mismatch");

    for (const [index, item] of items.entries()) {
      if (active.aborted) return stop(index, "declined");
      if (!stillMatches(item, threadId, deps)) return stop(index, "mismatch");
      try {
        await postApprovedWorklog({ entryId: item.entry.id, hash: item.hash }, deps);
      } catch {
        const state = deps.lifecycle.getTimeEntry(item.entry.id)?.state ?? "missing";
        return `Logged ${index} of ${items.length}. Stopped at row ${index + 1} (${state}). Check Jira and time_entries_by_task before any retry. Later entries were not sent.`;
      }
    }
    return `Logged all ${items.length} approved time entries.`;
  } finally {
    release();
  }
}
