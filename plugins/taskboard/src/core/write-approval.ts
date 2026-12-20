// Writes to external systems (Jira comments, and later worklogs) happen only
// after the owner answers a BB form. The form shows the exact content of a
// stored, immutable draft; the answer names the draft and its content hash, and
// the server accepts it once. Sends, doubtful-result marks, discards, declined
// and mismatched approvals leave a journal entry that holds a hash and a length,
// never the text. The journal says the BB form was used, not who answered it.
import { z } from "zod";
import { sha256Hex } from "./sha256.ts";
import { idSchema } from "./model.ts";
import { workStartSchema } from "./lifecycle.ts";

/** Renderer id of the owner's approval form, registered by the app. */
export const WRITE_APPROVAL_RENDERER = "taskboard-approve-write";
export const WRITE_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

export const WRITE_KINDS = ["jira_comment", "worklog", "jira_transition"] as const;

/** What the form shows the owner. */
const singleApprovalSchema = z
  .object({
    kind: z.enum(WRITE_KINDS),
    draftId: idSchema,
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    /** Jira issue key, or "Local task". */
    target: z.string().min(1).max(255),
    taskTitle: z.string().max(500),
    /** One line saying what will happen, e.g. "Post this comment to Jira". */
    headline: z.string().min(1).max(200),
    /** The exact text that will be sent (a worklog may have none). */
    body: z.string().max(4000),
  })
  .strict();

export const MAX_WORKLOG_BATCH = 50;
const batchApprovalSchema = z.object({
  kind: z.literal("worklog_batch"),
  draftId: idSchema,
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  rows: z.array(z.object({
    target: singleApprovalSchema.shape.target,
    taskTitle: singleApprovalSchema.shape.taskTitle,
    startedAtIso: workStartSchema,
    durationSeconds: z.number().int().min(1).max(31_536_000),
    body: singleApprovalSchema.shape.body,
  }).strict()).min(2).max(MAX_WORKLOG_BATCH),
}).strict();
export const approvalPayloadSchema = z.union([singleApprovalSchema, batchApprovalSchema]);
export type ApprovalPayload = z.infer<typeof approvalPayloadSchema>;

/** What the owner's answer carries back: the draft and the hash they saw. */
export const approvalDecisionSchema = z.object({ draftId: idSchema, hash: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;

/** Hash of the exact content that will be sent, bound to its task. */
export function commentContentHash(taskId: string, body: string): string {
  return sha256Hex(JSON.stringify({ taskId, body }));
}

export const WRITE_OUTCOMES = ["submitted", "failed", "unknown", "marked_posted", "discarded", "declined", "mismatch"] as const;
export const WRITE_PATHS = ["form", "panel_or_rpc"] as const;

export const writeLogEntrySchema = z
  .object({
    id: idSchema,
    atIso: z.string().min(1),
    taskId: idSchema,
    kind: z.enum(WRITE_KINDS),
    draftId: idSchema,
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    length: z.number().int().min(0),
    outcome: z.enum(WRITE_OUTCOMES),
    /** How it arrived: the BB approval form, or the panel/RPC (which the plugin cannot tell apart). */
    path: z.enum(WRITE_PATHS),
    remoteId: z.string().max(200).nullable(),
  })
  .strict();
export type WriteLogEntry = z.infer<typeof writeLogEntrySchema>;
