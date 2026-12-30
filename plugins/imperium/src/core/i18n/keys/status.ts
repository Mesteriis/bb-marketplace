// i18n area `status` (owner: P3A). Machine ids follow data-schema.md §0 and never depend on the locale;
// only the labels in src/ui/i18n/ru/status.ts do.
export const PHASES = ["inbox", "analysis", "ready", "work", "review", "accepted", "archived", "cancelled"] as const;
export const AVAILABILITIES = ["runnable", "blocked", "waiting_decision", "needs_context", "paused", "unknown"] as const;
export const EXECUTION_STATES = [
  "none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "stopped",
  "finished", "failed_agent", "failed_infra", "lost", "unknown", "superseded",
] as const;
export const BLOCK_REASONS = [
  "dependency_open", "decision_pending", "context_missing", "no_executor", "node_unreachable",
  "node_incompatible", "node_draining", "model_unavailable", "skill_missing", "mcp_tool_missing",
  "auth_expired", "budget_exceeded", "paused_by_owner", "paused_unverified", "unknown_attempt_state",
  "acceptance_pending", "controller_unavailable", "policy_denied", "config_violation",
  "enforcement_unavailable", "node_quarantined", "approval_required", "write_scope_conflict", "safe_mode",
] as const;
export const EVIDENCE_LEVELS = ["claimed", "found_in_code", "verified_by_run", "unverified"] as const;
export const EVIDENCE_RESULTS = ["pass", "fail", "not_run", "blocked", "inconclusive"] as const;
export const EVENT_CONFIDENCES = ["observed", "reported", "reconciled", "inferred", "coalesced"] as const;
// Six R06 labels plus the service labels of data-schema.md §0b.1 (unknown, lost, paused).
export const SUMMARY_LABELS = [
  "running", "waiting_decision", "blocked", "needs_context", "review_missing", "ready_for_acceptance",
  "unknown", "lost", "paused",
] as const;

export type Phase = (typeof PHASES)[number];
export type Availability = (typeof AVAILABILITIES)[number];
export type ExecutionState = (typeof EXECUTION_STATES)[number];
export type BlockReason = (typeof BLOCK_REASONS)[number];
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];
export type EvidenceResult = (typeof EVIDENCE_RESULTS)[number];
export type EventConfidence = (typeof EVENT_CONFIDENCES)[number];
export type SummaryLabel = (typeof SUMMARY_LABELS)[number];

type Prefixed<P extends string, I extends readonly string[]> = { [K in keyof I]: `${P}.${I[K] & string}` };

function prefixed<const P extends string, const I extends readonly string[]>(prefix: P, ids: I): Prefixed<P, I> {
  return ids.map((id) => `${prefix}.${id}`) as unknown as Prefixed<P, I>;
}

export const STATUS_KEYS = [
  ...prefixed("status.phase", PHASES),
  ...prefixed("status.availability", AVAILABILITIES),
  ...prefixed("status.execution", EXECUTION_STATES),
  ...prefixed("status.blockReason", BLOCK_REASONS),
  ...prefixed("status.evidenceLevel", EVIDENCE_LEVELS),
  ...prefixed("status.evidenceResult", EVIDENCE_RESULTS),
  ...prefixed("status.eventConfidence", EVENT_CONFIDENCES),
  ...prefixed("status.label", SUMMARY_LABELS),
] as const;

export type StatusKey = (typeof STATUS_KEYS)[number];
