import { z } from "zod";

// Единый машинный словарь состояний — data-schema.md §0. Русские подписи живут в i18n.
export const TASK_PHASES = ["inbox", "analysis", "ready", "work", "review", "accepted", "archived", "cancelled"] as const;
export type TaskPhase = (typeof TASK_PHASES)[number];

export const TASK_AVAILABILITY = ["runnable", "blocked", "waiting_decision", "needs_context", "paused", "unknown"] as const;
export type TaskAvailability = (typeof TASK_AVAILABILITY)[number];

export const EXECUTION_STATES = [
  "none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "stopped",
  "finished", "failed_agent", "failed_infra", "lost", "unknown", "superseded",
] as const;
export type ExecutionState = (typeof EXECUTION_STATES)[number];

export const BLOCK_REASONS = [
  "dependency_open", "decision_pending", "context_missing", "no_executor", "node_unreachable",
  "node_incompatible", "node_draining", "model_unavailable", "skill_missing", "mcp_tool_missing",
  "auth_expired", "budget_exceeded", "paused_by_owner", "paused_unverified", "unknown_attempt_state",
  "acceptance_pending", "controller_unavailable", "policy_denied", "config_violation",
  "enforcement_unavailable", "node_quarantined", "approval_required", "write_scope_conflict", "safe_mode",
] as const;
export type BlockReason = (typeof BLOCK_REASONS)[number];

export const EVIDENCE_LEVELS = ["claimed", "found_in_code", "verified_by_run", "unverified"] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];
export const EVIDENCE_RESULTS = ["pass", "fail", "not_run", "blocked", "inconclusive"] as const;
export type EvidenceResult = (typeof EVIDENCE_RESULTS)[number];

export const EVENT_CONFIDENCE = ["observed", "reported", "reconciled", "inferred", "coalesced"] as const;
export type EventConfidence = (typeof EVENT_CONFIDENCE)[number];

export const ASSIGNMENT_STATES = ["offered", "accepted", "active", "completed", "withdrawn", "superseded"] as const;
export type AssignmentState = (typeof ASSIGNMENT_STATES)[number];
/** Живые состояния: у задачи не больше одного такого назначения (data-schema.md §3). */
export const LIVE_ASSIGNMENT_STATES: readonly AssignmentState[] = ["offered", "accepted", "active"];

export const HANDOFF_STATES = ["awaiting_acceptance", "accepted", "unavailable", "failed"] as const;
export type HandoffState = (typeof HANDOFF_STATES)[number];

/** Только `accepted` — успех; `archived` и `cancelled` успехом не считаются. */
export const isSuccess = (phase: TaskPhase): boolean => phase === "accepted";

/** Старые значения ADR-0003/0005 → словарь §0. `failed` раскрывается в два значения. */
const LEGACY: Readonly<Record<string, readonly ExecutionState[]>> = {
  created: ["queued"],
  waiting: ["awaiting_input"],
  stopping: ["stop_requested"],
  succeeded: ["finished"],
  failed: ["failed_agent", "failed_infra"],
  abandoned: ["superseded"],
};
export function legacyExecutionState(old: string): readonly ExecutionState[] | null {
  return Object.hasOwn(LEGACY, old) ? (LEGACY[old] ?? null) : null;
}

/** §0a.3: причины блокировки по значениям `availability`; разбивают `BLOCK_REASONS` без пересечений. */
export const BLOCK_REASONS_BY_AVAILABILITY: Readonly<Record<TaskAvailability, readonly BlockReason[]>> = {
  runnable: [],
  blocked: [
    "dependency_open", "no_executor", "node_unreachable", "node_incompatible", "node_draining", "model_unavailable",
    "skill_missing", "mcp_tool_missing", "auth_expired", "budget_exceeded", "controller_unavailable", "policy_denied",
    "config_violation", "enforcement_unavailable", "node_quarantined", "write_scope_conflict",
  ],
  waiting_decision: ["decision_pending", "approval_required", "acceptance_pending"],
  needs_context: ["context_missing"],
  paused: ["paused_by_owner", "paused_unverified"],
  unknown: ["unknown_attempt_state", "safe_mode"],
};

/** Непустая строка без одних пробелов: «нет значения» выражается только null/отсутствием (§0a.6 п.5). */
export const ref = z.string().refine((s) => s.trim().length > 0, { message: "Пустая строка недопустима." });

/** Колонки, общие для всех таблиц (data-schema.md, «Соглашения»). */
export const auditColumns = {
  created_at: z.number().int().nonnegative(),
  updated_at: z.number().int().nonnegative(),
  created_by: ref,
};
export const nullableText = ref.nullable().optional();
