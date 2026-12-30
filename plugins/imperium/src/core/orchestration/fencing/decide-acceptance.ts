// Правило приёма результата — чистая функция «факты → решение» (P3D-04; ADR-0003 §5, §9; кандидат в `imperium-core::execution`, PR-05c).
// Без хранилища, портов и времени: факты читает и решение применяет `accept-result.ts`. Права менять текущую работу решает шлюз
// `authorizeCurrentWork` (P3D-02b, D55); здесь только то, чего шлюз не проверяет: дубль, закрытая задача, пауза, допустимость исхода.
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import { LIVE_ASSIGNMENT_STATES, type ExecutionState } from "../../domain/vocab.ts";
import { authorizeCurrentWork, type CurrentWorkFacts, type LateResponseReason } from "../dispatch/current-work.ts";

export type AcceptedOutcome = "finished" | "failed_agent";
/**
 * Факты приёма = факты шлюза плюс два, которых у шлюза нет: СОБСТВЕННОЕ назначение попытки (`attempt.assignment_id`, а не назначение конверта)
 * и ранее принятый результат этой попытки с теми же ссылками и fence (запись о первом приёме, `fencing.result_accepted`).
 */
export type AcceptanceFacts = CurrentWorkFacts & {
  readonly ownAssignment: { readonly id: string; readonly state: string } | null;
  readonly acceptedBefore: { readonly outcome: string; readonly epoch: number } | null;
};

/** Причины шлюза плюс одна своя: состояние попытки не допускает заявленное завершение (data-schema.md §0a.2). */
export type LateReason = LateResponseReason | "state_forbids_completion";

export type AcceptanceDecision =
  | { readonly kind: "accept" }
  /** Повторная доставка уже принятого результата: ничего не меняется и не пишется. */
  | { readonly kind: "duplicate" }
  /** Результат не принят; `ownershipLost` — попытка перестала быть владельцем (только тогда ей ставится `late=1`). */
  | { readonly kind: "late"; readonly reason: LateReason; readonly ownershipLost: boolean };


/**
 * Попытка утратила владение — по сохранённым связям, независимо от причины отказа: задача указывает на другую попытку, попытка заменена
 * (`superseded`) или её СОБСТВЕННОЕ назначение больше не действует. Ошибка конверта (чужое назначение, чужой fence) владение не меняет.
 */
function lostOwnership(f: AcceptanceFacts): boolean {
  const { task, attempt, ownAssignment } = f;
  if (task === null || attempt === null) return false;
  if (task.current_attempt_id !== attempt.id || attempt.state === "superseded") return true;
  return ownAssignment !== null && !LIVE_ASSIGNMENT_STATES.includes(ownAssignment.state as never);
}

const late = (f: AcceptanceFacts, reason: LateReason): AcceptanceDecision => ({ kind: "late", reason, ownershipLost: lostOwnership(f) });

/**
 * Дубль — только повтор РАНЕЕ ПРИНЯТОГО результата той же попытки того же назначения: совпали attempt_id, assignment_id, epoch, fence и исход.
 * Совпадение одного лишь состояния попытки дублем не считается (оно могло быть выставлено по таймауту, `inferred`).
 */
function isDuplicate(f: AcceptanceFacts, outcome: AcceptedOutcome): boolean {
  const { attempt, acceptedBefore: prior, response: r } = f;
  if (prior === null || attempt === null) return false;
  const sameRefs = attempt.id === r.attempt_id && attempt.assignment_id === r.assignment_id;
  const sameFence = attempt.fence_epoch === r.fence_epoch && attempt.fence_attempt === r.fence_attempt;
  return sameRefs && sameFence && prior.epoch === r.epoch && prior.outcome === outcome;
}

export function decideAcceptance(facts: AcceptanceFacts, outcome: AcceptedOutcome): AcceptanceDecision {
  if (isDuplicate(facts, outcome)) return { kind: "duplicate" };
  // P3D-02c: здесь шлюзу передаётся вид записи `write: { kind: "result" }` (факты получат `task.phase`); до слияния P3D-02c закрытая задача и пауза не отсекаются.
  const gate = authorizeCurrentWork(facts);
  if (!gate.allow) return late(facts, gate.reason);
  return transitionAttempt(facts.attempt!.state as ExecutionState, outcome).ok ? { kind: "accept" } : late(facts, "state_forbids_completion");
}
