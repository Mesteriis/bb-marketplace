// Worklogs sent to Jira follow the same rule as comments: an entry made by an
// agent or by a development run is sent only after the owner approves the BB
// form for that entry and its content hash. A manual entry typed in the panel
// keeps the panel's Confirm, which sends only the stored content by entry id.
import { DomainError } from "./errors.ts";
import { resolveTimeEntry, submitTimeEntry, type LifecycleDeps, type TimeEntry, type WorklogRecord } from "./lifecycle.ts";
import type { WriteLog } from "./ports.ts";
import { sha256Hex } from "./sha256.ts";
import type { WriteLogEntry } from "./write-approval.ts";

export interface WorklogDeps extends LifecycleDeps {
  log: WriteLog;
}

/** Hash of the exact content that will be sent, bound to the entry and its task. */
export function worklogContentHash(entry: Pick<TimeEntry, "id" | "taskId" | "durationSeconds" | "comment" | "startedAtIso">): string {
  return sha256Hex(JSON.stringify({ entryId: entry.id, taskId: entry.taskId, durationSeconds: entry.durationSeconds, comment: entry.comment, startedAtIso: entry.startedAtIso }));
}

function record(entry: TimeEntry, hash: string, outcome: WriteLogEntry["outcome"], path: WriteLogEntry["path"], remoteId: string | null, deps: WorklogDeps): void {
  deps.log.add({ id: deps.idgen.newId(), atIso: deps.clock.now().toISOString(), taskId: entry.taskId, kind: "worklog", draftId: entry.id, contentHash: hash, length: entry.comment.length, outcome, path, remoteId });
}

/** Records a non-send event (declined or mismatched approval) for an entry. */
export function recordWorklogEvent(entry: TimeEntry, outcome: "declined" | "mismatch", deps: WorklogDeps): void {
  record(entry, worklogContentHash(entry), outcome, "form", null, deps);
}

async function sendStored(entry: TimeEntry, hash: string, path: WriteLogEntry["path"], deps: WorklogDeps): Promise<WorklogRecord> {
  try {
    const worklog = await submitTimeEntry({ entryId: entry.id, durationSeconds: entry.durationSeconds, comment: entry.comment }, deps);
    record(entry, hash, "submitted", path, worklog.remoteId, deps);
    return worklog;
  } catch (error) {
    const state = deps.lifecycle.getTimeEntry(entry.id)?.state;
    // A refusal before any claim (already submitted, being submitted) is not a send attempt.
    if (state === "failed" || state === "unknown") record(entry, hash, state, path, null, deps);
    throw error;
  }
}

/**
 * Sends an entry. Call it only from the handler of the owner's approval form:
 * `hash` is the one in the owner's answer and must equal the hash of the entry's
 * current content, so an edit after the form was shown cancels that approval.
 */
export async function postApprovedWorklog(input: { entryId: string; hash: string }, deps: WorklogDeps): Promise<WorklogRecord> {
  const entry = deps.lifecycle.getTimeEntry(input.entryId);
  if (entry === null) throw new DomainError("not_found", "Time entry not found");
  if (worklogContentHash(entry) !== input.hash) throw new DomainError("invalid", "The approval does not match this time entry");
  return sendStored(entry, input.hash, "form", deps);
}

/** The owner confirms in Jira that a failed or doubtful entry is already logged: no request is sent, and the mark is journaled. */
export function markTimeEntryResolved(input: { entryId: string; remoteId?: string }, deps: WorklogDeps): WorklogRecord {
  const entry = deps.lifecycle.getTimeEntry(input.entryId);
  const worklog = resolveTimeEntry(input, deps);
  if (entry !== null) record(entry, worklogContentHash(entry), "marked_posted", "panel_or_rpc", input.remoteId ?? null, deps);
  return worklog;
}

/**
 * The thread where the approval form for this entry opens. Only a pending agent
 * or run entry has one: manual entries are sent by the panel's Confirm.
 */
export function approvalThreadFor(entryId: string, deps: WorklogDeps): string {
  const entry = deps.lifecycle.getTimeEntry(entryId);
  if (entry === null) throw new DomainError("not_found", "Time entry not found");
  if (entry.state !== "pending") throw new DomainError("conflict", "This time entry is " + entry.state);
  if (entry.origin === "manual") throw new DomainError("conflict", "A time entry you typed is sent with Confirm");
  if (entry.threadId === null) throw new DomainError("invalid", "This time entry has no thread to show the approval form in");
  return entry.threadId;
}

/** The panel's Confirm for an entry the owner typed by hand: stored content only, never an agent's or a run's. */
export async function submitManualTimeEntry(input: { entryId: string }, deps: WorklogDeps): Promise<WorklogRecord> {
  const entry = deps.lifecycle.getTimeEntry(input.entryId);
  if (entry === null) throw new DomainError("not_found", "Time entry not found");
  if (entry.origin !== "manual") throw new DomainError("conflict", "This time entry can only be sent after your approval in the BB form");
  return sendStored(entry, worklogContentHash(entry), "panel_or_rpc", deps);
}
