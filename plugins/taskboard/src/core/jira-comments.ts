// Jira comments: live reading, and owner-approved writing. A draft stores the
// exact text and its hash and never changes (a change is a new draft). It
// reaches Jira only through postApprovedComment, which the server calls after
// the owner answers the BB approval form for that draft and hash. Posting claims
// the draft durably before the request, so a repeat or a crash never sends twice.
import { z } from "zod";
import { DomainError } from "./errors.ts";
import { COMMENT_BODY_MAX, type JiraIssueComment } from "./jira.ts";
import { idSchema } from "./model.ts";
import { jiraClientFor, type SyncDeps } from "./sync.ts";
import type { CommentDraftStore, WriteLog } from "./ports.ts";
import { commentContentHash, type WriteLogEntry } from "./write-approval.ts";

export const COMMENT_DRAFT_STATES = ["pending", "submitting", "submitted", "failed", "unknown"] as const;

export const commentDraftSchema = z
  .object({
    id: idSchema,
    taskId: idSchema,
    body: z.string().min(1).max(COMMENT_BODY_MAX),
    state: z.enum(COMMENT_DRAFT_STATES),
    remoteId: z.string().max(200).nullable(),
    createdAtIso: z.string().min(1),
    submittedAtIso: z.string().min(1).nullable(),
    /** sha-256 of the task and the exact text; an approval is valid only for this hash. */
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    /** The thread whose agent proposed it; the approval form opens there. */
    threadId: z.string().max(200).nullable(),
  })
  .strict();
export type CommentDraft = z.infer<typeof commentDraftSchema>;

export interface CommentDeps extends SyncDeps {
  drafts: CommentDraftStore;
  log: WriteLog;
}

/** The Jira task and its connection, or not_found (local tasks have neither). */
export function jiraTaskTarget(taskId: string, deps: SyncDeps): { issueKey: string; connectionId: string } {
  const task = deps.store.getTask(taskId);
  const board = task === null ? null : deps.store.getBoard(task.boardId);
  if (task === null || task.origin !== "jira" || task.originKey === null || board === null || board.connectionId === null) {
    throw new DomainError("not_found", "Connected Jira task not found");
  }
  return { issueKey: task.originKey, connectionId: board.connectionId };
}

export async function listJiraComments(taskId: string, deps: SyncDeps): Promise<{ comments: JiraIssueComment[]; total: number }> {
  const { issueKey, connectionId } = jiraTaskTarget(taskId, deps);
  return jiraClientFor(connectionId, deps).listComments(issueKey);
}

/** Unposted drafts one task may hold. */
export const PENDING_DRAFTS_MAX = 20;

export interface PrepareCommentInput {
  taskId: string;
  /** Supply a unique id and reuse it for retries: the same id never makes a second draft. */
  draftId?: string;
  body: string;
  threadId: string | null;
}

export function prepareComment(input: PrepareCommentInput, deps: CommentDeps): CommentDraft {
  jiraTaskTarget(input.taskId, deps);
  const body = input.body.trim();
  if (body === "" || body.length > COMMENT_BODY_MAX) throw new DomainError("invalid", "A comment needs 1 to " + COMMENT_BODY_MAX + " characters");
  const existing = input.draftId === undefined ? null : deps.drafts.getDraft(input.draftId);
  if (existing !== null) {
    if (existing.taskId !== input.taskId || existing.body !== body) throw new DomainError("conflict", "This draft id is already used for a different comment");
    return existing;
  }
  if (deps.drafts.listDraftsByTask(input.taskId).filter((entry) => entry.state === "pending").length >= PENDING_DRAFTS_MAX) {
    throw new DomainError("conflict", "This task already has " + PENDING_DRAFTS_MAX + " unposted comment drafts; the owner must post or discard some first");
  }
  const draft: CommentDraft = { id: input.draftId ?? deps.idgen.newId(), taskId: input.taskId, body, state: "pending", remoteId: null, createdAtIso: deps.clock.now().toISOString(), submittedAtIso: null, hash: commentContentHash(input.taskId, body), threadId: input.threadId };
  deps.drafts.saveDraft(draft);
  return draft;
}

/** Only an explicit rejection is safe to retry; a lost connection may have posted. */
function failureState(error: unknown): "failed" | "unknown" {
  if (error instanceof DomainError && (error.kind === "auth" || error.kind === "not_found" || error.kind === "invalid" || error.kind === "conflict")) return "failed";
  return "unknown";
}

export function recordWriteEvent(draft: CommentDraft, outcome: WriteLogEntry["outcome"], path: WriteLogEntry["path"], remoteId: string | null, deps: CommentDeps): void {
  deps.log.add({ id: deps.idgen.newId(), atIso: deps.clock.now().toISOString(), taskId: draft.taskId, kind: "jira_comment", draftId: draft.id, contentHash: draft.hash, length: draft.body.length, outcome, path, remoteId });
}

/**
 * Sends a draft to Jira. Call it only from the handler of the owner's approval
 * form: `hash` is the one in the owner's answer and must equal the stored
 * draft's, so an answer for other content never sends this one.
 */
export async function postApprovedComment(input: { draftId: string; hash: string }, deps: CommentDeps): Promise<CommentDraft> {
  const draft = deps.drafts.getDraft(input.draftId);
  if (draft === null) throw new DomainError("not_found", "Comment draft not found");
  if (draft.hash !== input.hash || commentContentHash(draft.taskId, draft.body) !== input.hash) throw new DomainError("invalid", "The approval does not match this comment");
  if (draft.state !== "pending" && draft.state !== "failed") throw new DomainError("conflict", "This comment was already " + draft.state);
  // Durable claim before any request: a concurrent or repeated approval is refused.
  if (!deps.drafts.claimDraft(draft.id)) throw new DomainError("conflict", "This comment is already being posted");
  try {
    const { issueKey, connectionId } = jiraTaskTarget(draft.taskId, deps);
    const result = await jiraClientFor(connectionId, deps).addComment(issueKey, draft.body);
    deps.drafts.finishDraft(draft.id, "submitted", result.id, deps.clock.now().toISOString());
    recordWriteEvent(draft, "submitted", "form", result.id, deps);
  } catch (error) {
    const state = failureState(error);
    deps.drafts.finishDraft(draft.id, state, null, deps.clock.now().toISOString());
    recordWriteEvent(draft, state, "form", null, deps);
    throw error;
  }
  return deps.drafts.getDraft(draft.id)!;
}

/** The owner confirmed in Jira that an unknown or failed comment is already there: no request is sent. */
export function markCommentPosted(input: { draftId: string; remoteId?: string }, deps: CommentDeps): CommentDraft {
  const draft = deps.drafts.getDraft(input.draftId);
  if (draft === null) throw new DomainError("not_found", "Comment draft not found");
  if (draft.state !== "unknown" && draft.state !== "failed") throw new DomainError("conflict", "This comment does not need resolution");
  deps.drafts.finishDraft(draft.id, "submitted", input.remoteId ?? null, deps.clock.now().toISOString());
  recordWriteEvent(draft, "marked_posted", "panel_or_rpc", input.remoteId ?? null, deps);
  return deps.drafts.getDraft(draft.id)!;
}

export function discardComment(input: { draftId: string }, deps: CommentDeps): void {
  const draft = deps.drafts.getDraft(input.draftId);
  if (draft === null) throw new DomainError("not_found", "Comment draft not found");
  if (draft.state === "submitted" || draft.state === "submitting") throw new DomainError("conflict", "This comment was already " + draft.state);
  recordWriteEvent(draft, "discarded", "panel_or_rpc", null, deps);
  deps.drafts.deleteDraft(draft.id);
}
