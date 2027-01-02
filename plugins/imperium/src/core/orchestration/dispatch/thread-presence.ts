import { retiredCardSince } from "../../storage/uncertain-card-launch.ts";
import { conflictingThreadOwner } from "./card-launch.ts";
// P3D-03f: тред привязанной попытки пропал либо остановлен вне Империума. Классификация наблюдения и решение — чистая таблица;
// запись — одной транзакцией по свежим значениям. Второй тред без решения владельца не создаётся.
import type { ExecutionState } from "../../domain/vocab.ts";
import type { ThreadReadPort } from "../../ports/threads.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { archivedRow, turnOver } from "../stop/previous.ts";
import { confirmGone, idleCounts, stopSought } from "../stop/request-stop.ts";
import { authorizeCurrentWork, changeCurrentWork, finishRetiredAttempt, heldMark, readCurrentWorkFacts, reviveLostSpawn } from "./current-work.ts";
import { metaSet } from "./meta-marks.ts";
import { foreignModel, raiseQuestion, readDispatch, recordDispatchEvent, responseOf, storageRefusal, threadRefOf, type DispatchDeps, type DispatchResult, type DispatchRow } from "./registry.ts";

export type Observation =
  | { readonly kind: "snapshot"; readonly status: string; readonly archivedAt: number | null; readonly deletedAt: number | null; readonly model?: string | null }
  | { readonly kind: "not_found" }
  | { readonly kind: "unread" };

export type GoneReason = "not_found" | "deleted" | "archived" | "stopped_outside";

export type PresenceDecision =
  | { readonly kind: "none" }
  /** Остановку просили, и она состоялась: вопроса нет. */
  | { readonly kind: "stop_done"; readonly status: GoneReason | "stopping" }
  | { readonly kind: "gone"; readonly attemptTo: ExecutionState; readonly reason: GoneReason };

export interface PresenceFacts {
  readonly attemptState: string;
  readonly observation: Observation;
  /** Вопрос `attempt.thread_gone` по попытке уже есть, в любом статусе. */
  readonly asked: boolean;
  /** Есть требование остановки Империума этому треду. */
  readonly stopRequired: boolean;
}

/** Состояния попытки, в которых привязанный тред обязан быть на месте. */
const WATCHED: readonly string[] = ["dispatching", "running", "awaiting_input", "stop_requested", "lost", "unknown"];

const goneReason = (seen: Observation): GoneReason | undefined => {
  if (seen.kind === "not_found") return "not_found";
  if (seen.kind !== "snapshot") return undefined;
  if (seen.deletedAt !== null) return "deleted";
  return seen.archivedAt !== null ? "archived" : undefined;
};

/**
 * Строка 4: остановку просили — состоялась она, когда треда нет либо он останавливается. Архив ход сразу не
 * останавливает (BB даёт ему ещё полминуты), поэтому он доказательство только с законченным ходом (T1560).
 */
function stopRequested(seen: Observation, reason: GoneReason | undefined, stopping: boolean): PresenceDecision {
  if (reason === "archived" && !(seen.kind === "snapshot" && turnOver(seen.status))) return { kind: "none" };
  const status = reason ?? (stopping ? "stopping" as const : undefined);
  return status === undefined ? { kind: "none" } : { kind: "stop_done", status };
}

/** Таблица исходов карточки: побеждает первая подходящая строка. */
export function decidePresence(facts: PresenceFacts): PresenceDecision {
  const seen = facts.observation;
  if (seen.kind === "unread" || facts.asked) return { kind: "none" };
  const reason = goneReason(seen);
  const stopping = seen.kind === "snapshot" && seen.status === "stopping";
  if (facts.attemptState === "stop_requested") return stopRequested(seen, reason, stopping);
  if (reason !== undefined) return { kind: "gone", attemptTo: "lost", reason };
  return stopping && !facts.stopRequired ? { kind: "gone", attemptTo: "stopped", reason: "stopped_outside" } : { kind: "none" };
}

export interface PresenceDeps extends DispatchDeps {
  readonly threads: Pick<ThreadReadPort, "getThread" | "listThreads">;
}

interface Bound {
  readonly row: DispatchRow;
  readonly threadId: string;
  /** Остановка была принята до начала этого чтения: простой треда её подтверждает (T1552). */
  readonly idleProves: boolean;
}

const questionKey = (attemptId: string): string => `attempt.thread_gone:${attemptId}`;

const attemptStateOf = (tx: { get<T>(sql: string, params?: readonly (string | number | null)[]): T | undefined }, attemptId: string) =>
  tx.get<{ execution_state: string; thread_id: string | null; task_id: string }>("SELECT execution_state, thread_id, task_id FROM execution_attempt WHERE id = ?", [attemptId]);

const askedAlready = (tx: { get<T>(sql: string, params?: readonly (string | number | null)[]): T | undefined }, attemptId: string): boolean =>
  tx.get("SELECT 1 FROM question WHERE id = ?", [`question:${questionKey(attemptId)}`]) !== undefined;

/** Что известно до чтения треда: принятую позже остановку этот ответ не подтверждает (T1552). */
function readBefore(reader: SqlReader, attemptId: string) {
  const attempt = attemptStateOf(reader, attemptId);
  const lateStop = reader.get<{ state: string }>("SELECT state FROM outbox WHERE dedupe_key = ? AND state NOT IN ('failed','cancelled')",
    [`watch.stop:${attemptId}`])?.state;
  const sought = attempt !== undefined && (lateStop !== undefined || stopSought(reader, attemptId, attempt.execution_state));
  return {
    // Вопрос о треде не отменяет проверку просимой остановки: потерянную попытку она и закрывает (T1561).
    attempt, sought, lateStop: lateStop !== undefined, asked: !sought && askedAlready(reader, attemptId),
    idleProves: sought && (lateStop === "done" || idleCounts(reader, attemptId)),
  };
}

/** `stopping` — остановку просили: нечитаемый тред тогда ищут в архиве, иначе она не разойдётся никогда (T1560). */
async function observe({ threads }: PresenceDeps, threadId: string, stopping: boolean, lateStop: boolean): Promise<Observation> {
  const got = await threads.getThread({ threadId });
  if (!got.ok) {
    const missing = got.error.reason === "thread_not_found";
    if (missing && !lateStop) return { kind: "not_found" };
    if (lateStop) {
      // BB может скрыть из прямого чтения архивированный тред, пока его ход ещё идёт.
      const archived = await threads.listThreads({ threadIds: [threadId], archived: true, includeHidden: true });
      if (!archived.ok) return { kind: "unread" };
      const row = archived.value.find(thread => thread.id === threadId);
      if (row === undefined) return { kind: missing ? "not_found" : "unread" };
      return { kind: "snapshot", status: row.status, archivedAt: row.archivedAt, deletedAt: row.deletedAt };
    }
    const row = stopping ? await archivedRow(threads, threadId) : undefined;
    if (row === undefined) return { kind: "unread" };
    return { kind: "snapshot", status: row.status, archivedAt: row.archivedAt, deletedAt: row.deletedAt };
  }
  const { status, archivedAt, deletedAt, model } = got.value;
  return { kind: "snapshot", status, archivedAt, deletedAt, model };
}

/** Вслед за остановкой (T1552) «останавливается» ещё не простой: его принимают только проход сверки и событие хоста. */
const isStopping = (seen: Observation): boolean => seen.kind === "snapshot" && seen.status === "stopping";

/**
 * Читает тред привязанной записи и применяет таблицу. `gone` — вопрос о треде стоит (поставлен сейчас либо раньше), дальнейшие
 * проверки этого треда не нужны; `present` — тред на месте, не читался либо ничего не решено.
 */
export async function checkThreadPresence(deps: PresenceDeps, row: DispatchRow, followUp = false): Promise<DispatchResult<"present" | "gone">> {
  const bound = threadRefOf(row);
  const before = deps.uow.read((rd) => readBefore(rd, row.attempt_id));
  if (bound === null || before.attempt === undefined || !WATCHED.includes(before.attempt.execution_state)) return { ok: true, value: "present" };
  if (before.asked) return { ok: true, value: "gone" };
  const observation = await observe(deps, bound.threadId, before.sought, before.lateStop);
  if (followUp && isStopping(observation)) return { ok: true, value: "present" };
  const written = deps.uow.run((tx) => applyInTx(tx, deps, { row, threadId: bound.threadId, idleProves: before.idleProves }, observation));
  return written.ok ? { ok: true, value: written.value } : storageRefusal(written);
}

function applyInTx(tx: Tx, deps: PresenceDeps, was: Bound, observation: Observation): "present" | "gone" {
  const row = readDispatch(tx, was.row.dispatch_id);
  const attempt = attemptStateOf(tx, was.row.attempt_id);
  // Строка 1: за время чтения попытка перестала быть текущей либо сменились эпоха, fence или привязка.
  if (row?.state !== "bound" || row.thread_id !== was.threadId || attempt?.thread_id !== was.threadId) return "present";
  // Остановку подтверждает участок остановки: он проверяет привязку сам и допускает отменённую задачу.
  if (stopSought(tx, was.row.attempt_id, attempt.execution_state)) return stopDone(tx, deps, row, observation, was.idleProves);
  if (retiredCardSince(tx, row.attempt_id) !== undefined) {
    const reason = goneReason(observation);
    const ended = reason === "deleted" || reason === "not_found"
      || (observation.kind === "snapshot" && turnOver(observation.status) && (reason === "archived" || was.idleProves));
    if (ended && !conflictingThreadOwner(tx, deps, row, was.threadId) && finishRetiredAttempt(tx, responseOf(row), "stopped", deps.clock.now())) {
      recordDispatchEvent(tx, deps, row, row.rev, { action: "dispatch.late_stop_confirmed", result: "confirmed", confidence: "reconciled",
        threads: [{ nodeId: deps.nodeId, threadId: was.threadId }] });
    }
    return "present";
  }
  if (!authorizeCurrentWork(readCurrentWorkFacts(tx, responseOf(was.row))).allow) return "present";
  const decision = decidePresence({
    attemptState: attempt.execution_state, observation, asked: askedAlready(tx, row.attempt_id), stopRequired: stopRequired(tx, was.threadId),
  });
  const now = deps.clock.now();
  // Тред прочитан и на месте: привязка из прежней базы с попыткой «неизвестно» исправляется здесь же (P3D-03g).
  if (decision.kind === "none") {
    if (observation.kind === "snapshot" && !foreignModel(tx, row.dispatch_id, observation.model)) reviveLostSpawn(tx, responseOf(row), row, `${deps.nodeId}:${was.threadId}`, now);
    return "present";
  }
  if (decision.kind === "stop_done") return "present";
  return loseThread(tx, deps, { row, taskId: attempt.task_id, threadId: was.threadId }, decision);
}

interface Lost {
  readonly row: DispatchRow;
  readonly taskId: string;
  readonly threadId: string;
}

/** Сданной карточке не нужен вопрос о треде. Попытка всё равно получает исход наблюдения. */
function submittedCard(tx: Tx, taskId: string): boolean {
  return tx.get(
    "SELECT 1 FROM task t JOIN pipeline_card c ON c.task_id = t.id WHERE t.id = ? AND t.phase = 'review' AND (c.kind <> 'verify' OR c.verdict IS NOT NULL)",
    [taskId],
  ) !== undefined;
}

/** Пропажа треда блокирует только работу, которую ещё не сдали. */
function loseThread(tx: Tx, deps: PresenceDeps, { row, taskId, threadId }: Lost, decision: Extract<PresenceDecision, { kind: "gone" }>): "gone" {
  const now = deps.clock.now();
  const submitted = submittedCard(tx, taskId);
  const thread = { nodeId: deps.nodeId, threadId };
  const changed = changeCurrentWork(tx, responseOf(row), {
    attemptTo: decision.attemptTo,
    ...(submitted ? {} : { block: { availability: "waiting_decision", reason: "decision_pending" } }),
  }, now);
  if (submitted && !(changed.allow && changed.attemptMoved)) return "gone";
  if (!submitted) {
    // Что стояло на задаче до вопроса, вернётся после доказанной остановки (T1565).
    if (changed.allow && changed.replaced !== undefined) metaSet(tx, heldMark(row.attempt_id), JSON.stringify(changed.replaced), now, deps.createdBy);
    raiseQuestion(tx, deps, {
      key: questionKey(row.attempt_id), taskId, code: "attempt.thread_gone", text: `orchestration.thread_gone.${decision.reason}`,
      detail: { attemptId: row.attempt_id, dispatchId: row.dispatch_id, reason: decision.reason, thread },
    });
  }
  recordDispatchEvent(tx, deps, row, row.rev, {
    action: "attempt.thread_gone", result: decision.reason, confidence: "observed", threads: [thread],
    payload: { attempt_id: row.attempt_id, reason: decision.reason, thread, observed_at: now },
  });
  return "gone";
}

function stopDone(tx: Tx, deps: PresenceDeps, row: DispatchRow, observation: Observation, idleProves: boolean): "present" {
  const decision = decidePresence({ attemptState: "stop_requested", observation, asked: false, stopRequired: true });
  if (decision.kind === "stop_done") confirmGone(tx, deps, responseOf(row), decision.status, row.correlation_id);
  else if (idleProves && observation.kind === "snapshot" && observation.status === "idle") confirmGone(tx, deps, responseOf(row), "idle", row.correlation_id);
  return "present";
}

/** Намерение остановки этому треду, не отменённое и не отвергнутое: статус `stopping` — наш. */
function stopRequired(tx: Tx, threadId: string): boolean {
  return tx.get("SELECT 1 FROM outbox WHERE kind = 'thread.stop' AND json_extract(payload_json, '$.threadId') = ? AND state NOT IN ('failed', 'cancelled')", [threadId]) !== undefined;
}

/** События хоста, по которым тред читается раньше прохода; решение принимается только по чтению. */
const PRESENCE_EVENTS: readonly string[] = ["thread.archived", "thread.deleted", "experimental_thread.settled"];

/** `thread.idle` приходит после каждого хода: тред по нему читается только у останавливаемой попытки (T1552). */
const concerns = (deps: PresenceDeps, name: string, attemptId: string): boolean =>
  name !== "thread.idle" || deps.uow.read(rd => readBefore(rd, attemptId).sought);

export async function readOnThreadEvent(deps: PresenceDeps, event: { readonly name: string; readonly threadId: string }): Promise<DispatchResult<true>> {
  if (!PRESENCE_EVENTS.includes(event.name) && event.name !== "thread.idle") return { ok: true, value: true };
  const found = deps.uow.read((rd) => rd.get<{ dispatch_id: string }>(
    "SELECT dispatch_id FROM remote_dispatch WHERE state = 'bound' AND thread_node_id = ? AND thread_id = ?", [deps.nodeId, event.threadId]));
  const row = found === undefined ? undefined : deps.uow.read((rd) => readDispatch(rd, found.dispatch_id));
  if (row === undefined || !concerns(deps, event.name, row.attempt_id)) return { ok: true, value: true };
  const checked = await checkThreadPresence(deps, row);
  return checked.ok ? { ok: true, value: true } : checked;
}
