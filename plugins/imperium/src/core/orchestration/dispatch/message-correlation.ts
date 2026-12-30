// Сверка неопределённого `send` по маркеру корреляции (P3D-03; ADR-0003 §4, S-05). Маркер `⟦imperium:msg:<outbox.id>⟧` строит вызывающий
// (message-marker.ts); сверка ищет его в событиях треда (все страницы) и в очереди сообщений, ждёт `T_settle` и ищет второй раз.
// Нашёлся → `done`. Не нашёлся дважды: пишущее поручение — `reconciliation_required` без повтора, не пишущее — один повтор.
import { SqlConstraintError } from "../../storage/sql-port.ts";
import { InvalidArgument, type Tx } from "../../storage/unit-of-work.ts";
import { appendEvent } from "../../storage/journal.ts";
import { cancelInTx, markDoneInTx, createOutboxRepository } from "../../storage/outbox.ts";
import { isPausedManualReminder, isReminder, isReminderKey } from "../../storage/reminders.ts";
import { buildMessageMarker } from "../dispatcher/message-marker.ts";
import type { ThreadReadPort } from "../../ports/threads.ts";
import { threadRefusal } from "../stop/send-target.ts";
import { attemptFacts, escalateUnknownAttempt, metaDelete, metaGet, metaSet, T_SETTLE_DEFAULT_MS } from "./reconcile.ts";
import { checkObservedModel, readDispatch, clearEscalation, openReconcileRound, refusal, storageRefusal, type DispatchDeps, type DispatchResult } from "./registry.ts";

export interface SendReconcileDeps extends DispatchDeps {
  readonly threads: Pick<ThreadReadPort, "listThreadEvents" | "listQueuedMessages">;
  readonly settleMs?: number;
}

export type SendReconcileResult =
  | { readonly result: "done" }
  | { readonly result: "waiting"; readonly settleAt: number }
  | { readonly result: "retry_scheduled" }
  | { readonly result: "reconciliation_required" }
  /** Попытка остановлена либо останавливается (D881): намерение снято, повтора нет. */
  | { readonly result: "send_refused" }
  | { readonly result: "not_applicable" };

const EVENTS_PAGE = 100;

/** Все страницы событий треда и очередь сообщений; сбой чтения — отказ (не «не найдено»). */
async function markerPresent(deps: SendReconcileDeps, threadId: string, marker: string): Promise<DispatchResult<boolean>> {
  let after: number | undefined;
  for (;;) {
    const page = await deps.threads.listThreadEvents({ threadId, limit: EVENTS_PAGE, ...(after === undefined ? {} : { afterSeq: after }) });
    if (!page.ok) return refusal("host_read_failed", page.error.code);
    if (page.value.events.some((e) => e.text?.includes(marker) === true)) return { ok: true, value: true };
    if (page.value.nextAfterSeq === null) break;
    after = page.value.nextAfterSeq;
  }
  const queued = await deps.threads.listQueuedMessages({ threadId });
  if (!queued.ok) return refusal("host_read_failed", queued.error.code);
  return { ok: true, value: queued.value.some((m) => m.text.includes(marker)) };
}

interface ModelObservation {
  readonly nodeId: string;
  readonly threadId: string;
  readonly model: string;
}

export async function reconcileSend(deps: SendReconcileDeps, outboxId: string, observation?: ModelObservation): Promise<DispatchResult<SendReconcileResult>> {
  const intent = deps.uow.read((rd) => rd.get<{ kind: string; state: string; payload_json: string }>("SELECT kind, state, payload_json FROM outbox WHERE id = ?", [outboxId]));
  if (intent === undefined) return refusal("intent_not_found");
  if (intent.kind !== "thread.send" || intent.state !== "unknown") return { ok: true, value: { result: "not_applicable" } };
  const threadId = (JSON.parse(intent.payload_json) as { threadId?: unknown }).threadId;
  if (typeof threadId !== "string" || threadId === "") return refusal("intent_payload_invalid");

  const seen = await markerPresent(deps, threadId, buildMessageMarker(outboxId));
  if (!seen.ok) return seen;
  const now = deps.clock.now();
  const written = deps.uow.run((tx): SendResult => {
    const current = tx.get<{ dedupe_key: string }>("SELECT dedupe_key FROM outbox WHERE id = ? AND state = 'unknown'", [outboxId]);
    if (current === undefined) {
      return { ok: true, value: { result: "not_applicable" } };
    }
    if (seen.value) return finishSend(tx, deps, threadId, outboxId, now, observation);
    return missedSend(tx, deps, threadId, outboxId, now, isReminderKey(current.dedupe_key));
  });
  return written.ok ? written.value : storageRefusal(written);
}

type SendResult = DispatchResult<SendReconcileResult>;

// После смены X → Y отправка по-прежнему принадлежит исходной попытке.
function sendDispatch(tx: Tx, deps: SendReconcileDeps, threadId: string, outboxId: string) {
  const identity = tx.get<{ dispatch_id: string }>(`SELECT d.dispatch_id FROM remote_dispatch d
    WHERE d.side='executor' AND (d.attempt_id=(SELECT json_extract(value,'$.attemptId') FROM meta WHERE key=?)
      OR (d.thread_node_id=? AND d.thread_id=?)
      OR EXISTS (SELECT 1 FROM event e JOIN json_each(e.entity_refs_json) t JOIN json_each(e.entity_refs_json) r
        WHERE e.correlation_id=d.correlation_id AND e.action='dispatch.bound'
        AND json_extract(t.value,'$.type')='thread' AND json_extract(t.value,'$.id')=?
        AND json_extract(r.value,'$.type')='remote_dispatch' AND json_extract(r.value,'$.id')=d.dispatch_id))`,
    [`send_block:${outboxId}`, deps.nodeId, threadId, `${deps.nodeId}:${threadId}`]);
  return identity && readDispatch(tx, identity.dispatch_id);
}

function finishSend(tx: Tx, deps: SendReconcileDeps, threadId: string, outboxId: string, now: number, observation?: ModelObservation): SendResult {
  markDoneInTx(tx, outboxId, { now, reconciliation: "present" });
  const row = sendDispatch(tx, deps, threadId, outboxId);
  if (row) {
    clearEscalation(tx, deps, row, outboxId);
    if (observation?.threadId === threadId && observation.nodeId === deps.nodeId) {
      checkObservedModel(tx, deps, row.dispatch_id, observation, observation.model);
    }
  }
  metaDelete(tx, `send_first_miss:${outboxId}`);
  metaDelete(tx, `send_retried:${outboxId}`);
  return { ok: true, value: { result: "done" } };
}

function escalateSend(tx: Tx, deps: SendReconcileDeps, threadId: string, outboxId: string, attemptId: string | undefined): SendResult {
  if (attemptId !== undefined) {
    escalateUnknownAttempt(tx, deps, { attemptId, outboxId, code: "send.reconciliation_required", text: "Доставка сообщения в тред не подтверждена, повтор запрещён. Определите результат вручную.", detail: { outboxId, threadId } });
  }
  // Событие журнала при любом исходе (R-08): без попытки задачи нет, вопрос в очередь внимания адресовать некому — остаётся событие и намерение `unknown`.
  const seenEvent = tx.get("SELECT 1 AS x FROM event WHERE correlation_id = ? AND action = 'send.reconciliation_required' LIMIT 1", [`send:${outboxId}`]);
  if (seenEvent === undefined) {
    const now2 = deps.clock.now();
    appendEvent(tx, {
      id: deps.newId(), originNodeId: deps.nodeId, sourceTs: now2, receivedTs: now2, confidence: "reconciled", actor: { kind: "system", id: "orchestration" },
      action: "send.reconciliation_required", correlationId: `send:${outboxId}`, entityRefs: [{ type: "outbox", id: outboxId, rev: 0 }, { type: "thread", id: `${deps.nodeId}:${threadId}`, rev: 0 }],
      result: "reconciliation_required", payload: { attemptKnown: attemptId !== undefined },
    });
  }
  // Раунд открыт и без попытки (вопроса тогда нет); с вопросом его уже открыл `escalateUnknownAttempt` — набор тот же, второго события нет.
  const row = attemptId === undefined ? undefined : sendDispatch(tx, deps, threadId, outboxId);
  openReconcileRound(tx, deps, { intent: { kind: "send", outboxId }, row, attemptId, questionId: null, candidates: [] });

  return { ok: true, value: { result: "reconciliation_required" } };
}

function missedSend(tx: Tx, deps: SendReconcileDeps, threadId: string, outboxId: string, now: number, reminderIntent: boolean): SendResult {
  const settle = deps.settleMs ?? T_SETTLE_DEFAULT_MS;
  const missKey = `send_first_miss:${outboxId}`;
  const started = metaGet(tx, missKey);
  if (started === undefined) {
    metaSet(tx, missKey, String(now), now, deps.createdBy);
    return { ok: true, value: { result: "waiting", settleAt: now + settle } };
  }
  const settleAt = Number(started) + settle;
  if (now < settleAt) return { ok: true, value: { result: "waiting", settleAt } };

  return settledSend(tx, deps, threadId, outboxId, now, missKey, reminderIntent);
}

function repeatable(tx: Tx, attemptId: string | undefined): boolean {
  if (attemptId === undefined) return false;
  const { sideEffecting, retryOnAbsence } = attemptFacts(tx, attemptId);
  return !sideEffecting && retryOnAbsence;
}

function settledSend(tx: Tx, deps: SendReconcileDeps, threadId: string, outboxId: string, now: number, missKey: string, reminderIntent: boolean): SendResult {
  // Не найден дважды. Пишущесть — по поручению попытки, которой принадлежит тред; нет данных — пишущее (без повтора).
  const attemptId = sendDispatch(tx, deps, threadId, outboxId)?.attempt_id;
  const mayRepeat = repeatable(tx, attemptId);
  const retriedKey = `send_retried:${outboxId}`;
  const retried = metaGet(tx, retriedKey) !== undefined;
  // Повтор — как у spawn: не пишущее, `retry_on_absence`, один раз. Нет данных о попытке — пишущее, без повтора (ADR-0003 §4).
  // Напоминание надзора — не работа: точно не дошедшее повторяется при любой попытке и вопроса владельцу не заводит.
  // Читается только там, где от этого зависит исход.
  const reminder = () => isReminder(tx, outboxId);
  if (!mayRepeat && !reminder()) return escalateSend(tx, deps, threadId, outboxId, attemptId);
  if (reminderIntent && isPausedManualReminder(tx, outboxId)) return dropSend(tx, outboxId, now, "reminder_paused", missKey);
  if (retried) return reminder() ? dropSend(tx, outboxId, now, "reminder_not_delivered", missKey) : escalateSend(tx, deps, threadId, outboxId, attemptId);
  // Повтор разрешён правилом сверки, но остановленную либо останавливаемую попытку он оживил бы (D881).
  const refused = threadRefusal(tx, deps.nodeId, outboxId, threadId);
  if (refused !== undefined) return dropSend(tx, outboxId, now, refused, missKey);
  metaSet(tx, retriedKey, String(now), now, deps.createdBy);
  metaDelete(tx, missKey);
  releaseSend(deps, outboxId, now);
  if (metaGet(tx, `send_block:${outboxId}`) !== undefined) {
    const row = sendDispatch(tx, deps, threadId, outboxId);
    if (row) clearEscalation(tx, deps, row, outboxId);
  }
  return { ok: true, value: { result: "retry_scheduled" } };
}

/** Не дошедшее, которое слать больше нельзя или незачем. */
function dropSend(tx: Tx, outboxId: string, now: number, error: string, missKey: string): SendResult {
  cancelInTx(tx, outboxId, { now, error, reconciliation: "absent_confirmed" });
  metaDelete(tx, missKey);
  return { ok: true, value: { result: "send_refused" } };
}

function releaseSend(deps: SendReconcileDeps, outboxId: string, now: number): void {
  const released = createOutboxRepository(deps.uow).release(outboxId, { now, nextAt: now, reconciliation: "absent_confirmed" });
  if (!released.ok) {
    if (released.error.code === "constraint_violation") throw new SqlConstraintError(released.error.reason ?? released.error.message);
    throw new InvalidArgument(released.error.message, released.error.reason);
  }
}
