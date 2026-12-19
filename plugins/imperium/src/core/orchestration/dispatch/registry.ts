// Реестр dispatch ID (P3D-02, C-DSP-1 версия 1; ADR-0005 §1): автомат `remote_dispatch`, регистрация до любого вызова BB,
// привязка найденного треда. Локальный и удалённый запуск идут одним путём. Вызовов портов здесь нет: изменяющие вызовы
// хоста делает только диспетчер из намерения outbox (ADR-0001 п.4).
import type { ClockPort, ImperiumMetadata } from "../../ports/index.ts";
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import type { ExecutionState } from "../../domain/vocab.ts";
import { putInbox } from "../../storage/inbox.ts";
import type { EntityRef } from "../../storage/hash-chain.ts";
import { appendEvent } from "../../storage/journal.ts";
import { enqueue } from "../../storage/outbox.ts";
import type { StorageResult } from "../../storage/sql-port.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";

export interface DispatchDeps {
  readonly uow: UnitOfWork;
  readonly clock: ClockPort;
  /** Локальный узел: пара «узел + тред» хранится квалифицированной (инвариант 5). */
  readonly nodeId: string;
  /** Идентификаторы событий и намерений: ядро случайных значений не порождает. */
  readonly newId: () => string;
  readonly createdBy: string;
}

export type DispatchResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string; readonly reason?: string } };

export const DISPATCH_STATES = ["intent", "delivered", "registered", "spawning", "bound", "unknown", "absent_confirmed", "rejected", "duplicate_fenced", "terminal"] as const;
export type DispatchState = (typeof DISPATCH_STATES)[number];

/** Допустимые переходы (ADR-0005 §1). Конечные: rejected, duplicate_fenced, terminal. `absent_confirmed → spawning` — повтор, решает сверка (P3D-03). */
const EDGES: Readonly<Record<DispatchState, readonly DispatchState[]>> = {
  intent: ["delivered"],
  delivered: ["registered"],
  registered: ["spawning"],
  spawning: ["bound", "unknown", "rejected", "duplicate_fenced"],
  unknown: ["bound", "absent_confirmed", "duplicate_fenced"],
  absent_confirmed: ["spawning"],
  bound: ["terminal", "duplicate_fenced"],
  rejected: [],
  duplicate_fenced: [],
  terminal: [],
};

export function transitionDispatch(from: string, to: string): boolean {
  return Object.hasOwn(EDGES, from) && EDGES[from as DispatchState].includes(to as DispatchState);
}

export interface DispatchRow {
  readonly dispatch_id: string;
  readonly cluster_id: string;
  readonly assignment_id: string;
  readonly attempt_id: string;
  readonly epoch: number;
  readonly fence_epoch: number;
  readonly fence_attempt: number;
  readonly correlation_id: string;
  readonly payload_hash: string;
  readonly side: string;
  readonly state: string;
  readonly thread_node_id: string | null;
  readonly thread_id: string | null;
  readonly rev: number;
}

const COLUMNS = "dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, thread_node_id, thread_id, rev";

export const readDispatch = (reader: { get<T>(sql: string, params?: readonly unknown[]): T | undefined }, dispatchId: string): DispatchRow | undefined =>
  reader.get<DispatchRow>(`SELECT ${COLUMNS} FROM remote_dispatch WHERE dispatch_id = ?`, [dispatchId]);

export const threadRefOf = (r: DispatchRow): { readonly nodeId: string; readonly threadId: string } | null =>
  r.thread_id !== null && r.thread_node_id !== null ? { nodeId: r.thread_node_id, threadId: r.thread_id } : null;

export const refusal = (code: string, reason?: string): { readonly ok: false; readonly error: { readonly code: string; readonly reason?: string } } =>
  ({ ok: false, error: reason === undefined ? { code } : { code, reason } });

/** Отказ хранилища как отказ домена; секреты и тексты запросов сюда не попадают (только код и причина хранилища). */
export const storageRefusal = (r: Extract<StorageResult<unknown>, { ok: false }>): ReturnType<typeof refusal> =>
  refusal(`storage_${r.error.code}`, r.error.reason);

const blank = (v: unknown): boolean => typeof v !== "string" || v.trim() === "";
const nonNegInt = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Запись события журнала о переходе (data-schema.md §0a.7: доменная запись не фиксируется без события). */
export function recordDispatchEvent(
  tx: Tx, deps: DispatchDeps, row: DispatchRow, rev: number,
  e: { readonly action: string; readonly result: string; readonly confidence: "observed" | "reconciled"; readonly payload?: unknown; readonly threads?: readonly { readonly nodeId: string; readonly threadId: string }[] },
): void {
  const now = deps.clock.now();
  appendEvent(tx, {
    id: deps.newId(), originNodeId: deps.nodeId, sourceTs: now, receivedTs: now, confidence: e.confidence,
    actor: { kind: "system", id: "orchestration" }, action: e.action, correlationId: row.correlation_id,
    entityRefs: [{ type: "remote_dispatch", id: row.dispatch_id, rev }, ...(e.threads ?? []).map((t): EntityRef => ({ type: "thread", id: `${t.nodeId}:${t.threadId}`, rev: 0 }))], result: e.result, ...(e.payload === undefined ? {} : { payload: e.payload }),
  });
}

export interface RegisterInput {
  readonly dispatchId: string;
  readonly clusterId: string;
  readonly assignmentId: string;
  readonly attemptId: string;
  readonly epoch: number;
  readonly fenceEpoch: number;
  readonly fenceAttempt: number;
  readonly correlationId: string;
  readonly payloadHash: string;
  readonly side: "controller" | "executor";
}

export interface RegisterValue {
  readonly created: boolean;
  readonly state: string;
  readonly thread: { readonly nodeId: string; readonly threadId: string } | null;
}

/**
 * ADR-0005 §1 п.1–2: запись `registered` (с `payload_hash` и `epoch`) фиксируется до любого вызова BB. Повтор с тем же
 * `dispatch_id` и тем же хэшем возвращает текущее состояние и ссылку на тред, не вызывая BB; с другим хэшем — `DispatchConflict`.
 */
export function registerDispatch(deps: DispatchDeps, input: RegisterInput): DispatchResult<RegisterValue> {
  const bad =
    blank(input.dispatchId) || blank(input.clusterId) || blank(input.assignmentId) || blank(input.attemptId) || blank(input.correlationId) || blank(input.payloadHash) ||
    !nonNegInt(input.epoch) || !nonNegInt(input.fenceEpoch) || !nonNegInt(input.fenceAttempt) || (input.side !== "controller" && input.side !== "executor");
  if (bad) return refusal("invalid_request");
  const res = deps.uow.run((tx): DispatchResult<RegisterValue> => {
    const existing = readDispatch(tx, input.dispatchId);
    if (existing !== undefined) {
      if (existing.payload_hash !== input.payloadHash) return refusal("DispatchConflict");
      return { ok: true, value: { created: false, state: existing.state, thread: threadRefOf(existing) } };
    }
    if (tx.get("SELECT 1 AS x FROM remote_dispatch WHERE attempt_id = ? AND side = ?", [input.attemptId, input.side]) !== undefined) return refusal("attempt_side_taken");
    const now = deps.clock.now();
    tx.run(
      "INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, rev, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'registered', 1, ?, ?, ?)",
      [input.dispatchId, input.clusterId, input.assignmentId, input.attemptId, input.epoch, input.fenceEpoch, input.fenceAttempt, input.correlationId, input.payloadHash, input.side, now, now, deps.createdBy],
    );
    const row = readDispatch(tx, input.dispatchId) as DispatchRow;
    recordDispatchEvent(tx, deps, row, 1, { action: "dispatch.registered", result: "ok", confidence: "observed" });
    return { ok: true, value: { created: true, state: "registered", thread: null } };
  });
  return res.ok ? res.value : storageRefusal(res);
}

export interface ObservedThread {
  readonly dispatchId: string;
  readonly threadNodeId: string;
  readonly threadId: string;
  /** `event` — `thread.created`; `reconcile` — сверка; `spawn_response` — ответ нашего собственного вызова. Все идут этим путём (ADR-0003 §3 п.5). */
  readonly source: "event" | "reconcile" | "spawn_response";
  /** Наблюдаемая ревизия для ключа дедупликации `bb:thread.created:<threadId>:<observedRev>` (только `event`). */
  readonly observedRev?: number;
  /** Метаданные треда (недоверенные, ADR-0005 §4): тред принадлежит записи, только если ВСЕ ключи совпали с записью. */
  readonly threadMetadata: ImperiumMetadata;
  /** Проект треда: у `event` и `reconcile` сверяется с проектом намерения запуска (ADR-0005 §4); у ответа собственного вызова не нужен. */
  readonly threadProjectId?: string;
  /**
   * Модель, которую хост отдал для треда (`getThread`): строка — сверяется с запрошенной намерением (ADR-0005 §1 п.5), `null` — хост модель не
   * отдал (событие `dispatch.model_unverified`, владелец повторной проверки — сверка). Не задана — проверка модели не выполняется (вызывающий её не читал).
   */
  readonly observedModel?: string | null;
}

export type BindOutcome = "bound" | "already_bound" | "other_thread_bound" | "not_bindable" | "thread_not_owned";

const META_KEYS = ["clusterId", "dispatchId", "assignmentId", "attemptId", "epoch", "fence", "payloadHash"] as const;

/** Первое расхождение метаданных треда с записью реестра; `metadata` — это не наши метаданные вовсе. `null` — все семь ключей совпали. */
export function metadataMismatch(meta: ImperiumMetadata, cur: DispatchRow): string | null {
  if (meta.state !== "dispatch") return "metadata";
  const expected: Record<(typeof META_KEYS)[number], string | number> = {
    clusterId: cur.cluster_id, dispatchId: cur.dispatch_id, assignmentId: cur.assignment_id, attemptId: cur.attempt_id,
    epoch: cur.epoch, fence: cur.fence_attempt, payloadHash: cur.payload_hash,
  };
  return META_KEYS.find((k) => meta.value[k] !== expected[k]) ?? null;
}

/** Ожидаемые проект и модель — из намерения запуска (`dispatch:spawn:<id>`); нет намерения — сверить нечем. */
export function intentOf(reader: { get<T>(sql: string, params?: readonly unknown[]): T | undefined }, dispatchId: string): { readonly projectId?: string; readonly model?: string } {
  const r = reader.get<{ payload_json: string }>("SELECT payload_json FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${dispatchId}`]);
  if (r === undefined) return {};
  try {
    const p = JSON.parse(r.payload_json) as { projectId?: unknown; model?: unknown };
    const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
    const projectId = text(p.projectId);
    const model = text(p.model);
    return { ...(projectId === undefined ? {} : { projectId }), ...(model === undefined ? {} : { model }) };
  } catch {
    return {};
  }
}

/** Состояние попытки меняется только допустимым переходом словаря §0 (attempt-machine); иначе остаётся прежним. */
export function moveAttempt(tx: Tx, attemptId: string, to: ExecutionState, now: number): { readonly taskId: string; readonly moved: boolean } | undefined {
  const a = tx.get<{ execution_state: ExecutionState; rev: number; task_id: string }>("SELECT execution_state, rev, task_id FROM execution_attempt WHERE id = ?", [attemptId]);
  if (a === undefined) return undefined;
  if (a.execution_state === to || !transitionAttempt(a.execution_state, to).ok) return { taskId: a.task_id, moved: false };
  tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: attemptId }, rev: a.rev, set: { execution_state: to, updated_at: now } });
  return { taskId: a.task_id, moved: true };
}

/** ADR-0005 §1 п.5: модель в ответе не равна запрошенной → `stopped`, `ModelMismatch`, задача заблокирована, `stop` в outbox. Повторный вызов ничего не меняет. */
export function applyModelMismatch(tx: Tx, deps: DispatchDeps, dispatchId: string, threadId: string, requested: string, observed: string): void {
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

const eventExists = (tx: Tx, correlationId: string, action: string): boolean =>
  tx.get("SELECT 1 AS x FROM event WHERE correlation_id = ? AND action = ? LIMIT 1", [correlationId, action]) !== undefined;

/**
 * Проверка ожидаемой модели привязанного треда (ADR-0005 §1 п.5; общая для ответа spawn, события и сверки). Расхождение — `ModelMismatch`;
 * модель не отдана — одно событие `dispatch.model_unverified` (молчаливого пропуска нет; повторная проверка — у сверки); совпала после
 * неподтверждённой проверки — `dispatch.model_verified` (один раз). Нет запрошенной модели в намерении — проверять нечего.
 */
export function checkObservedModel(tx: Tx, deps: DispatchDeps, dispatchId: string, thread: { readonly nodeId: string; readonly threadId: string }, observed: string | null): void {
  const requested = intentOf(tx, dispatchId).model;
  if (requested === undefined) return;
  const cur = readDispatch(tx, dispatchId) as DispatchRow;
  if (observed === null) {
    if (!eventExists(tx, cur.correlation_id, "dispatch.model_unverified")) {
      recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.model_unverified", result: "model_not_observed", confidence: "observed", payload: { requested }, threads: [thread] });
    }
    return;
  }
  if (observed !== requested) return applyModelMismatch(tx, deps, dispatchId, thread.threadId, requested, observed);
  if (eventExists(tx, cur.correlation_id, "dispatch.model_unverified") && !eventExists(tx, cur.correlation_id, "dispatch.model_verified")) {
    recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.model_verified", result: "ok", confidence: "reconciled", payload: { requested }, threads: [thread] });
  }
}

export type BindResult = { readonly outcome: BindOutcome; readonly changed: boolean; readonly mismatch?: string };

/**
 * Привязка внутри чужой единицы работы (общая для события, сверки и ответа spawn); без собственной транзакции.
 * Событие и сверка: тред чужой, если любой из семи ключей метаданных или проект не совпал с записью (ADR-0005 §4, метаданные недоверенные).
 * Ответ собственного вызова — самое сильное доказательство: привязывается всегда, аномалия метаданных — событием; идентификатор
 * треда из ответа не теряется ни в одном исходе (событие с парой «узел:тред»).
 */
export function bindInTx(tx: Tx, deps: DispatchDeps, o: ObservedThread): BindResult | { readonly missing: true } {
  // Инвариант кода (заменяет CHECK схемы 0001): состояние bound без пары «узел + тред» невозможно. Откат всей единицы.
  if (blank(o.threadId) || blank(o.threadNodeId)) throw new InvalidArgument("Привязка без идентификатора треда или узла невозможна.", "thread_ref_required");
  const cur = readDispatch(tx, o.dispatchId);
  if (cur === undefined) return { missing: true };
  const own = o.source === "spawn_response";
  const thread = { nodeId: o.threadNodeId, threadId: o.threadId };
  // Тред другого узла не принадлежит этой записи (пара «узел + тред» квалифицирована, инвариант 5): записью владеет локальный узел.
  if (o.threadNodeId !== deps.nodeId) {
    if (own) recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.thread_candidate", result: "thread_not_owned", confidence: "observed", threads: [thread] });
    return { outcome: "thread_not_owned", changed: false, mismatch: "nodeId" };
  }
  const mismatch = metadataMismatch(o.threadMetadata, cur);
  if (own) {
    if (mismatch !== null && o.threadMetadata.state !== "absent") {
      recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.metadata_anomaly", result: "forged_or_invalid", confidence: "observed", payload: { state: o.threadMetadata.state, field: mismatch }, threads: [thread] });
    }
  } else {
    if (mismatch !== null) return { outcome: "thread_not_owned", changed: false, mismatch };
    if (o.threadProjectId === undefined || o.threadProjectId !== intentOf(tx, o.dispatchId).projectId) return { outcome: "thread_not_owned", changed: false, mismatch: "projectId" };
  }
  const now = deps.clock.now();
  if (o.source === "event") {
    const key = `bb:thread.created:${o.threadId}:${o.observedRev ?? 0}`;
    putInbox(tx, { id: `inbox:${key}`, source: "bb", sourceKey: key, payload: { dispatchId: o.dispatchId, threadId: o.threadId }, receivedTs: now });
  }
  const candidate = (outcome: BindOutcome, action: string, extra: readonly { readonly nodeId: string; readonly threadId: string }[] = []): BindResult => {
    // ADR-0005 §1 п.6: «событие привязало X, ответ вернул Y» — X остаётся binding_conflict при любом источнике (обе ссылки), не только у ответа.
    if (own || outcome === "other_thread_bound") recordDispatchEvent(tx, deps, cur, cur.rev, { action, result: outcome, confidence: "observed", threads: [thread, ...extra] });
    return { outcome, changed: false };
  };
  if (cur.state === "bound") {
    const same = cur.thread_id === o.threadId && cur.thread_node_id === o.threadNodeId;
    if (same) return { outcome: "already_bound", changed: false };
    const bound = threadRefOf(cur);
    return candidate("other_thread_bound", "dispatch.binding_conflict", bound === null ? [] : [bound]);
  }
  if (!transitionDispatch(cur.state, "bound") || (cur.state !== "spawning" && cur.state !== "unknown")) return candidate("not_bindable", "dispatch.thread_candidate");
  const res = tx.run(
    "UPDATE remote_dispatch SET state = 'bound', thread_node_id = ?, thread_id = ?, settled_at = ?, updated_at = ?, rev = rev + 1 WHERE dispatch_id = ? AND state IN ('spawning', 'unknown')",
    [o.threadNodeId, o.threadId, now, now, o.dispatchId],
  );
  if (res.changes !== 1) return candidate("not_bindable", "dispatch.thread_candidate");
  tx.run("UPDATE execution_attempt SET thread_node_id = ?, thread_id = ?, updated_at = ?, rev = rev + 1 WHERE id = ? AND thread_id IS NULL", [o.threadNodeId, o.threadId, now, cur.attempt_id]);
  recordDispatchEvent(tx, deps, cur, cur.rev + 1, { action: "dispatch.bound", result: "ok", confidence: o.source === "reconcile" ? "reconciled" : "observed", threads: [thread] });
  return { outcome: "bound", changed: true };
}

/**
 * Переход `spawning|unknown → bound` одним условным обновлением с записью события и проверкой, что тред принадлежит `dispatchId`.
 * Повтор, событие после сверки и сверка после события — `changed=false`, второго перехода нет. Заменяет `bindObservedThread` из startup.ts (T237 R-11).
 */
export function bindObservedThread(deps: DispatchDeps, o: Omit<ObservedThread, "source"> & { readonly source: "event" | "reconcile" }): DispatchResult<BindResult> {
  // «Ответ собственного spawn» обходит проверки принадлежности и доступен только обработчику исхода через `bindInTx` (Р2-1).
  if (o.source !== "event" && o.source !== "reconcile") return refusal("invalid_request");
  if (blank(o.threadId) || blank(o.threadNodeId)) return refusal("invalid_request");
  const res = deps.uow.run((tx) => {
    const bound = bindInTx(tx, deps, o);
    // Проверка ожидаемой модели на путях event и reconcile (ADR-0005 §1 п.5); только если вызывающий прочитал модель хоста.
    if (!("missing" in bound) && (bound.outcome === "bound" || bound.outcome === "already_bound") && o.observedModel !== undefined) {
      checkObservedModel(tx, deps, o.dispatchId, { nodeId: o.threadNodeId, threadId: o.threadId }, o.observedModel);
    }
    return bound;
  });
  if (!res.ok) return storageRefusal(res);
  return "missing" in res.value ? refusal("dispatch_not_found") : { ok: true, value: res.value };
}
