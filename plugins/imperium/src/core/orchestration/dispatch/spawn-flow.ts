// Последовательность запуска нативного треда (P3D-02, C-DSP-1; ADR-0005 §1 п.3–6). Этот модуль НЕ вызывает хост:
// `runSpawn` в одной единице работы переводит запись `registered → spawning` и ставит намерение `thread.spawn` в outbox,
// вызов исполняет диспетчер (P3D-01), а `createSpawnOutcomeHandler` (его `onOutcome`) записывает исход.
// Неопределённый исход создания не повторяется: решение о повторе принимает сверка (P3D-03).
import { issuedRetry } from "./registry.ts";
import { z } from "zod";
import { ImperiumMetadataSchema, type ImperiumMetadata, type SpawnThreadRequest } from "../../ports/index.ts";
import { enqueue, type OutboxRow } from "../../storage/outbox.ts";
import { beginDispatch } from "../dispatcher/dispatch-intent.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { DispatchOutcome } from "../dispatcher/dispatcher.ts";
import { changeCurrentWork } from "./current-work.ts";
import { spawnPayloadHash } from "./payload-hash.ts";
import { metadataMismatch, bindInTx, checkObservedModel, readDispatch, recordDispatchEvent, recordLateResponse, refusal, responseOf, storageRefusal, threadRefOf, transitionDispatch, type DispatchDeps, type DispatchResult } from "./registry.ts";
import { cleanerOf, SENSITIVE_PAYLOAD } from "../../storage/sanitizer.ts";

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
  const res = deps.uow.run((tx) => runSpawnInTx(tx, deps, dispatchId, request));
  return res.ok ? res.value : storageRefusal(res);
}

/**
 * То же в переданной транзакции (P3D-10). `attempt` — пуск: намерение ставится вместе с переходом этой попытки
 * `queued → dispatching`; без него — только строкой outbox.
 */
export function runSpawnInTx(
  tx: Tx, deps: Omit<DispatchDeps, "uow">, dispatchId: string, request: SpawnThreadRequest, attempt?: { readonly id: string; readonly rev: number },
): DispatchResult<RunSpawnValue> {
  const cur = readDispatch(tx, dispatchId);
  if (cur === undefined) return refusal("dispatch_not_found");
  if (spawnPayloadHash(request) !== cur.payload_hash) return refusal("DispatchConflict");
  const m = request.metadata;
  if (metadataMismatch({ state: "dispatch", value: m }, cur) !== null) {
    return refusal("metadata_mismatch");
  }
  if (cur.side !== "executor") return refusal("wrong_side");
  if (cur.state !== "registered") return { ok: true, value: { state: cur.state, enqueued: false, thread: threadRefOf(cur) } };
  if (cleanerOf(tx)?.dirty(request) === true) return refusal(SENSITIVE_PAYLOAD);
  const now = deps.clock.now();
  tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: dispatchId }, rev: cur.rev, set: { state: "spawning", updated_at: now } });
  // Время и идентификаторы — в столбцах строки, не в payload (правило dedupe_conflict).
  const intent = { id: deps.newId(), kind: "thread.spawn", effectClass: "mutating" as const, payload: request, dedupeKey: `dispatch:spawn:${dispatchId}`, correlationId: cur.correlation_id, createdAt: now, createdBy: deps.createdBy };
  const origin = { kind: "internal" as const, nodeId: deps.nodeId, step: "spawn" };
  if (attempt === undefined) enqueue(tx, { ...intent, origin });
  else beginDispatch(tx, { attemptId: attempt.id, rev: attempt.rev, now, intent: { ...intent, origin } });
  recordDispatchEvent(tx, deps, cur, cur.rev + 1, { action: "dispatch.spawning", result: "ok", confidence: "observed" });
  return { ok: true, value: { state: "spawning", enqueued: true, thread: null } };
}

const MAX_ERROR_CODE = 200;
const SpawnedSchema = z.object({ id: z.string().min(1), model: z.string().nullable().optional(), imperium: ImperiumMetadataSchema.optional() });
const dispatchIdOf = (payload: unknown): string | undefined => {
  const meta = (payload as { metadata?: { dispatchId?: unknown } } | null)?.metadata;
  return typeof meta?.dispatchId === "string" && meta.dispatchId !== "" ? meta.dispatchId : undefined;
};

/** Неудача без треда: `spawning → rejected` (определённый отказ до создания) или `spawning → unknown` (потерянный ответ). */
export function settleWithoutThread(tx: Tx, deps: Pick<DispatchDeps, "clock" | "nodeId" | "newId">, dispatchId: string, to: "rejected" | "unknown", reason: string, confidence: "observed" | "reconciled" = "observed"): void {
  const cur = readDispatch(tx, dispatchId);
  if (cur === undefined || !transitionDispatch(cur.state, to)) return;
  const now = deps.clock.now();
  // Очистка до обрезки: обрезок значения по списку уже не узнать.
  const code = (cleanerOf(tx)?.record(reason) ?? reason).slice(0, MAX_ERROR_CODE);
  tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: dispatchId }, rev: cur.rev, set: { state: to, last_error_code: code, updated_at: now } });
  recordDispatchEvent(tx, deps, cur, cur.rev + 1, { action: `dispatch.${to}`, result: to, confidence });
  // Потерянный ответ — `unknown` и у попытки (не `stopped`, T050). Отказ до создания треда закрывает попытку
  // (`failed_infra`, P3D-10): предел освобождается, повтор — новым пуском; назначение и фаза задачи не меняются. Пока у
  // попытки есть другая запись запуска, способная дать тред, она не объявляется закрытой (D831).
  // Состояние попытки меняется через шлюз: ответ старой попытки или старого fence её не трогает (P3D-02b).
  if (to === "rejected" && anotherLaunch(tx, cur.attempt_id, dispatchId)) return;
  const attemptTo = to === "unknown" ? "unknown" : "failed_infra";
  const changed = changeCurrentWork(tx, responseOf(cur), { kind: "escalation", attemptTo }, now);
  if (!changed.allow) recordLateResponse(tx, deps, cur, cur.rev + 1, changed.reason, `spawn_${to}`);
}

const anotherLaunch = (tx: Tx, attemptId: string, dispatchId: string): boolean => tx.get(
  "SELECT 1 AS x FROM remote_dispatch WHERE attempt_id = ? AND dispatch_id <> ? AND state NOT IN ('rejected', 'duplicate_fenced', 'terminal') LIMIT 1",
  [attemptId, dispatchId],
) !== undefined;

function applySpawnResponse(tx: Tx, deps: DispatchDeps, dispatchId: string, value: unknown, attempts: number): void {
  const spawned = SpawnedSchema.safeParse(value);
  if (!spawned.success) return settleWithoutThread(tx, deps, dispatchId, "unknown", "spawn_response_without_thread_id");
  const meta: ImperiumMetadata = spawned.data.imperium ?? { state: "absent" };
  const isRepeat = issuedRetry(tx, dispatchId, attempts);
  const bound = bindInTx(tx, deps, { dispatchId, threadNodeId: deps.nodeId, threadId: spawned.data.id, source: "spawn_response", isRepeat, threadMetadata: meta });
  if ("missing" in bound) return;
  if (isRepeat) {
    const current = readDispatch(tx, dispatchId)!;
    recordDispatchEvent(tx, deps, current, current.rev, { action: "dispatch.retry_response", result: "received", confidence: "observed", threads: [{ nodeId: deps.nodeId, threadId: spawned.data.id }] });
  }
  // Чужой тред уже привязан, запись закрыта или метаданные подделаны: идентификатор нашего треда записан событием в `bindInTx`; страж дубликатов — P3D-03.
  if (bound.historical || (bound.outcome !== "bound" && bound.outcome !== "already_bound")) return;
  // Хост модель не отдал (ADR-0004 §2а.2) — событие «не наблюдена», повторная проверка у сверки; иначе сравнение с запрошенной (§1 п.5).
  checkObservedModel(tx, deps, dispatchId, { nodeId: deps.nodeId, threadId: spawned.data.id }, typeof spawned.data.model === "string" ? spawned.data.model : null);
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
    const written = writeSpawnOutcome(deps, dispatchId, outcome, row.attempts);
    if (written.ok) return;
    const code = `${written.error.code}${written.error.reason === undefined ? "" : `/${written.error.reason}`}`;
    // Р2-3: идентификатор созданного треда не теряется — кандидат для сверки отдельной единицей и парой «узел:тред» в тексте ошибки.
    const created = outcome.status === "done" ? SpawnedSchema.safeParse(outcome.value) : undefined;
    if (created?.success !== true) throw new Error(`spawn_outcome_not_recorded: ${code}`);
    const thread = { nodeId: deps.nodeId, threadId: created.data.id };
    const noted = deps.uow.run((tx) => {
      const cur = readDispatch(tx, dispatchId);
      if (cur !== undefined) recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.thread_candidate", result: "outcome_not_recorded", confidence: "observed", threads: [thread] });
    });
    const lost = noted.ok ? "" : `; candidate_not_recorded: ${noted.error.code}`;
    throw new Error(`spawn_outcome_not_recorded: ${code}; thread=${thread.nodeId}:${thread.threadId}${lost}`);
  };
}

/** Вызов создания был один: только тогда определённый отказ хоста значит, что треда нет (T1458-rev п.1). Каждый вызов — своё взятие строки. */
export const onlyCall = (attempts: number): boolean => attempts <= 1;

function writeSpawnOutcome(deps: DispatchDeps, dispatchId: string, outcome: DispatchOutcome, attempts: number) {
  return deps.uow.run((tx): void => {
    if (outcome.status === "failed" || outcome.status === "exhausted") {
      // Отказ повтора ничего не говорит о первом вызове: как при потерянном ответе, дальше сверка.
      return settleWithoutThread(tx, deps, dispatchId, onlyCall(attempts) ? "rejected" : "unknown", outcome.reason);
    }
    if (outcome.status === "unknown") return settleWithoutThread(tx, deps, dispatchId, "unknown", outcome.reason);
    if (outcome.status !== "done") return; // `retry` до вызова SDK оставляет запись spawning
    applySpawnResponse(tx, deps, dispatchId, outcome.value, attempts);
  });
}

/**
 * Чем стала запись `spawning` при уже решённом намерении. Р3-1 (T294, R-02 T322): `cancelled` даёт `rejected`, только если с
 * последнего освобождения сверкой (`absent_confirmed`) вызовов хоста не было: в `meta` `dispatch_retried:<id>` лежит `attempts`
 * строки на момент `release`; равенство с текущим `attempts` (или `attempts = 0`) — вызова не было. Любой вызов после этого
 * (потерянный исход) + отмена `owner_decided` оставляют запись `unknown`. `failed` — только отказ единственного вызова.
 */
function recoveredState(tx: Tx, r: { dispatch_id: string; ostate: string; attempts: number }): "rejected" | "unknown" {
  if (r.ostate === "failed") return onlyCall(r.attempts) ? "rejected" : "unknown";
  if (r.ostate !== "cancelled") return "unknown";
  const retriedAt = tx.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [`dispatch_retried:${r.dispatch_id}`])?.value;
  return r.attempts === 0 || (retriedAt !== undefined && Number(retriedAt) === r.attempts) ? "rejected" : "unknown";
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
    const rows = tx.all<{ dispatch_id: string; ostate: string; attempts: number }>(
      "SELECT d.dispatch_id AS dispatch_id, o.state AS ostate, o.attempts AS attempts FROM remote_dispatch d JOIN outbox o ON o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id WHERE d.state = 'spawning' AND o.state IN ('unknown', 'done', 'failed', 'cancelled') ORDER BY d.dispatch_id",
    );
    let toUnknown = 0;
    let toRejected = 0;
    for (const r of rows) {
      if (recoveredState(tx, r) === "rejected") {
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
