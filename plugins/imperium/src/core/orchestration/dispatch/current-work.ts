// Шлюз права менять ТЕКУЩУЮ работу после ожидания хоста (P3D-02b; ADR-0003 §5, ADR-0005 §1 п.5, data-schema.md §0a.3).
// Две чистые функции — `authorizeCurrentWork` и `blockPrecedence` — без БД и портов: вход и выход простые данные, чтобы
// правило переносилось в `imperium-core::execution` без пересказа. Чтение фактов и запись — `changeCurrentWork` ниже:
// единственное место, где код диспетчеризации меняет задачу и состояние её попытки после `await` хоста.
import { metaGet } from "./meta-marks.ts";
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import { LIVE_ASSIGNMENT_STATES, type BlockReason, type ExecutionState, type TaskAvailability } from "../../domain/vocab.ts";
import { retiredCardSince } from "../../storage/uncertain-card-launch.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

export interface CurrentWorkFacts {
  readonly write: { readonly kind: "history" | "escalation" | "result" };
  readonly task: {
    readonly phase: string;
    readonly id: string;
    readonly rev: number;
    readonly current_attempt_id: string | null;
    readonly current_assignment_id: string | null;
    readonly availability: string;
    readonly block_reason: string | null;
  } | null;
  readonly attempt: {
    readonly id: string;
    readonly state: string;
    readonly assignment_id: string;
    readonly fence_epoch: number;
    readonly fence_attempt: number;
  } | null;
  readonly assignment: { readonly id: string; readonly state: string; readonly epoch: number } | null;
  /** Чем ответ хоста был порождён: ссылки и числа записи `remote_dispatch` на момент отправки. */
  readonly response: {
    readonly attempt_id: string;
    readonly assignment_id: string;
    readonly epoch: number;
    readonly fence_epoch: number;
    readonly fence_attempt: number;
  };
}

/** Порядок фиксирован: первая сработавшая причина и есть ответ. */
export const LATE_RESPONSE_REASONS = ["task_not_found", "task_closed", "stale_attempt", "superseded_assignment", "attempt_terminal", "stale_epoch", "stale_fence", "task_paused"] as const;
export type LateResponseReason = (typeof LATE_RESPONSE_REASONS)[number];
export type CurrentWorkDecision = { readonly allow: true } | { readonly allow: false; readonly reason: LateResponseReason };

/** Состояния попытки, из которых переход ещё возможен (data-schema.md §0a.2): всё конечное и любая незнакомая строка — отказ (fail-closed). */
const OPEN_ATTEMPT_STATES: readonly string[] = ["none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "lost", "unknown"];

type Present = CurrentWorkFacts & { readonly task: NonNullable<CurrentWorkFacts["task"]> };

const attemptIsCurrent = (f: Present): boolean => f.task.current_attempt_id === f.response.attempt_id && f.attempt !== null && f.attempt.id === f.response.attempt_id;
const assignmentIsCurrent = (f: Present): boolean =>
  f.task.current_assignment_id === f.response.assignment_id && f.attempt?.assignment_id === f.response.assignment_id &&
  f.assignment !== null && f.assignment.id === f.response.assignment_id && LIVE_ASSIGNMENT_STATES.includes(f.assignment.state as never);
const attemptIsOpen = (f: Present): boolean => f.attempt !== null && OPEN_ATTEMPT_STATES.includes(f.attempt.state);
const epochMatches = (f: Present): boolean => f.assignment !== null && f.assignment.epoch === f.response.epoch;
const fenceMatches = (f: CurrentWorkFacts): boolean => f.attempt !== null && f.attempt.fence_epoch === f.response.fence_epoch && f.attempt.fence_attempt === f.response.fence_attempt;

/** Порядок фиксирован (после `task_not_found`): первая не выполненная проверка и есть причина отказа. */
const CHECKS: readonly (readonly [LateResponseReason, (f: Present) => boolean])[] = [
  ["task_closed", f => !CLOSED_PHASES.includes(f.task.phase)],
  ["stale_attempt", attemptIsCurrent], ["superseded_assignment", assignmentIsCurrent], ["attempt_terminal", attemptIsOpen], ["stale_epoch", epochMatches], ["stale_fence", fenceMatches],
  ["task_paused", f => f.write.kind !== "result" || f.task.availability !== "paused"],
];

/** Можно ли ответу хоста, полученному после ожидания, менять текущую работу задачи. Чистая функция. */
export function authorizeCurrentWork(facts: CurrentWorkFacts): CurrentWorkDecision {
  if (facts.write.kind === "history") return { allow: true };
  return checkWrite(facts);
}

function checkWrite(facts: CurrentWorkFacts, exception?: "task_closed" | "attempt_terminal"): CurrentWorkDecision {
  if (facts.task === null) return { allow: false, reason: "task_not_found" };
  const present = facts as Present;
  const failed = CHECKS.find(([reason, holds]) => reason !== exception && !holds(present));
  return failed === undefined ? { allow: true } : { allow: false, reason: failed[0] };
}

export interface BlockState {
  readonly availability: string;
  readonly block_reason: string | null;
}

/**
 * Старшинство причин по data-schema.md §0a.3 п.2, от старшей к младшей: пауза (`paused_*`, ставится только командой) › `unknown` ›
 * `waiting_decision` › `blocked` › `needs_context`; внутри группы — порядок перечисления документа.
 */
export const BLOCK_PRECEDENCE: readonly string[] = [
  "paused_by_owner", "paused_unverified",
  "unknown_attempt_state", "safe_mode",
  "approval_required", "decision_pending", "acceptance_pending",
  "dependency_open", "no_executor", "node_unreachable", "node_incompatible", "node_draining", "model_unavailable", "skill_missing", "mcp_tool_missing",
  "auth_expired", "budget_exceeded", "controller_unavailable", "policy_denied", "config_violation", "enforcement_unavailable", "node_quarantined", "write_scope_conflict",
  "context_missing",
];
/** Место группы, если причина вне таблицы (несогласованная строка): самая младшая причина группы. */
const GROUP_FALLBACK: Readonly<Record<string, string>> = { paused: "paused_unverified", unknown: "safe_mode", waiting_decision: "acceptance_pending", blocked: "write_scope_conflict", needs_context: "context_missing" };

/** Номер места в старшинстве: меньше — старше; `Infinity` — блокировки нет. */
function precedenceOf(b: BlockState): number {
  const reason = b.block_reason !== null && BLOCK_PRECEDENCE.includes(b.block_reason) ? b.block_reason : GROUP_FALLBACK[b.availability];
  const at = reason === undefined ? -1 : BLOCK_PRECEDENCE.indexOf(reason);
  return at < 0 ? Number.POSITIVE_INFINITY : at;
}

/**
 * Новая причина заменяет текущую, только если она СТРОГО старше по `BLOCK_PRECEDENCE`: равная, та же или младшая причина текущую не затирает;
 * «нет блокировки» (`runnable`) ничего не снимает. Чистая функция.
 */
export function blockPrecedence(current: BlockState, proposed: BlockState): "keep" | "replace" {
  return precedenceOf(proposed) < precedenceOf(current) ? "replace" : "keep";
}

export interface CurrentWorkResponse {
  readonly attempt_id: string;
  readonly assignment_id: string;
  readonly epoch: number;
  readonly fence_epoch: number;
  readonly fence_attempt: number;
}

export interface CurrentWorkChange {
  readonly kind?: "result" | "escalation";
  /** Целевое состояние попытки; недопустимый переход словаря §0a.2 молча пропускается (как у принятого кода). */
  readonly attemptTo?: ExecutionState;
  readonly block?: { readonly availability: TaskAvailability; readonly reason: BlockReason };
  /** Снять блок, поставленный той же сверкой: пишется, только если у задачи сейчас ровно `from`; иначе задача не меняется. */
  readonly release?: { readonly from: BlockState; readonly to: BlockState };
}

/** Задача закрыта: новая блокировка ей не пишется (отмену или приёмку, случившуюся во время ожидания, ответ хоста не отменяет). */
const CLOSED_PHASES: readonly string[] = ["accepted", "archived", "cancelled"];

export type CurrentWorkResult =
  /** `replaced` — причина, которую вытеснил новый блок; нет поля — задача была свободна. */
  | { readonly allow: true; readonly attemptMoved: boolean; readonly blockWritten: boolean; readonly replaced?: BlockState }
  | { readonly allow: false; readonly reason: LateResponseReason };

/** Читает факты внутри единицы работы `tx`: сверка идёт на свежих значениях, а не на тех, что были до ожидания хоста. */
export function readCurrentWorkFacts(tx: Tx, response: CurrentWorkResponse, write: CurrentWorkFacts["write"] = { kind: "escalation" }): CurrentWorkFacts {
  const attempt = tx.get<{ id: string; execution_state: string; assignment_id: string; fence_epoch: number; fence_attempt: number; task_id: string }>(
    "SELECT id, execution_state, assignment_id, fence_epoch, fence_attempt, task_id FROM execution_attempt WHERE id = ?", [response.attempt_id],
  );
  const task = attempt === undefined ? undefined : tx.get<{ id: string; rev: number; phase: string; current_attempt_id: string | null; current_assignment_id: string | null; availability: string; block_reason: string | null }>(
    "SELECT id, rev, phase, current_attempt_id, current_assignment_id, availability, block_reason FROM task WHERE id = ?", [attempt.task_id],
  );
  const assignment = tx.get<{ id: string; state: string; epoch: number }>("SELECT id, state, epoch FROM assignment WHERE id = ?", [response.assignment_id]);
  return {
    write,
    task: task ?? null,
    attempt: attempt === undefined ? null : { id: attempt.id, state: attempt.execution_state, assignment_id: attempt.assignment_id, fence_epoch: attempt.fence_epoch, fence_attempt: attempt.fence_attempt },
    assignment: assignment ?? null,
    response,
  };
}

type Facts = ReturnType<typeof readCurrentWorkFacts>;

function writeBlock(tx: Tx, facts: Pick<Facts, "task">, change: CurrentWorkChange, now: number): boolean {
  const task = facts.task!;
  const release = change.release;
  if (release !== undefined && task.availability === release.from.availability && task.block_reason === release.from.block_reason) {
    tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { availability: release.to.availability, block_reason: release.to.block_reason, updated_at: now } });
    return true;
  }
  if (change.block === undefined) return false;
  const proposed = { availability: change.block.availability, block_reason: change.block.reason };
  if (blockPrecedence(task, proposed) !== "replace") return false;
  tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { availability: proposed.availability, block_reason: proposed.block_reason, updated_at: now } });
  return true;
}

function moveAttemptState(tx: Tx, attempt: NonNullable<CurrentWorkFacts["attempt"]>, to: ExecutionState | undefined, now: number): boolean {
  if (to === undefined || attempt.state === to || !transitionAttempt(attempt.state as ExecutionState, to).ok) return false;
  const rev = tx.get<{ rev: number }>("SELECT rev FROM execution_attempt WHERE id = ?", [attempt.id])!.rev;
  tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: attempt.id }, rev, set: { execution_state: to, updated_at: now } });
  return true;
}

/**
 * Обычные изменения текущей работы проходят через changeCurrentWork. Защитная остановка и пересчёт
 * подтверждённой доставки используют общие проверки и функции записи этого модуля.
 */
export function changeCurrentWork(tx: Tx, response: CurrentWorkResponse, change: CurrentWorkChange, now: number): CurrentWorkResult {
  // Вызовы сверки без kind — эскалация. Завершение всегда проходит фильтр результата.
  const kind = change.kind === "result" || change.attemptTo === "finished" || change.attemptTo === "failed_agent" ? "result" : "escalation";
  const facts = readCurrentWorkFacts(tx, response, { kind });
  const decision = authorizeCurrentWork(facts);
  if (!decision.allow) return decision;
  return applyChange(tx, facts, change, now);
}

function applyChange(tx: Tx, facts: Facts, change: CurrentWorkChange, now: number): CurrentWorkResult {
  const attemptMoved = moveAttemptState(tx, facts.attempt!, change.attemptTo, now);
  const { availability, block_reason } = facts.task!;
  const blockWritten = writeBlock(tx, facts, change, now);
  return { allow: true, attemptMoved, blockWritten, ...(blockWritten && availability !== "runnable" ? { replaced: { availability, block_reason } } : {}) };
}

// Защитная остановка по ADR-0005 §1 п.5 сохраняется и после закрытия задачи.
// В этом случае разрешена только остановка своей попытки, без записи в задачу.
export function stopForModelMismatch(tx: Tx, response: CurrentWorkResponse, now: number): CurrentWorkResult {
  const facts = readCurrentWorkFacts(tx, response);
  const decision = authorizeCurrentWork(facts);
  if (decision.allow) {
    return applyChange(tx, facts, {
      attemptTo: "stopped", block: { availability: "blocked", reason: "model_unavailable" },
    }, now);
  }
  if (decision.reason !== "task_closed") return decision;
  const stop = checkWrite(facts, "task_closed");
  if (!stop.allow) return stop;
  return { allow: true, attemptMoved: moveAttemptState(tx, facts.attempt!, "stopped", now), blockWritten: false };
}

/** Закрывает только прежнюю попытку по её fence. Текущая работа и блокировки задачи при этом не меняются. */
export function finishRetiredAttempt(tx: Tx, response: CurrentWorkResponse, to: "failed_infra" | "stopped", now: number): boolean {
  const facts = readCurrentWorkFacts(tx, response);
  const attempt = facts.attempt;
  if (!facts.task || !attempt || attempt.assignment_id !== response.assignment_id || !fenceMatches(facts)
    || retiredCardSince(tx, attempt.id) === undefined || (to === "failed_infra" && attempt.state !== "unknown")) return false;
  return moveAttemptState(tx, attempt, to, now);
}

const DECISION: BlockState = { availability: "waiting_decision", block_reason: "decision_pending" };
/** Что вернуть вместо «неизвестно», пока открыт вопрос владельцу: прежний блок, если он не младше решения. */
const heldByQuestion = (previous: BlockState): BlockState => (blockPrecedence(previous, DECISION) === "replace" ? DECISION : previous);
const UNKNOWN: BlockState = { availability: "unknown", block_reason: "unknown_attempt_state" };

/**
 * P3D-03f: попытку с вопросом `attempt.thread_gone` остановила проверка треда, поэтому обычный шлюз снять «неизвестно» не даст.
 * Пока вопрос открыт, задача переходит в ожидание решения, после закрытия возвращается прежнее состояние — вечной «неизвестно»
 * не остаётся. Без такого вопроса `undefined`: действует обычный путь.
 */
export function releaseStoppedGoneThread(tx: Tx, response: CurrentWorkResponse, previous: BlockState, now: number): CurrentWorkResult | undefined {
  const facts = readCurrentWorkFacts(tx, response);
  if (facts.attempt?.state !== "stopped") return;
  const asked = tx.get<{ status: string }>("SELECT status FROM question WHERE id = ?", [`question:attempt.thread_gone:${response.attempt_id}`]);
  if (asked === undefined) return;
  const decision = checkWrite(facts, "attempt_terminal");
  if (!decision.allow) return decision;
  const to = asked.status === "open" ? heldByQuestion(previous) : previous;
  return { allow: true, attemptMoved: false, blockWritten: writeBlock(tx, facts, { release: { from: UNKNOWN, to } }, now) };
}

const DECISION_HELD: BlockState = { availability: "waiting_decision", block_reason: "decision_pending" };
const FREE: BlockState = { availability: "runnable", block_reason: null };
const DEPENDENCY: BlockState = { availability: "blocked", block_reason: "dependency_open" };

/** Отметка: что стояло на задаче до того, как пропавший тред потребовал решения. */
export const heldMark = (attemptId: string): string => `gone_held:${attemptId}`;

/** Зависимость, чей результат ещё не принят (data-schema §0a.3); `discovered_from` не блокирует. */
const dependencyOpen = (tx: Tx, taskId: string): boolean =>
  tx.get(`SELECT 1 FROM task_dependency d LEFT JOIN task t ON t.id = d.depends_on_task_id WHERE d.task_id = ? AND d.kind IS NOT 'discovered_from'
    AND NOT (coalesce(t.phase, '') = 'accepted' OR (coalesce(t.phase, '') = 'archived'
      AND EXISTS (SELECT 1 FROM acceptance a WHERE a.task_id = t.id AND a.result = 'pass'))) LIMIT 1`, [taskId]) !== undefined;

/** Причина после решённого вопроса: открытая зависимость — по нынешним фактам, прочее — как стояло (T1565). */
function after(saved: BlockState, open: boolean): BlockState {
  if (open) return DEPENDENCY;
  return saved.block_reason === DEPENDENCY.block_reason ? FREE : saved;
}

/**
 * T1564: остановка доказана, вопрос о пропавшем треде закрыт — задача не ждёт решения, если её не держит другой открытый
 * вопрос. Пишется по задаче: попытка могла уже не быть текущей (возврат).
 */
export function releaseAnsweredStop(tx: Tx, attemptId: string, taskId: string, now: number): void {
  const task = tx.get<NonNullable<Facts["task"]>>("SELECT id, rev, availability, block_reason FROM task WHERE id = ?", [taskId]);
  const held = tx.get("SELECT 1 FROM question q, json_each(q.blocks_json) t WHERE q.status = 'open' AND t.value = ?", [taskId]);
  if (task === undefined || held !== undefined) return;
  const mark = metaGet(tx, heldMark(attemptId));
  const saved = mark === undefined ? FREE : (JSON.parse(mark) as BlockState);
  writeBlock(tx, { task }, { release: { from: DECISION_HELD, to: after(saved, dependencyOpen(tx, taskId)) } }, now);
}

/** Подтверждение остановки этой попытки при её нынешнем fence — от хоста, участника либо сверки. */
export const stopProven = (reader: Pick<Tx, "get">, response: Pick<CurrentWorkResponse, "attempt_id" | "fence_epoch" | "fence_attempt">): boolean => reader.get(`SELECT 1 FROM event WHERE action='thread_status'
  AND result='confirmed' AND confidence IN ('observed','reported','reconciled') AND json_extract(payload_json,'$.attempt_id')=?
  AND json_extract(payload_json,'$.fence_epoch')=? AND json_extract(payload_json,'$.fence_attempt')=?`,
  [response.attempt_id, response.fence_epoch, response.fence_attempt]) !== undefined;

/**
 * P3D-05e (D865): остановка попытки доказана — неясная отправка в её тред значения не имеет. Возвращается прежний блок; открытый
 * вопрос о записи или о треде задачу держит. Без доказательства `undefined`: остановленная без подтверждения остаётся «неизвестно».
 */
export function releaseProvenStop(tx: Tx, response: CurrentWorkResponse, previous: BlockState, dispatchId: string, now: number): CurrentWorkResult | undefined {
  const facts = readCurrentWorkFacts(tx, response);
  if (facts.attempt?.state !== "stopped" || !stopProven(tx, response)) return;
  const decision = checkWrite(facts, "attempt_terminal");
  if (!decision.allow) return decision;
  const asked = tx.get("SELECT 1 FROM question WHERE id IN (?, ?) AND status='open'",
    [`question:duplicate_thread_needs_owner:${dispatchId}`, `question:attempt.thread_gone:${response.attempt_id}`]);
  const to = asked === undefined ? previous : heldByQuestion(previous);
  return { allow: true, attemptMoved: false, blockWritten: writeBlock(tx, facts, { release: { from: UNKNOWN, to } }, now) };
}

// Причину «неизвестно» называет журнал. Пуск с потерянным ответом оставил `dispatch.unknown`; любая иная причина — остановка,
// расхождение узла или модели, пропавший либо поддельный тред, неясная отправка в этот тред — свой след. Увиденный второй
// тред держит, пока удачное чтение не покажет, что живого второго нет, и пока открыт вопрос о нём (D992, D1027).
const LOST_SPAWN_ONLY = `SELECT 1 FROM execution_attempt a WHERE a.id=? AND a.execution_state='unknown'
  AND EXISTS (SELECT 1 FROM event WHERE correlation_id=? AND action='dispatch.unknown')
  AND NOT EXISTS (SELECT 1 FROM event WHERE action='stop.requested' AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.attempt_id') END=a.id)
  AND NOT EXISTS (SELECT 1 FROM event WHERE correlation_id=? AND action IN ('attempt.host_mismatch','dispatch.model_mismatch'))
  AND (NOT EXISTS (SELECT 1 FROM event WHERE correlation_id=? AND action IN ('dispatch.rivals_seen','dispatch.binding_conflict')
      UNION ALL SELECT 1 FROM question WHERE id IN ('question:duplicate_thread_needs_owner:'||?,'question:binding_conflict:'||?))
    OR (SELECT action FROM event WHERE correlation_id=? AND action IN ('dispatch.rivals_seen','dispatch.rivals_gone') ORDER BY seq DESC LIMIT 1)='dispatch.rivals_gone')
  AND NOT EXISTS (SELECT 1 FROM question WHERE (status='open' AND id IN ('question:duplicate_thread_needs_owner:'||?,'question:binding_conflict:'||?))
    OR id='question:attempt.thread_gone:'||a.id)
  AND NOT EXISTS (SELECT 1 FROM event e JOIN json_each(e.entity_refs_json) t WHERE e.action IN ('send.reconciliation_required','dispatch.metadata_anomaly')
    AND json_extract(t.value,'$.type')='thread' AND json_extract(t.value,'$.id')=?)`;

/**
 * P3D-03g: попытка «неизвестно» только потому, что ответ пуска потерян, а тред записи найден — она снова `dispatching`.
 * Фазу задачи, текущность попытки, назначение, эпоху и fence проверяет шлюз; отказ шлюза ничего не пишет.
 */
export function reviveLostSpawn(tx: Tx, response: CurrentWorkResponse, record: { readonly dispatch_id: string; readonly correlation_id: string }, thread: string, now: number): void {
  const lost = tx.get(LOST_SPAWN_ONLY, [response.attempt_id, record.correlation_id, record.correlation_id, record.correlation_id, record.dispatch_id, record.dispatch_id, record.correlation_id, record.dispatch_id, record.dispatch_id, thread]);
  if (lost !== undefined) changeCurrentWork(tx, response, { kind: "escalation", attemptTo: "dispatching" }, now);
}

// T655-03. Разрешение только на пересчёт, без перехода попытки. Доказательство относится
// к остановке именно этой привязки, а не просто к наличию ошибки в истории dispatch.
export function releaseConfirmedMismatch(tx: Tx, response: CurrentWorkResponse, nodeId: string, outboxId: string, now: number): CurrentWorkResult | undefined {
  const facts = readCurrentWorkFacts(tx, response);
  if (facts.attempt?.state !== "stopped") return;
  const previous = confirmedSendSnapshot(tx, response.attempt_id, nodeId, outboxId);
  if (!previous) return;
  const decision = checkWrite(facts, "attempt_terminal");
  if (!decision.allow) return decision;
  const model = { availability: "blocked", block_reason: "model_unavailable" };
  const to = blockPrecedence(previous, model) === "replace" ? model : previous;
  const release = { from: UNKNOWN, to };
  return { allow: true, attemptMoved: false, blockWritten: writeBlock(tx, facts, { release }, now) };
}

function confirmedSendSnapshot(tx: Tx, attemptId: string, nodeId: string, outboxId: string): BlockState | undefined {
  const previous = tx.get<{ value: string; questionOpen: number }>(`SELECT m.value,
      EXISTS (SELECT 1 FROM question q WHERE q.id IN ('question:duplicate_thread_needs_owner:' || d.dispatch_id,
        'question:attempt.thread_gone:' || a.id) AND q.status='open') AS questionOpen
    FROM meta m
    JOIN execution_attempt a ON a.id=json_extract(m.value,'$.attemptId')
    JOIN assignment s ON s.id=a.assignment_id AND s.task_id=a.task_id AND s.assignee_node_id=a.node_id
    JOIN remote_dispatch d ON d.attempt_id=a.id AND d.side='executor' AND d.assignment_id=s.id
    JOIN outbox o ON o.id=? AND o.kind='thread.send' AND o.state='done' AND o.last_error='present'
    JOIN event e ON e.correlation_id=d.correlation_id AND e.action='dispatch.model_mismatch'
    WHERE m.key=? AND a.id=? AND d.last_error_code='ModelMismatch'
      AND d.thread_node_id=? AND a.node_id=d.thread_node_id AND a.thread_node_id=d.thread_node_id
      AND a.thread_id=d.thread_id AND d.thread_id=json_extract(o.payload_json,'$.threadId')
      AND json_extract(e.payload_json,'$.stoppedTask')=a.task_id
      AND json_extract(e.payload_json,'$.assignment_id')=s.id AND json_extract(e.payload_json,'$.attempt_id')=a.id
      AND json_extract(e.payload_json,'$.epoch')=d.epoch AND d.epoch=s.epoch
      AND json_extract(e.payload_json,'$.fence_epoch')=d.fence_epoch AND d.fence_epoch=a.fence_epoch
      AND json_extract(e.payload_json,'$.fence_attempt')=d.fence_attempt AND d.fence_attempt=a.fence_attempt
      AND EXISTS (SELECT 1 FROM json_each(e.entity_refs_json) r WHERE json_extract(r.value,'$.type')='remote_dispatch'
        AND json_extract(r.value,'$.id')=d.dispatch_id)
      AND EXISTS (SELECT 1 FROM json_each(e.entity_refs_json) t WHERE json_extract(t.value,'$.type')='thread'
        AND json_extract(t.value,'$.id')=d.thread_node_id || ':' || d.thread_id)`,
    [outboxId, `send_block:${outboxId}`, attemptId, nodeId]);
  if (!previous) return;
  // Вопрос мог открыться уже после сохранения снимка, пока unknown был старше.
  const saved: BlockState = JSON.parse(previous.value);
  return previous.questionOpen ? heldByQuestion(saved) : saved;
}
