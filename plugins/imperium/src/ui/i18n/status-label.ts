import {
  AVAILABILITIES, BLOCK_REASONS, EXECUTION_STATES, PHASES,
  type Availability, type BlockReason, type ExecutionState, type Phase,
} from "../../core/i18n/index.ts";
import { t } from "./translator.ts";

/** The task fields a label is computed from; machine values, never localized (data-schema.md §0b.2). */
export interface TaskStatusInput {
  readonly phase: Phase;
  readonly availability: Availability;
  /** State of the current attempt; "none" when there is none. */
  readonly executionState: ExecutionState;
  readonly blockReason: BlockReason | null;
  /** Independent check passed (computed by `quality`, §0b.3); null when it could not be read. */
  readonly reviewComplete: boolean | null;
  /** Every mandatory criterion has verified evidence (§0b.3). */
  readonly evidenceComplete: boolean;
}

function assertKnown<T extends string>(field: string, list: readonly T[], value: string): asserts value is T {
  if (!(list as readonly string[]).includes(value)) throw new Error(`statusLabel: неизвестное значение ${field} «${value}»`);
}

/**
 * One summary label per task: the first matching item of data-schema.md §0b.2.
 * 1 unknown → 2 lost → 3 paused → 4 blocked → 5 review+acceptance_pending → 6 waiting_decision →
 * 7 needs_context → 8 review and accepted by their stage → 9 running → 10 phase. The input is not modified.
 */
export function statusLabel(task: TaskStatusInput): string {
  assertKnown("phase", PHASES, task.phase);
  assertKnown("availability", AVAILABILITIES, task.availability);
  assertKnown("executionState", EXECUTION_STATES, task.executionState);
  if (task.blockReason !== null) assertKnown("blockReason", BLOCK_REASONS, task.blockReason);

  if (task.availability === "unknown" || task.executionState === "unknown") return t("status.label.unknown");
  if (task.executionState === "lost") return t("status.label.lost");
  if (task.availability === "paused") {
    if (task.blockReason === "paused_by_owner") return t("status.blockReason.paused_by_owner");
    if (task.blockReason === "paused_unverified") return t("status.blockReason.paused_unverified");
    return t("status.label.paused");
  }
  if (task.availability === "blocked") return t("status.label.blocked");
  return workflowLabel(task);
}

/** Rules 5–10 of data-schema.md §0b.2, after availability and connection overrides. */
function workflowLabel(task: TaskStatusInput): string {
  if (task.phase === "review" && task.blockReason === "acceptance_pending") return t("status.label.review_missing");
  if (task.availability === "waiting_decision") return t("status.label.waiting_decision");
  if (task.availability === "needs_context") return t("status.label.needs_context");
  // A handed-over task keeps its attempt running until acceptance: in these two stages the stage names the task (D1104).
  if (task.executionState === "running" && task.phase !== "review" && task.phase !== "accepted") return t("status.label.running");
  if (task.phase === "review") {
    const reviewed = task.reviewComplete;
    if (reviewed === null) return t("status.label.unknown");
    return reviewed && task.evidenceComplete ? t("status.label.ready_for_acceptance") : t("status.label.review_missing");
  }
  return t(`status.phase.${task.phase}`);
}
