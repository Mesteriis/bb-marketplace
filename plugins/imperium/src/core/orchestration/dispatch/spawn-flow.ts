// Последовательность запуска нативного треда (P3D-02, C-DSP-1; ADR-0005 §1 п.3–6). Этот модуль НЕ вызывает хост:
// `runSpawn` в одной единице работы переводит запись `registered → spawning` и ставит намерение `thread.spawn` в outbox,
// вызов исполняет диспетчер (P3D-01), а `createSpawnOutcomeHandler` (его `onOutcome`) записывает исход.
// Неопределённый исход создания не повторяется: решение о повторе принимает сверка (P3D-03).
import { z } from "zod";
import { ImperiumMetadataSchema, type ImperiumMetadata, type SpawnThreadRequest } from "../../ports/index.ts";
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import type { ExecutionState } from "../../domain/vocab.ts";
import { enqueue, type OutboxRow } from "../../storage/outbox.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { DispatchOutcome } from "../dispatcher/dispatcher.ts";
import { spawnPayloadHash } from "./payload-hash.ts";
import { bindInTx, readDispatch, recordDispatchEvent, refusal, storageRefusal, threadRefOf, transitionDispatch, type DispatchDeps, type DispatchResult, type DispatchRow } from "./registry.ts";

export interface RunSpawnValue {
  readonly state: string;
  /** `true` — намерение поставлено этим вызовом; `false` — запись уже не `registered`, хост не затрагивается. */
  readonly enqueued: boolean;
  readonly thread: { readonly nodeId: string; readonly threadId: string } | null;
}

/**
 * Шаги 1–3 ADR-0005 §1: проверка хэша и метаданных, затем `registered → spawning` и намерение `thread.spawn` одной единицей
 * (обрыв между ними невозможен). Повтор возвращает текущее состояние и ссылку, второго намерения нет.
 */
export function runSpawn(deps: DispatchDeps, dispatchId: string, request: SpawnThreadRequest): DispatchResult<RunSpawnValue> {
  const res = deps.uow.run((tx): DispatchResult<RunSpawnValue> => {
    const cur = readDispatch(tx, dispatchId);
    if (cur === undefined) return refusal("dispatch_not_found");
    if (spawnPayloadHash(request) !== cur.payload_hash) return refusal("DispatchConflict");
    const m = request.metadata;
    if (m.dispatchId !== cur.dispatch_id || m.clusterId !== cur.cluster_id || m.assignmentId !== cur.assignment_id || m.attemptId !== cur.attempt_id || m.epoch !== cur.epoch || m.fence !== cur.fence_attempt || m.payloadHash !== cur.payload_hash) {
      return refusal("metadata_mismatch");
    }
    if (cur.side !== "executor") return refusal("wrong_side");
    if (cur.state !== "registered") return { ok: true, value: { state: cur.state, enqueued: false, thread: threadRefOf(cur) } };
    const now = deps.clock.now();
    tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: dispatchId }, rev: cur.rev, set: { state: "spawning", updated_at: now } });
    // Время и идентификаторы — в столбцах строки, не в payload (правило dedupe_conflict).
    enqueue(tx, { id: deps.newId(), kind: "thread.spawn", effectClass: "mutating", payload: request, dedupeKey: `dispatch:spawn:${dispatchId}`, correlationId: cur.correlation_id, createdAt: now, createdBy: deps.createdBy });
    recordDispatchEvent(tx, deps, cur, cur.rev + 1, { action: "dispatch.spawning", result: "ok", confidence: "observed" });
    return { ok: true, value: { state: "spawning", enqueued: true, thread: null } };
  });
  return res.ok ? res.value : storageRefusal(res);
}

const MAX_ERROR_CODE = 200;
const SpawnedSchema = z.object({ id: z.string().min(1), model: z.string().nullable().optional(), imperium: ImperiumMetadataSchema.optional() });
const dispatchIdOf = (payload: unknown): string | undefined => {
  const meta = (payload as { metadata?: { dispatchId?: unknown } } | null)?.metadata;
  return typeof meta?.dispatchId === "string" && meta.dispatchId !== "" ? meta.dispatchId : undefined;
};

/** Состояние попытки меняется только допустимым переходом словаря §0 (attempt-machine); иначе остаётся прежним. */
function moveAttempt(tx: Tx, attemptId: string, to: ExecutionState, now: number): { readonly taskId: string; readonly moved: boolean } | undefined {
  const a = tx.get<{ execution_state: ExecutionState; rev: number; task_id: string }>("SELECT execution_state, rev, task_id FROM execution_attempt WHERE id = ?", [attemptId]);
  if (a === undefined) return undefined;
  if (a.execution_state === to || !transitionAttempt(a.execution_state, to).ok) return { taskId: a.task_id, moved: false };
  tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: attemptId }, rev: a.rev, set: { execution_state: to, updated_at: now } });
  return { taskId: a.task_id, moved: true };
}

/** ADR-0005 §1 п.5: модель в ответе не равна запрошенной → `stopped`, `ModelMismatch`, задача заблокирована, `stop` в outbox. Повторный вызов ничего не меняет. */
function applyModelMismatch(tx: Tx, deps: DispatchDeps, dispatchId: string, threadId: string, requested: string, observed: string): void {
  const now = deps.clock.now();
  const cur = readDispatch(tx, dispatchId) as DispatchRow;
  const marked = tx.run("UPDATE remote_dispatch SET last_error_code = 'ModelMismatch', updated_at = ?, rev = rev + 1 WHERE dispatch_id = ? AND (last_error_code IS NULL OR last_error_code <> 'ModelMismatch')", [now, dispatchId]);
  if (marked.changes !== 1) return;
  const moved = moveAttempt(tx, cur.attempt_id, "stopped", now);
  if (moved !== undefined) {
    const t = tx.get<{ availability: string; block_reason: string | null; rev: number }>("SELECT availability, block_reason, rev FROM task WHERE id = ?", [moved.taskId]);
    if (t !== undefined && !(t.availability === "blocked" && t.block_reason === "model_unavailable")) {
      tx.updateByRev({ table: "task", key: { column: "id", value: moved.taskId }, rev: t.rev, set: { availability: "blocked", block_reason: "model_unavailable", updated_at: now } });
    }
  }
  enqueue(tx, { id: deps.newId(), kind: "thread.stop", effectClass: "idempotent", payload: { threadId }, dedupeKey: `dispatch:stop:${dispatchId}`, correlationId: cur.correlation_id, createdAt: now, createdBy: deps.createdBy });
  recordDispatchEvent(tx, deps, cur, cur.rev + 1, { action: "dispatch.model_mismatch", result: "ModelMismatch", confidence: "observed", payload: { requested, observed } });
}

/** Неудача без треда: `spawning → rejected` (определённый отказ до создания) или `spawning → unknown` (потерянный ответ). */
function settleWithoutThread(tx: Tx, deps: DispatchDeps, dispatchId: string, to: "rejected" | "unknown", reason: string, confidence: "observed" | "reconciled" = "observed"): void {
  const cur = readDispatch(tx, dispatchId);
  if (cur === undefined || !transitionDispatch(cur.state, to)) return;
  const now = deps.clock.now();
  tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: dispatchId }, rev: cur.rev, set: { state: to, last_error_code: reason.slice(0, MAX_ERROR_CODE), updated_at: now } });
  // Потерянный ответ — `unknown` и у попытки (не `stopped`, T050); отказ до создания состояние попытки не трогает: это решает планировщик.
  if (to === "unknown") moveAttempt(tx, cur.attempt_id, "unknown", now);
  recordDispatchEvent(tx, deps, cur, cur.rev + 1, { action: `dispatch.${to}`, result: to, confidence });
}

/**
 * `onOutcome` диспетчера для намерений `thread.spawn`: определённый успех → `bound` (+ проверка модели), определённый отказ → `rejected`,
 * неопределённый исход → `unknown`. Привязка, проверка модели и событие — одна единица работы. Сбой записи — исключение (диспетчер вносит его в `errors`).
 */
export function createSpawnOutcomeHandler(deps: DispatchDeps): (row: OutboxRow, outcome: DispatchOutcome) => Promise<void> {
  return async (row, outcome) => {
    if (row.kind !== "thread.spawn") return;
    const dispatchId = dispatchIdOf(row.payload);
    if (dispatchId === undefined) return;
    const requested = (row.payload as { model?: unknown }).model;
    const written = deps.uow.run((tx): void => {
      if (outcome.status === "failed" || outcome.status === "exhausted") return settleWithoutThread(tx, deps, dispatchId, "rejected", outcome.reason);
      if (outcome.status === "unknown") return settleWithoutThread(tx, deps, dispatchId, "unknown", outcome.reason);
      if (outcome.status !== "done") return; // `retry` у mutating невозможен (диспетчер переводит в unknown)
      const spawned = SpawnedSchema.safeParse(outcome.value);
      if (!spawned.success) return settleWithoutThread(tx, deps, dispatchId, "unknown", "spawn_response_without_thread_id");
      const meta: ImperiumMetadata = spawned.data.imperium ?? { state: "absent" };
      const bound = bindInTx(tx, deps, { dispatchId, threadNodeId: deps.nodeId, threadId: spawned.data.id, source: "spawn_response", threadMetadata: meta });
      if ("missing" in bound) return;
      // Чужой тред уже привязан, запись закрыта или метаданные подделаны: идентификатор нашего треда записан событием в `bindInTx`; страж дубликатов — P3D-03.
      if (bound.outcome !== "bound" && bound.outcome !== "already_bound") return;
      const observed = spawned.data.model;
      if (typeof requested !== "string") return;
      if (typeof observed === "string") {
        if (observed !== requested) applyModelMismatch(tx, deps, dispatchId, spawned.data.id, requested, observed);
        return;
      }
      // Хост модель не отдал (ADR-0004 §2а.2): молчаливого пропуска нет — определённый результат «не наблюдена»; проверка — позже по getThread/событию хода.
      const cur = readDispatch(tx, dispatchId) as DispatchRow;
      recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.model_unverified", result: "model_not_observed", confidence: "observed", payload: { requested }, threads: [{ nodeId: deps.nodeId, threadId: spawned.data.id }] });
    });
    if (written.ok) return;
    const code = `${written.error.code}${written.error.reason === undefined ? "" : `/${written.error.reason}`}`;
    // Р2-3: идентификатор созданного треда не теряется — кандидат для сверки отдельной единицей и парой «узел:тред» в тексте ошибки.
    const created = outcome.status === "done" ? SpawnedSchema.safeParse(outcome.value) : undefined;
    if (created?.success !== true) throw new Error(`spawn_outcome_not_recorded: ${code}`);
    const thread = { nodeId: deps.nodeId, threadId: created.data.id };
    deps.uow.run((tx) => {
      const cur = readDispatch(tx, dispatchId);
      if (cur !== undefined) recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.thread_candidate", result: "outcome_not_recorded", confidence: "observed", threads: [thread] });
    });
    throw new Error(`spawn_outcome_not_recorded: ${code}; thread=${thread.nodeId}:${thread.threadId}`);
  };
}

export interface RecoverSpawningValue {
  readonly toUnknown: number;
  readonly toRejected: number;
}

/**
 * Шаг сверки старта (ADR-0003 §3; вызывать после `recoverOnStart` outbox, до поиска тредов): запись `spawning`, чьё намерение уже `unknown`/`done`
 * (сбой записи исхода или падение между ответом и записью), → `unknown` вместе с попыткой; намерение `failed` (определённый отказ) → `rejected`.
 * `pending`/`inflight` не трогаются. Повторного spawn нет: из `unknown` повтор возможен только через сверку (P3D-03).
 */
export function recoverSpawningDispatches(deps: DispatchDeps): DispatchResult<RecoverSpawningValue> {
  const res = deps.uow.run((tx): RecoverSpawningValue => {
    const rows = tx.all<{ dispatch_id: string; ostate: string }>(
      "SELECT d.dispatch_id AS dispatch_id, o.state AS ostate FROM remote_dispatch d JOIN outbox o ON o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id WHERE d.state = 'spawning' AND o.state IN ('unknown', 'done', 'failed', 'cancelled') ORDER BY d.dispatch_id",
    );
    let toUnknown = 0;
    let toRejected = 0;
    for (const r of rows) {
      if (r.ostate === "failed" || r.ostate === "cancelled") {
        // `failed` — определённый отказ; `cancelled` — вызова хоста не было вовсе: тред не создавался.
        settleWithoutThread(tx, deps, r.dispatch_id, "rejected", r.ostate === "failed" ? "spawn_intent_failed" : "spawn_intent_cancelled", "reconciled");
        toRejected += 1;
      } else {
        settleWithoutThread(tx, deps, r.dispatch_id, "unknown", "outcome_not_recorded", "reconciled");
        toUnknown += 1;
      }
    }
    return { toUnknown, toRejected };
  });
  return res.ok ? res : storageRefusal(res);
}
