// Чистые правила операций задач (P3B-04, возврат T576): допустимость перехода и паузы по снимку фактов, порядок причин блокировки.
// Без времени, хранилища и портов: вход и выход — простые данные, чтобы правило переносилось в Rust-ядро (PR-05) без пересказа.
// Чтение фактов, проверка права и запись остаются в обработчиках.
import { transitionTask, type TaskAvailability, type TaskPhase } from "../../domain/index.ts";

export interface BlockState {
  readonly availability: TaskAvailability;
  readonly block_reason: string | null;
}

/**
 * Старшинство причин блокировки (data-schema §0a.3 п.2, от старшей к младшей): паузы › unknown › waiting_decision › blocked › needs_context.
 * Литерал равен `BLOCK_PRECEDENCE` принятого шлюза P3D-02b (orchestration); application его не импортирует (ADR-0001), расхождение ловит
 * `tests/ops-precedence-parity.test.ts`.
 */
export const BLOCK_ORDER: readonly string[] = [
  "paused_by_owner", "paused_unverified",
  "unknown_attempt_state", "safe_mode",
  "approval_required", "decision_pending", "acceptance_pending",
  "dependency_open", "no_executor", "node_unreachable", "node_incompatible", "node_draining", "model_unavailable", "skill_missing", "mcp_tool_missing",
  "auth_expired", "budget_exceeded", "controller_unavailable", "policy_denied", "config_violation", "enforcement_unavailable", "node_quarantined", "write_scope_conflict",
  "context_missing",
];
const FREE: BlockState = { availability: "runnable", block_reason: null };

const rank = (b: BlockState): number => {
  const at = b.block_reason === null ? -1 : BLOCK_ORDER.indexOf(b.block_reason);
  return at < 0 ? Number.POSITIVE_INFINITY : at;
};

/** Причина после снятия паузы: старшая из вытесненных паузой; пустой список — фактов нет (`undefined`), молчаливого runnable нет. */
export function restoreBlock(displaced: readonly BlockState[]): BlockState | undefined {
  if (displaced.length === 0) return undefined;
  const best = displaced.reduce((a, b) => (rank(b) < rank(a) ? b : a));
  return rank(best) === Number.POSITIVE_INFINITY ? FREE : { availability: best.availability, block_reason: best.block_reason };
}

/** Причины, которые снятие паузы пересчитывает по текущим фактам; прочие (решения, контекст, узлы, режим) переносятся из записанного. */
const RECOMPUTED: readonly string[] = ["unknown_attempt_state", "dependency_open"];

export interface LiveFacts {
  /** Вытесненные паузой причины, записанные при постановке. */
  readonly saved: readonly BlockState[];
  /** Состояние текущей попытки задачи; `null` — попытки нет. */
  readonly attemptState: string | null;
  /** Есть зависимость от задачи, которая ещё не принята. */
  readonly dependencyOpen: boolean;
}

/** Кандидаты на причину после паузы: перенесённые из записанного плюс вычисленные сейчас (`unknown_attempt_state`, `dependency_open`); пусто — свободна. */
export function liveBlocks(f: LiveFacts): BlockState[] {
  const kept = f.saved.filter((b) => b.block_reason === null || !RECOMPUTED.includes(b.block_reason));
  const now: BlockState[] = [];
  if (f.attemptState === "unknown") now.push({ availability: "unknown", block_reason: "unknown_attempt_state" });
  if (f.dependencyOpen) now.push({ availability: "blocked", block_reason: "dependency_open" });
  const all = [...kept, ...now];
  return all.length > 0 ? all : [FREE];
}

export type PauseBy = "owner_signed" | "unverified";
export type PauseAction = "apply" | "upgrade" | "unchanged";

/** Пауза поверх текущего состояния: пауза владельца не понижается, повтор ничего не меняет, подпись неподписанной паузы — `upgrade`. */
export function pauseRule(current: BlockState, requested: PauseBy): PauseAction {
  if (current.availability !== "paused") return "apply";
  return current.block_reason === "paused_unverified" && requested === "owner_signed" ? "upgrade" : "unchanged";
}

export interface TransitionFacts {
  readonly from: TaskPhase;
  readonly to: TaskPhase;
  /** Есть применённый `change_request` той же кампании (§0a.7 №5). */
  readonly changeApplied: boolean;
  /** Текущая попытка задачи; `null` — попыток нет. Для `review→work` (§0a.7 №6). */
  readonly previousAttempt: { readonly state: string } | null;
}

export type TransitionDecision =
  | { readonly ok: true; readonly newAttempt: boolean }
  | { readonly ok: false; readonly code: "transition_not_available" | "transition_denied" | "change_request_required" | "attempt_still_open"; readonly params: Readonly<Record<string, string>> };

/** Состояния, в которых прежняя попытка доказанно закончена (§0a.7 №3: вывод по таймауту доказательством не служит). */
const ATTEMPT_ENDED: readonly string[] = ["finished", "stopped"];

const no = (code: Extract<TransitionDecision, { ok: false }>["code"], params: Record<string, string> = {}): TransitionDecision => ({ ok: false, code, params });
const yes = (newAttempt = false): TransitionDecision => ({ ok: true, newAttempt });

/**
 * Приёмка, отмена и архив — свои операции (право, качество, намерение остановки); `work→ready` — оркестрация (§0a.7 №7).
 */
const dedicated = (f: TransitionFacts): boolean => f.to === "accepted" || f.to === "cancelled" || f.to === "archived" || (f.from === "work" && f.to === "ready");

/** `review → accepted` — только операция `task.accept` (P7-06b). */
export const acceptRule = (from: TaskPhase): TransitionDecision => (from === "review" ? yes() : no("transition_denied", { from, to: "accepted" }));

export function transitionRule(f: TransitionFacts): TransitionDecision {
  if (dedicated(f)) return no("transition_not_available", { from: f.from, to: f.to });
  if (!transitionTask(f.from, f.to).ok) return no("transition_denied", { from: f.from, to: f.to });
  if (f.to === "analysis" && (f.from === "work" || f.from === "review")) return f.changeApplied ? yes() : no("change_request_required", { to: "analysis" });
  if (f.from === "review" && f.to === "work") return returnToWork(f.previousAttempt);
  return yes();
}

/** Доработка — всегда новая попытка: без прежней её создают из назначения, при невозможности операция откажет. */
function returnToWork(previous: TransitionFacts["previousAttempt"]): TransitionDecision {
  if (previous === null) return yes(true);
  return ATTEMPT_ENDED.includes(previous.state) ? yes(true) : no("attempt_still_open", { state: previous.state });
}
