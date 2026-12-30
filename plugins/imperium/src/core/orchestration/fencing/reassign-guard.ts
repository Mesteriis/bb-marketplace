// Условия переназначения изменяющей задачи (P3D-04; ADR-0003 §6, data-schema.md §0a.7 №3 и №7).
// Чистая функция без БД: охрана стоит на СОЗДАНИИ новой попытки, а не на ребре `superseded`; фаза задачи на неё не влияет.
// Доказательства собирает вызывающий (события попытки, область записи, проверенное решение владельца); неподтверждённое — не доказательство.
// Без хранилища и времени: кандидат в `imperium-core::execution` (PR-05c).
import type { OwnerConfirmation, OwnerVerifier } from "../../ports/owner-verifier.ts";
import { canReassignSideEffecting, compareFence, type Fence } from "../../domain/invariants.ts";

export interface ReassignTask {
  readonly id: string;
  readonly sideEffecting: boolean;
  /** Политика не пишущей (исследовательской) задачи: переназначение по таймауту разрешено. */
  readonly reassignOnTimeout: boolean;
}

/**
 * Доказательство остановки прежней попытки (ADR-0003 §6(а)): закрытый перечень видов. Событие другого вида (например `fencing.result_late`)
 * доказательством не является, как бы ни был помечен его `confidence`.
 */
export interface StopEvidence {
  readonly kind: "thread_status" | "thread_removed_participant_revoked";
  /** Для `thread_status`: статус треда, сообщённый участником после reconnect; учитываются `idle`, `stopped`, `failed`. */
  readonly status?: string;
  readonly confidence: string;
}

export interface ReassignEvidence {
  /** Прежняя попытка: id и `execution_state`. */
  readonly oldAttemptId: string;
  readonly oldAttemptState: string;
  readonly stopConfirmations: readonly StopEvidence[];
  /** (б) область записи новой попытки; `null` — общей области нет. `oldEnvironmentId: null` — у прежней попытки не было environment (общая копия). */
  readonly isolation: {
    readonly branch: string; readonly environmentId: string; readonly oldBranch: string; readonly oldEnvironmentId: string | null;
    /** Fence новой попытки и прежней: имя ветки выводится из нового, а он обязан быть строго больше прежнего. */
    readonly newFence: Fence; readonly oldFence: Fence;
  } | null;
}

export type ReassignVia = "owner_decision" | "stop_proven" | "isolated_scope" | "timeout_policy" | "no_effect_yet" | "attempt_finished";
export type ReassignDecision =
  | { readonly outcome: "allowed"; readonly via: ReassignVia }
  | { readonly outcome: "denied"; readonly code: "reassign_denied"; readonly reason: "no_stop_proof" | "owner_not_verified" };

/** Подтверждение остановки — только то, что наблюдали или сообщил участник; вывод по таймауту (`inferred`) и свёртка (`coalesced`) не в счёт. */
const PROVEN_CONFIDENCE: readonly string[] = ["observed", "reported", "reconciled"];
/** Состояния, в которых исполнитель мог начать внешний эффект или ещё идёт (data-schema.md §0a.7 №3), и конечные без подтверждения. */
const UNPROVEN_STATES: readonly string[] = ["dispatching", "running", "awaiting_input", "stop_requested", "lost", "unknown", "stopped", "failed_agent", "failed_infra", "superseded"];

const STOPPED_THREAD_STATUSES: readonly string[] = ["idle", "stopped", "failed"];
const statesStop = (c: StopEvidence): boolean => c.kind === "thread_removed_participant_revoked" || (c.kind === "thread_status" && STOPPED_THREAD_STATUSES.includes(c.status ?? ""));
const stopProven = (e: ReassignEvidence): boolean => e.stopConfirmations.some((c) => PROVEN_CONFIDENCE.includes(c.confidence) && statesStop(c));

function validFence({ epoch, attempt }: Fence): boolean {
  return Number.isSafeInteger(epoch) && epoch >= 0 && Number.isSafeInteger(attempt) && attempt >= 0;
}

/** (б): ветка в точности `imperium/<task>/<fence_epoch>.<fence_attempt>` новой попытки (закрытый перечень карточки), fence строго новее прежнего, environment отдельный. */
function isolated(task: ReassignTask, e: ReassignEvidence): boolean {
  const i = e.isolation;
  if (i === null || !validFence(i.oldFence) || !validFence(i.newFence)) return false;
  const expectedBranch = `imperium/${task.id}/${i.newFence.epoch}.${i.newFence.attempt}`;
  const ownBranch = i.branch === expectedBranch && i.branch !== i.oldBranch && compareFence(i.newFence, i.oldFence) === 1;
  return ownBranch && i.environmentId.trim() !== "" && i.environmentId !== i.oldEnvironmentId;
}

const DENIED: ReassignDecision = { outcome: "denied", code: "reassign_denied", reason: "no_stop_proof" };
const allowed = (via: ReassignVia): ReassignDecision => ({ outcome: "allowed", via });

function provenBy(task: ReassignTask, e: ReassignEvidence): ReassignVia | null {
  if (stopProven(e)) return "stop_proven";
  return isolated(task, e) ? "isolated_scope" : null;
}

/** Переназначение: пишущая задача — `canReassignSideEffecting` домена (одно правило); не пишущая без доказательств — политика `reassign_on_timeout`. */
export function canReassign(task: ReassignTask, evidence: ReassignEvidence,
  token?: OwnerConfirmation, deps?: { readonly ownerVerifier: OwnerVerifier },
): ReassignDecision {
  const state = evidence.oldAttemptState;
  if (state === "queued" || state === "none") return allowed("no_effect_yet");
  if (state === "finished") return allowed("attempt_finished");
  if (!UNPROVEN_STATES.includes(state)) return DENIED;
  let via = provenBy(task, evidence);
  if (via === null && token !== undefined) {
    const binding = { taskId: task.id, attemptId: evidence.oldAttemptId, action: "reassign" } as const;
    if (!deps?.ownerVerifier.consume(token, binding)) {
      return { outcome: "denied", code: "reassign_denied", reason: "owner_not_verified" };
    }
    via = "owner_decision";
  }
  return decideReassignment(task, via);
}

function decideReassignment(task: ReassignTask, via: ReassignVia | null): ReassignDecision {
  if (via === null && !task.sideEffecting) return task.reassignOnTimeout ? allowed("timeout_policy") : DENIED;
  const verdict = canReassignSideEffecting({
    sideEffecting: task.sideEffecting, oldAttemptProvenStopped: via === "stop_proven", isolatedWriteScope: via === "isolated_scope", ownerAcceptedRisk: via === "owner_decision",
  });
  return verdict.ok && via !== null ? allowed(via) : DENIED;
}
