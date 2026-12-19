// Сверка неопределённого `send` по маркеру корреляции (P3D-03; ADR-0003 §4, S-05). Маркер `⟦imperium:msg:<outbox.id>⟧` строит вызывающий
// (message-marker.ts); сверка ищет его в событиях треда (все страницы) и в очереди сообщений, ждёт `T_settle` и ищет второй раз.
// Нашёлся → `done`. Не нашёлся дважды: пишущее поручение — `reconciliation_required` без повтора, не пишущее — один повтор.
import { appendEvent } from "../../storage/journal.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { buildMessageMarker } from "../dispatcher/message-marker.ts";
import type { ThreadReadPort } from "./duplicate-guard.ts";
import { attemptFacts, escalateUnknownAttempt, metaDelete, metaGet, metaSet, T_SETTLE_DEFAULT_MS } from "./reconcile.ts";
import { refusal, storageRefusal, type DispatchDeps, type DispatchResult } from "./registry.ts";

export interface SendReconcileDeps extends DispatchDeps {
  readonly threads: Pick<ThreadReadPort, "listThreadEvents" | "listQueuedMessages">;
  readonly settleMs?: number;
}

export type SendReconcileResult =
  | { readonly result: "done" }
  | { readonly result: "waiting"; readonly settleAt: number }
  | { readonly result: "retry_scheduled" }
  | { readonly result: "reconciliation_required" }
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

export async function reconcileSend(deps: SendReconcileDeps, outboxId: string): Promise<DispatchResult<SendReconcileResult>> {
  const intent = deps.uow.read((rd) => rd.get<{ kind: string; state: string; payload_json: string }>("SELECT kind, state, payload_json FROM outbox WHERE id = ?", [outboxId]));
  if (intent === undefined) return refusal("intent_not_found");
  if (intent.kind !== "thread.send" || intent.state !== "unknown") return { ok: true, value: { result: "not_applicable" } };
  const threadId = (JSON.parse(intent.payload_json) as { threadId?: unknown }).threadId;
  if (typeof threadId !== "string" || threadId === "") return refusal("intent_payload_invalid");

  const seen = await markerPresent(deps, threadId, buildMessageMarker(outboxId));
  if (!seen.ok) return seen;
  const outbox = createOutboxRepository(deps.uow);
  const now = deps.clock.now();
  if (seen.value) {
    const done = outbox.markDone(outboxId, { now, reconciliation: "present" });
    deps.uow.run((tx) => {
      metaDelete(tx, `send_first_miss:${outboxId}`);
      metaDelete(tx, `send_retried:${outboxId}`);
    });
    return done.ok ? { ok: true, value: { result: "done" } } : storageRefusal(done);
  }
  const settle = deps.settleMs ?? T_SETTLE_DEFAULT_MS;
  const missKey = `send_first_miss:${outboxId}`;
  const started = deps.uow.read((rd) => metaGet(rd, missKey));
  if (started === undefined) {
    const w = deps.uow.run((tx) => metaSet(tx, missKey, String(now), now, deps.createdBy));
    return w.ok ? { ok: true, value: { result: "waiting", settleAt: now + settle } } : storageRefusal(w);
  }
  const settleAt = Number(started) + settle;
  if (now < settleAt) return { ok: true, value: { result: "waiting", settleAt } };

  // Не найден дважды. Пишущесть — по поручению попытки, которой принадлежит тред; нет данных — пишущее (без повтора).
  const attemptId = deps.uow.read((rd) => rd.get<{ id: string }>("SELECT id FROM execution_attempt WHERE thread_id = ? AND thread_node_id = ?", [threadId, deps.nodeId])?.id);
  const facts = attemptId === undefined ? undefined : deps.uow.read((rd) => attemptFacts(rd, attemptId));
  const retriedKey = `send_retried:${outboxId}`;
  const retried = deps.uow.read((rd) => metaGet(rd, retriedKey)) !== undefined;
  // Повтор — как у spawn: не пишущее, `retry_on_absence`, один раз. Нет данных о попытке — пишущее, без повтора (ADR-0003 §4).
  if (facts === undefined || facts.sideEffecting || !facts.retryOnAbsence || retried) {
    const w = deps.uow.run((tx) => {
      if (attemptId !== undefined) {
        escalateUnknownAttempt(tx, deps, { attemptId, code: "send.reconciliation_required", text: "Доставка сообщения в тред не подтверждена, повтор запрещён. Определите результат вручную.", detail: { outboxId, threadId } });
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
    });
    if (!w.ok) return storageRefusal(w);
    return { ok: true, value: { result: "reconciliation_required" } };
  }
  const marked = deps.uow.run((tx) => {
    metaSet(tx, retriedKey, String(now), now, deps.createdBy);
    metaDelete(tx, missKey);
  });
  if (!marked.ok) return storageRefusal(marked);
  const released = outbox.release(outboxId, { now, nextAt: now, reconciliation: "absent_confirmed" });
  return released.ok ? { ok: true, value: { result: "retry_scheduled" } } : storageRefusal(released);
}
