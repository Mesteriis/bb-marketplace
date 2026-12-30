import { canonicalJson } from "../../storage/hash-chain.ts";
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import type { OrchestrationKey } from "../../i18n/keys/orchestration.ts";
import { appendStopEvent } from "../../storage/journal.ts";
import type { IntentOrigin } from "../../storage/intent-origin.ts";
import { enqueue, type OutboxRow, type OutboxState } from "../../storage/outbox.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { changeCurrentWork, releaseAnsweredStop } from "../dispatch/current-work.ts";
import { releaseStoppedSends, supersedeGoneQuestion } from "../dispatch/registry.ts";
import type { DispatchOutcome, HostRefusal } from "../dispatcher/dispatcher.ts";
import { binding, current, isReturned, keys, parent, prefix, repeats, requirement, RETURNED, type Target } from "./address.ts";
import { delivery, historical, intent, issued, marker, originOf, proven, reconciledStop, retire, valid } from "./delivery.ts";
import { recordRefusal, refusalOf } from "./refusals.ts";
import { blockQueued, withdrawUnsent } from "./withdraw.ts";

export interface StopDeps {
  readonly nodeId: string;
  readonly clock: { now(): number };
  newId(): string;
}

// После отмены закрытая задача не меняется; прежняя попытка возврата уже не текущая. Разрешена только остановка самой попытки.
function move(tx: Tx, a: Target, to: "stop_requested" | "stopped", now: number) {
  if (!transitionAttempt(a.execution_state, to).ok) return false;
  if (a.phase !== "cancelled" && a.is_current) {
    const result = changeCurrentWork(tx, a, { attemptTo: to }, now);
    return result.allow && result.attemptMoved;
  }
  tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: a.attempt_id }, rev: a.rev,
    set: { execution_state: to, updated_at: now } });
  return true;
}

function result(outcome: "confirmed" | "stopping" | "unconfirmed") {
  return { outcome, i18n_key: `orchestration.stop.${outcome}` satisfies OrchestrationKey };
}

// Из lost/unknown разрешён прямой переход в stopped по доказательству (§0a.7 №4).
const awaitingProof = (a: Target) => ["stop_requested", "lost", "unknown"].includes(a.execution_state);

// Доказательство возможно только после начатого вызова: строка ещё в нём, доставлена либо исход неизвестен.
const PROVABLE: readonly OutboxState[] = ["inflight","done","unknown"];

function prepare(tx:Tx,a:Target,now:number) {
  if (a.execution_state === "stopped") return historical(tx,a);
  if (awaitingProof(a)) return true;
  if (!move(tx,a,"stop_requested",now)) return false;
  a.rev++;
  a.execution_state = "stop_requested";
  return true;
}

function previousJoin(tx:Tx, parentId:string, id:string) {
  return !!tx.get("SELECT 1 FROM event WHERE action='stop.joined' AND correlation_id=? AND json_extract(payload_json,'$.delivery')=?",[parentId,id]);
}

function newCancellation(tx:Tx,deps:StopDeps,a:Target,row:OutboxRow,cancellationId?:string) {
  if (cancellationId && parent(tx,a.task_id)?.state !== "cancelled" && !row.causationId && !previousJoin(tx,cancellationId,row.id)) {
    // Первая отмена после определённого отказа — новая выдача; к живой или неопределённой только присоединяется.
    if (row.state === "failed" || row.state === "cancelled") return true;
    marker(tx,a,deps.nodeId,deps.clock.now(),"stop.joined",cancellationId,{delivery:row.id});
  }
  return false;
}

/** Повторная выдача поверх отказа — только новой командой владельца (её идентификатор): внутренние причины отказ не повторяют. */
const repeatedBy = (row:OutboxRow,cause:StopCause) =>
  cause.kind === "command" && (row.state === "failed" || row.state === "cancelled") ? cause.commandId : undefined;

/** Готовый ответ по прежней строке; `cancellation` и `again` — нужна новая выдача. */
function existing(tx:Tx,deps:StopDeps,a:Target,row:OutboxRow,cause:StopCause,cancellationId?:string) {
  if (!valid(tx,a,row,deps.nodeId)) return result("unconfirmed");
  if (proven(tx,a,row)) {
    retire(tx,prefix(a),deps.clock.now());
    return result("confirmed");
  }
  if (newCancellation(tx,deps,a,row,cancellationId)) return "cancellation" as const;
  const again = repeatedBy(row,cause);
  if (again !== undefined) return {again};
  if (row.state === "pending" || row.state === "inflight") return {...result("unconfirmed"),outboxId:row.id};
  return result("unconfirmed");
}

/** Кто просит остановку, когда родителя `request_stop` нет: команда владельца либо внутренний шаг (D810). */
export type StopCause =
  | { readonly kind: "command"; readonly subjectKind: string; readonly subjectId: string; readonly commandId: string }
  | { readonly kind: "internal"; readonly step: string };

// Развёртывание родителя `request_stop` — `derived`: субъект читается по родителю, причина вызова тогда не нужна.
function causedBy(deps:StopDeps,cause:StopCause,cancellationId?:string): IntentOrigin {
  return cancellationId === undefined ? { ...cause, nodeId: deps.nodeId } : { kind: "derived", nodeId: deps.nodeId, parentOutboxId: cancellationId };
}

/** Ключ и причинность новой выдачи: повтор поверх отказа — свой ключ, без родителя. */
function addressed(pair:{stop:string;cancel:string},cancellationId?:string,again?:string) {
  if (again !== undefined) return {dedupeKey:repeats(pair.stop)+again};
  return cancellationId === undefined ? {dedupeKey:pair.stop} : {dedupeKey:pair.cancel,causationId:cancellationId};
}

function expand(tx:Tx,deps:StopDeps,a:Target,cause:StopCause,cancellationId?:string) {
  const pair = keys(tx,a);
  if (!pair) return result("unconfirmed");
  const prior = delivery(tx,a);
  const now = deps.clock.now();
  retire(tx,prefix(a),now,prior?.id);
  const reuse = prior && existing(tx,deps,a,prior,cause,cancellationId);
  if (typeof reuse === "object" && "outcome" in reuse) return reuse;
  const again = typeof reuse === "object" ? reuse.again : undefined;
  const id = deps.newId();
  const entry = enqueue(tx, { ...intent(a,id,deps.nodeId),id,correlationId:id,targetNodeId:a.node_id,createdAt:now,
    createdBy:"orchestration",...addressed(pair,cancellationId,again),origin:causedBy(deps,cause,again === undefined ? cancellationId : undefined) });
  const code = again === undefined ? undefined : refusalOf(tx,prior!.id);
  return {...result("unconfirmed"),outboxId:entry.id,...(code === undefined ? {} : {previous:{outcome:"refused" as const,code}})};
}

function remember(tx:Tx,a:Target,deps:StopDeps,cancellationId?:string) {
  const ref = requirement(a);
  const origin = originOf(tx,a);
  if (origin && origin !== deps.nodeId) return false;
  if (cancellationId) {
    const saved = tx.get<{payload:string}>("SELECT payload_json AS payload FROM event WHERE action='stop.joined' AND correlation_id=? AND json_extract(payload_json,'$.attempt_id') IS NOT NULL",[cancellationId]);
    if (saved && saved.payload !== canonicalJson(ref)) return false;
    marker(tx,a,deps.nodeId,deps.clock.now(),"stop.joined",cancellationId,ref);
  }
  if (!origin) marker(tx,a,deps.nodeId,deps.clock.now(),"stop.requested",prefix(a),ref);
  return true;
}

/** Доставлять нечего: запуск снят до отправки либо сверка присутствия уже доказала, что треда нет (D858). */
function alreadyStopped(tx:Tx,deps:StopDeps,a:Target) {
  if (withdrawUnsent(tx, deps, a, "stop_before_send")) return true;
  if (a.execution_state !== "stopped" || !reconciledStop(tx,a)) return false;
  retire(tx,prefix(a),deps.clock.now());
  return true;
}

/** Первая фаза. Журнал сохраняет требование даже без треда. */
export function requestStop(tx: Tx, deps: StopDeps, attemptId: string, cause: StopCause, cancellationId?: string) {
  const a = current(tx,attemptId);
  if (!a) return result("unconfirmed");
  const p = parent(tx,a.task_id);
  if (a.phase === "cancelled" && !p) return result("unconfirmed");
  if (cancellationId && cancellationId !== p?.id) return result("unconfirmed");
  if (alreadyStopped(tx,deps,a)) return result("confirmed");
  if (!prepare(tx,a,deps.clock.now())) return result("unconfirmed");
  if (!remember(tx,a,deps,p?.id)) return result("unconfirmed");
  blockQueued(tx, deps, a);
  return expand(tx,deps,a,cause,p?.id);
}

/**
 * Возврат на доработку при живом треде (T1552-r1): остановка прежней попытки той же операцией. Отметка пишется до переноса
 * указателя задачи — по ней остановка ведётся до подтверждения хоста.
 */
export function returnStop(tx: Tx, deps: StopDeps, attemptId: string, cause: StopCause & { readonly kind: "command" }): boolean {
  const a = current(tx, attemptId);
  if (!a) return false;
  marker(tx, a, deps.nodeId, deps.clock.now(), RETURNED, cause.commandId, { attempt_id: attemptId });
  requestStop(tx, deps, attemptId, cause);
  return true;
}

function confirm(tx: Tx, deps: StopDeps, a: Target, correlationId: string, status: string, confidence: "reported" | "observed" | "reconciled") {
  const now = deps.clock.now();
  const stopped = a.execution_state === "stopped";
  if (!stopped && !move(tx, a, "stopped", now)) return result("unconfirmed");
  appendStopEvent(tx, { id: deps.newId(), originNodeId: deps.nodeId, sourceTs: now, receivedTs: now,
    actor: { kind: "system", id: "orchestration" }, confidence, action: "thread_status",
    correlationId, entityRefs: [{ type: "execution_attempt", id: a.attempt_id, rev: stopped ? a.rev : a.rev + 1 }],
    result: "confirmed", payload: { ...binding(a), status } });
  const marks = { ...deps, createdBy: "orchestration" };
  releaseStoppedSends(tx, marks, a.attempt_id);
  if (supersedeGoneQuestion(tx, marks, a.attempt_id)) releaseAnsweredStop(tx, a.attempt_id, a.task_id, now);
  return result("confirmed");
}

type Execution = import("../dispatch/current-work.ts").CurrentWorkResponse;
const sameExecution = (a: Target, e: Execution) => a.assignment_id === e.assignment_id && a.epoch === e.epoch &&
  a.fence_epoch === e.fence_epoch && a.fence_attempt === e.fence_attempt;

/**
 * Остановку этой попытки просили и она ещё не доказана. Потерянная своего состояния от просьбы не меняет: без этого
 * после отмены она оставалась бы незакрытой навсегда (T1561).
 */
export const stopSought = (reader: SqlReader, attemptId: string, state: string): boolean =>
  state === "stop_requested" || (state === "lost" && reader.get(
    "SELECT 1 FROM event WHERE action = 'stop.requested' AND json_extract(payload_json, '$.attempt_id') = ?", [attemptId]) !== undefined);

/**
 * P3D-03f, строка 4 таблицы (D858): остановку просили, а сверка видит, что треда нет либо он останавливается. Доказательство —
 * то же, что у ответа хоста; `false` — просьбы об остановке этой выдачи нет. Корреляция — живая строка остановки, без неё —
 * корреляция выдачи: требование закрывает событие по привязке попытки, а не строка. Ждущую строку снимает разбор до выдачи.
 */
export function confirmGone(tx: Tx, deps: StopDeps, execution: Execution, status: string, dispatchCorrelationId: string): boolean {
  const a = current(tx, execution.attempt_id);
  if (!a || !stopSought(tx, a.attempt_id, a.execution_state) || !sameExecution(a, execution)) return false;
  return confirm(tx, deps, a, delivery(tx, a)?.id ?? dispatchCorrelationId, status, "reconciled").outcome === "confirmed";
}

/**
 * Судит ли об остановке простой треда, прочитанный с этого момента (T1552): то же, что ответ `idle` на саму остановку,
 * но только принятую хостом — после отказа простой между ходами не остановка, а ответ, снятый раньше, мог быть о треде
 * до неё. Прежней попытке возврата повторить остановку нечем: хватает того, что её уже просили.
 */
export const idleCounts = (reader: SqlReader, attemptId: string): boolean =>
  isReturned(reader, attemptId) || reader.get(`SELECT 1 FROM outbox WHERE kind = 'thread.stop' AND state = 'done'
    AND json_extract(CASE WHEN json_valid(payload_json) THEN payload_json END, '$.ref.attempt_id') = ?`, [attemptId]) !== undefined;

function evidence(tx:Tx,a:Target,deps:StopDeps,id:string) {
  if (!awaitingProof(a) && a.execution_state !== "stopped") return;
  const row = delivery(tx,a);
  if (!row || row.id !== id || !valid(tx,a,row,deps.nodeId)) return;
  if (proven(tx,a,row) || !issued(tx,a,row,deps.nodeId)) return;
  return PROVABLE.includes(row.state) ? row : undefined;
}

function localTarget(tx:Tx,deps:StopDeps,row:OutboxRow) {
  const payload = row.payload as { ref?: ReturnType<typeof binding> };
  const a = payload?.ref && current(tx,payload.ref.attempt_id);
  if (!a || a.node_id !== deps.nodeId) return;
  const sent = evidence(tx,a,deps,row.id);
  if (sent && sent.attempts === row.attempts && sent.dedupeKey === row.dedupeKey && valid(tx,a,row,deps.nodeId)) return a;
}
/** Своя выданная строка остановки, на которую отвечает хост. */
function refusedTarget(tx:Tx,deps:StopDeps,row:OutboxRow) {
  const payload = row.payload as { ref?: ReturnType<typeof binding> };
  const a = payload?.ref && current(tx,payload.ref.attempt_id);
  if (!a || a.node_id !== deps.nodeId) return;
  return delivery(tx,a)?.id === row.id && valid(tx,a,row,deps.nodeId) && issued(tx,a,row,deps.nodeId) ? a : undefined;
}

/** Выданная строка этой попытки, чей тред уже не её: закрывать ею нечего, но отказ виден. */
function detachedTarget(tx:Tx,deps:StopDeps,row:OutboxRow) {
  const ref = (row.payload as { ref?: ReturnType<typeof binding> }).ref;
  const a = ref && current(tx,ref.attempt_id);
  if (!a || a.node_id !== deps.nodeId || a.thread_id === ref.thread_id) return;
  return tx.get("SELECT 1 FROM event WHERE action='stop.issued' AND correlation_id=? AND origin_node_id=?",[row.id,deps.nodeId]) ? a : undefined;
}

// Треда у хоста нет — остановка, которую просили, состоялась: исход `stop_done` таблицы P3D-03f, строка 4, той же причиной
// `not_found`, и это не отказ. Только по этому коду, только для привязанного треда и только из `stop_requested`.
function settleRefusal(tx:Tx,deps:StopDeps,row:OutboxRow,code:string) {
  const bound = refusedTarget(tx,deps,row);
  if (bound && code === "thread_not_found" && bound.execution_state === "stop_requested") return confirm(tx, deps, bound, row.id, "not_found", "observed");
  const a = bound ?? detachedTarget(tx,deps,row);
  if (a) recordRefusal(tx,a,deps.nodeId,deps.clock.now(),row.id,code);
  return result("unconfirmed");
}

/** Вторая фаза, новая Tx из onOutcome. Квитанция доставки node.send не является статусом треда. */
export function settleStop(tx: Tx, deps: StopDeps, row: OutboxRow, response: DispatchOutcome, refusal?: HostRefusal) {
  if (row.kind !== "thread.stop") return result("unconfirmed");
  if (response.status === "failed" && refusal !== undefined) return settleRefusal(tx,deps,row,refusal);
  // Молчание хоста до исчерпания повторов тоже должно быть видно и называться в `previous`.
  if (response.status === "exhausted") return settleRefusal(tx,deps,row,"retries_exhausted");
  if (response.status !== "done") return result("unconfirmed");
  const a = localTarget(tx, deps, row);
  if (!a) return result("unconfirmed");
  const status = (response.value as { status?: string } | null)?.status;
  if (status === "stopping") return result("stopping");
  return status === "idle" ? confirm(tx, deps, a, row.id, status, "observed") : result("unconfirmed");
}

type StopAck = import("../dispatch/current-work.ts").CurrentWorkResponse & { task_id?:string; node_id?:string; thread_node_id?:string; correlation_id: string; thread_id: string | null; outcome: "confirmed" | "stopping" | "unconfirmed"; status: string };

function matches(a: Target, ack: StopAck) {
  return !!a.thread_id?.trim() && a.thread_id === ack.thread_id && a.assignment_id === ack.assignment_id && a.epoch === ack.epoch &&
    matchesFence(a,ack);
}

function matchesFence(a:Target,ack:StopAck) {
  return a.fence_epoch === ack.fence_epoch && a.fence_attempt === ack.fence_attempt &&
    (!("task_id" in ack) || ack.task_id === a.task_id) && (!("node_id" in ack) || ack.node_id === a.node_id) &&
    (!("thread_node_id" in ack) || ack.thread_node_id === a.node_id);
}

export function acknowledgeStop(tx: Tx, deps: StopDeps, peer: string, ack: StopAck) {
  const a = current(tx, ack.attempt_id);
  if (!a || a.node_id !== peer || peer === deps.nodeId || !matches(a, ack)) return result("unconfirmed");
  const row = evidence(tx,a,deps,ack.correlation_id);
  if (!row) return result("unconfirmed");
  if (ack.outcome === "stopping") return result("stopping");
  if (ack.outcome !== "confirmed" || !["idle", "stopped", "failed"].includes(ack.status)) return result("unconfirmed");
  return confirm(tx, deps, a, row.id, ack.status, "reported");
}
