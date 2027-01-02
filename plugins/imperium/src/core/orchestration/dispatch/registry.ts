// Реестр dispatch ID (P3D-02, C-DSP-1 версия 1; ADR-0005 §1): автомат `remote_dispatch`, регистрация до любого вызова BB,
// привязка найденного треда. Локальный и удалённый запуск идут одним путём. Вызовов портов здесь нет: изменяющие вызовы
// хоста делает только диспетчер из намерения outbox (ADR-0001 п.4).
import { bindingWinner, clearPlan } from "./reconcile-policy.ts";
import { queueRoleObservation } from "../../storage/role-observation.ts";
import type { ClockPort, ImperiumMetadata } from "../../ports/index.ts";
import { putInbox } from "../../storage/inbox.ts";
import type { EntityRef } from "../../storage/hash-chain.ts";
import { appendEvent } from "../../storage/journal.ts";
import { changeCurrentWork, releaseConfirmedMismatch, releaseProvenStop, releaseStoppedGoneThread, reviveLostSpawn, stopForModelMismatch, type CurrentWorkResponse, type LateResponseReason } from "./current-work.ts";
import { cancelInTx, enqueue, markDoneInTx } from "../../storage/outbox.ts";
import type { SqlReader, StorageResult } from "../../storage/sql-port.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import { isClosedQuestion } from "../../storage/closed-question.ts";

export interface DispatchDeps {
  readonly uow: UnitOfWork;
  readonly clock: ClockPort;
  /** Локальный узел: пара «узел + тред» хранится квалифицированной (инвариант 5). */
  readonly nodeId: string;
  /** Идентификаторы событий и намерений: ядро случайных значений не порождает. */
  readonly newId: () => string;
  readonly createdBy: string;
  /** true — тред прошлой работы нужно только остановить. */
  readonly refuseBinding?: (tx: Tx, row: DispatchRow, threadId: string) => boolean;
  readonly onBound?: (tx: Tx, row: DispatchRow, thread: { nodeId: string; threadId: string }, now: number) => boolean;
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
  tx: Tx, deps: Pick<DispatchDeps, "clock" | "nodeId" | "newId">, row: DispatchRow, rev: number,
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
  if (malformed(input)) return refusal("invalid_request");
  const res = deps.uow.run((tx) => registerDispatchInTx(tx, deps, input));
  return res.ok ? res.value : storageRefusal(res);
}

const malformed = (input: RegisterInput): boolean =>
  [input.dispatchId, input.clusterId, input.assignmentId, input.attemptId, input.correlationId, input.payloadHash].some(blank) ||
  ![input.epoch, input.fenceEpoch, input.fenceAttempt].every(nonNegInt) || !["controller", "executor"].includes(input.side);

/** Та же запись в переданной транзакции (P3D-10): пуск пишет её вместе с попыткой и намерением. */
export function registerDispatchInTx(tx: Tx, deps: Omit<DispatchDeps, "uow">, input: RegisterInput): DispatchResult<RegisterValue> {
  if (malformed(input)) return refusal("invalid_request");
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
}

export interface ObservedThread {
  readonly dispatchId: string;
  readonly threadNodeId: string;
  readonly threadId: string;
  /** `event` — `thread.created`; `reconcile` — сверка; `spawn_response` — ответ нашего собственного вызова. Все идут этим путём (ADR-0003 §3 п.5). */
  readonly source: "event" | "reconcile" | "spawn_response";
  /** Наблюдаемая ревизия для ключа дедупликации `bb:thread.created:<threadId>:<observedRev>` (только `event`). */
  readonly observedRev?: number;
  readonly isRepeat?: boolean;
  /** Метаданные треда (недоверенные, ADR-0005 §4): тред принадлежит записи, только если ВСЕ ключи совпали с записью. */
  readonly threadMetadata: ImperiumMetadata;
  /** Проект треда: у `event` и `reconcile` сверяется с проектом намерения запуска (ADR-0005 §4); у ответа собственного вызова не нужен. */
  readonly threadProjectId?: string;
  /**
   * Модель, которую хост отдал для треда (`getThread`): строка — сверяется с запрошенной намерением (ADR-0005 §1 п.5), `null` — хост модель не
   * отдал (событие `dispatch.model_unverified`, владелец повторной проверки — сверка). Не задана — проверка модели не выполняется (вызывающий её не читал).
   */
  readonly observedModel?: string | null;
  /** Сверка увидела несколько тредов этого запуска: набор раунда. */
  readonly rivals?: readonly RoundCandidate[];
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

/** Ожидаемые проект, провайдер и модель — из намерения запуска (`dispatch:spawn:<id>`); нет намерения — сверить нечем. */
export function intentOf(reader: { get<T>(sql: string, params?: readonly unknown[]): T | undefined }, dispatchId: string): { readonly projectId?: string; readonly providerId?: string; readonly model?: string } {
  const r = reader.get<{ payload_json: string }>("SELECT payload_json FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${dispatchId}`]);
  return r === undefined ? {} : intentFields(r.payload_json);
}

function intentFields(payloadJson: string): { readonly projectId?: string; readonly providerId?: string; readonly model?: string } {
  try {
    const p = JSON.parse(payloadJson) as { projectId?: unknown; providerId?: unknown; model?: unknown };
    const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
    const projectId = text(p.projectId);
    const providerId = text(p.providerId);
    const model = text(p.model);
    return { ...(projectId === undefined ? {} : { projectId }), ...(providerId === undefined ? {} : { providerId }), ...(model === undefined ? {} : { model }) };
  } catch {
    return {};
  }
}

/** Ответ хоста глазами шлюза P3D-02b: числа и ссылки записи `remote_dispatch` (ADR-0003 §5). */
export const responseOf = (cur: DispatchRow): CurrentWorkResponse => ({ attempt_id: cur.attempt_id, assignment_id: cur.assignment_id, epoch: cur.epoch, fence_epoch: cur.fence_epoch, fence_attempt: cur.fence_attempt });

/** Ответ не относится к текущей работе: история (событие с причиной), текущая задача не меняется. */
export function recordLateResponse(tx: Tx, deps: Pick<DispatchDeps, "clock" | "nodeId" | "newId">, cur: DispatchRow, rev: number, reason: LateResponseReason, via: string): void {
  recordDispatchEvent(tx, deps, cur, rev, { action: "dispatch.late_response", result: reason, confidence: "observed", payload: { reason, via, attempt_id: cur.attempt_id, assignment_id: cur.assignment_id, epoch: cur.epoch, fence_epoch: cur.fence_epoch, fence_attempt: cur.fence_attempt } });
}

/** Одна фраза из закрытого перечня на оба места: новую очистка без списка значений откатила бы вместе с привязкой (D873). */
export const MANY_THREADS = "Найдено несколько тредов одного запуска: оставлен ранний, остальные остановлены и архивируются. Проверьте результат.";

/** Ставился ли по записи разговор о нескольких тредах: след, конфликт привязки или вопрос. */
export const conflictSeen = (reader: SqlReader, row: DispatchRow): boolean => reader.get(
  `SELECT 1 FROM event WHERE correlation_id = ? AND action IN ('dispatch.rivals_seen','dispatch.binding_conflict')
   UNION ALL SELECT 1 FROM question WHERE id IN ('question:duplicate_thread_needs_owner:' || ?, 'question:binding_conflict:' || ?) LIMIT 1`,
  [row.correlation_id, row.dispatch_id, row.dispatch_id],
) !== undefined;

/** Последнее увиденное о вторых тредах: `dispatch.rivals_seen` либо `dispatch.rivals_gone`. */
export const rivalsState = (reader: SqlReader, row: DispatchRow): string | undefined => reader.get<{ action: string }>(
  "SELECT action FROM event WHERE correlation_id = ? AND action IN ('dispatch.rivals_seen','dispatch.rivals_gone') ORDER BY seq DESC LIMIT 1",
  [row.correlation_id],
)?.action;

/** Увиденный второй тред: след и вопрос владельцу одной транзакцией — держит попытку только открытый вопрос (D992). */
function noteRivals(tx: Tx, deps: DispatchDeps, row: DispatchRow, thread: { readonly nodeId: string; readonly threadId: string }, seen: readonly RoundCandidate[]): void {
  recordDispatchEvent(tx, deps, row, row.rev, { action: "dispatch.rivals_seen", result: "multiple_threads", confidence: "reconciled", threads: [thread] });
  if (hasIssuedRetry(tx, row)) {
    const owned = seen.filter((c) => c.verdict === "owned").map((c) => `${c.node_id}:${c.thread_id}`);
    return restoreDuplicateQuestion(tx, deps, row, [`${thread.nodeId}:${thread.threadId}`, ...owned], seen);
  }
  askBindingConflict(tx, deps, row, MANY_THREADS, seen);
}

/**
 * Конфликт привязки: вопрос владельцу и раунд с набором, который сверка увидела. `text` — постоянная строка из кода; вопрос
 * не ждёт списка значений, иначе откатил бы остановку лишних тредов той же единицей (D873).
 */
export function askBindingConflict(tx: Tx, deps: DispatchDeps, row: DispatchRow, text: string, candidates: readonly RoundCandidate[]): void {
  const key = `binding_conflict:${row.dispatch_id}`;
  const taskId = tx.get<{ task_id: string }>("SELECT task_id FROM execution_attempt WHERE id = ?", [row.attempt_id])?.task_id ?? "";
  raiseQuestion(tx, deps, { key, taskId, code: "dispatch.binding_conflict", text, detail: { dispatchId: row.dispatch_id } });
  openReconcileRound(tx, deps, { intent: { kind: "spawn", dispatchId: row.dispatch_id }, row, attemptId: row.attempt_id, questionId: `question:${key}`, candidates });
}

/** Хост назвал другую модель, чем запрошена. Не назвал вовсе или её не просили — не чужая. */
export function foreignModel(reader: Parameters<typeof intentOf>[0], dispatchId: string, observed: string | null | undefined): boolean {
  if (typeof observed !== "string") return false;
  const requested = intentOf(reader, dispatchId).model;
  return requested !== undefined && observed !== requested;
}

/** ADR-0005 §1 п.5 через шлюз P3D-02b: `stopped`/`model_unavailable` только для текущей работы; иначе `dispatch.late_response`. Повтор ничего не меняет. */
export function applyModelMismatch(tx: Tx, deps: DispatchDeps, dispatchId: string, threadId: string, requested: string, observed: string): void {
  const now = deps.clock.now();
  const cur = readDispatch(tx, dispatchId) as DispatchRow;
  const marked = tx.run("UPDATE remote_dispatch SET last_error_code = 'ModelMismatch', updated_at = ?, rev = rev + 1 WHERE dispatch_id = ? AND (last_error_code IS NULL OR last_error_code <> 'ModelMismatch')", [now, dispatchId]);
  if (marked.changes !== 1) return;
  const changed = stopForModelMismatch(tx, responseOf(cur), now);
  enqueue(tx, { id: deps.newId(), kind: "thread.stop", effectClass: "idempotent", payload: { threadId }, dedupeKey: `dispatch:stop:${dispatchId}`, correlationId: cur.correlation_id, createdAt: now, createdBy: deps.createdBy, origin: { kind: "internal", nodeId: deps.nodeId, step: "model_mismatch" } });
  const stoppedTask = changed.allow && changed.attemptMoved
    ? tx.get<{ task_id: string }>("SELECT task_id FROM execution_attempt WHERE id=?", [cur.attempt_id])?.task_id : null;
  recordDispatchEvent(tx, deps, cur, cur.rev + 1, {
    action: "dispatch.model_mismatch", result: "ModelMismatch", confidence: "observed",
    threads: [{ nodeId: deps.nodeId, threadId }], payload: { requested, observed, stoppedTask, ...responseOf(cur) },
  });
  if (!changed.allow) recordLateResponse(tx, deps, cur, cur.rev + 1, changed.reason, "model_mismatch");
}

/** Повтор выдан, ответа на него нет и уже не будет: намерение не в очереди и не у хоста. */
export function responseLost(tx: SqlReader, row: DispatchRow): boolean {
  if (!hasIssuedRetry(tx, row) || modelEvent(tx, row, "dispatch.retry_response")) return false;
  return tx.get("SELECT 1 FROM outbox WHERE dedupe_key = ? AND state IN ('pending', 'inflight')", [`dispatch:spawn:${row.dispatch_id}`]) === undefined;
}

/** Что сверка узнала о конкурентах привязанного треда чтением хоста и журнала до транзакции. */
export interface ModelEvidence {
  readonly rivals: readonly string[];
}

type ReadModelEvidence = (tx: SqlReader, row: DispatchRow) => ModelEvidence;

// До установленного исхода повтора X может оказаться вторым живым тредом. Потерянный ответ без конкурентов ждать нечего.
function provisionalMismatch(tx: Tx, row: DispatchRow, observed: string, requested: string, evidence: ModelEvidence | ReadModelEvidence | undefined): boolean {
  if (observed === requested || !hasIssuedRetry(tx, row) || modelEvent(tx, row, "dispatch.retry_response")) return false;
  const found = typeof evidence === "function" ? evidence(tx, row) : evidence;
  return found === undefined || found.rivals.length > 0 || !responseLost(tx, row);
}

// Старые записи без ссылки на тред относятся к первой привязке.
export function modelEvent(reader: SqlReader, row: DispatchRow, action: string, result?: string): boolean {
  return reader.get(`SELECT 1 FROM event e JOIN json_each(e.entity_refs_json) d
    WHERE e.correlation_id=? AND e.action=? AND json_extract(d.value,'$.type')='remote_dispatch'
      AND json_extract(d.value,'$.id')=?${result === undefined ? "" : " AND e.result=?"} AND (
        EXISTS (SELECT 1 FROM json_each(e.entity_refs_json) t WHERE json_extract(t.value,'$.type')='thread' AND json_extract(t.value,'$.id')=?)
        OR NOT EXISTS (SELECT 1 FROM json_each(e.entity_refs_json) t WHERE json_extract(t.value,'$.type')='thread')
      ) LIMIT 1`, [row.correlation_id, action, row.dispatch_id, ...(result === undefined ? [] : [result]), `${row.thread_node_id}:${row.thread_id}`]) !== undefined;
}

/**
 * Проверка ожидаемой модели привязанного треда (ADR-0005 §1 п.5; общая для ответа spawn, события и сверки). Расхождение — `ModelMismatch`;
 * модель не отдана — одно событие `dispatch.model_unverified` (молчаливого пропуска нет; повторная проверка — у сверки); совпала —
 * `dispatch.model_verified` (один раз). Нет запрошенной модели в намерении — проверять нечего.
 */
export function checkObservedModel(tx: Tx, deps: DispatchDeps, dispatchId: string, thread: { readonly nodeId: string; readonly threadId: string }, observed: string | null, evidence?: ModelEvidence | ReadModelEvidence): void {
  const requested = intentOf(tx, dispatchId).model;
  if (requested === undefined) return;
  const cur = readDispatch(tx, dispatchId) as DispatchRow;
  if (cur.thread_node_id !== thread.nodeId || cur.thread_id !== thread.threadId) {
    recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.late_response", result: "binding_changed", confidence: "observed", threads: [thread], payload: { observed } });
    return;
  }
  if (observed === null || provisionalMismatch(tx, cur, observed, requested, evidence)) {
    const report = observed === null
      ? { result: "model_not_observed", payload: { requested } }
      : { result: "model_mismatch_pending", payload: { requested, observed } };
    if (!modelEvent(tx, cur, "dispatch.model_unverified", observed === null ? undefined : report.result)) {
      recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.model_unverified", confidence: "observed", threads: [thread], ...report });
    }
    return;
  }
  if (observed !== requested) return applyModelMismatch(tx, deps, dispatchId, thread.threadId, requested, observed);
  confirmModel(tx, deps, cur, requested, thread);
}

/**
 * P3D-11: положительный факт пишется при каждом совпадении, один раз на тред. `source` называет, что именно наблюдали:
 * настройку исполнения, с которой BB ведёт тред, а не ответ провайдера.
 */
function confirmModel(tx: Tx, deps: DispatchDeps, row: DispatchRow, requested: string, thread: { readonly nodeId: string; readonly threadId: string }): void {
  if (modelEvent(tx, row, "dispatch.model_verified")) return;
  const confidence = modelEvent(tx, row, "dispatch.model_unverified") ? "reconciled" : "observed";
  recordDispatchEvent(tx, deps, row, row.rev, { action: "dispatch.model_verified", result: "ok", confidence, payload: { requested, source: "host_execution_options" }, threads: [thread] });
}

export function issuedRetry(tx: SqlReader, dispatchId: string, attempts: number): boolean {
  return attempts > 1 && tx.get(`SELECT 1 FROM event e JOIN json_each(e.entity_refs_json) ref
    WHERE e.action='dispatch.spawn_retried' AND e.correlation_id=(SELECT correlation_id FROM remote_dispatch WHERE dispatch_id=?)
    AND json_extract(ref.value,'$.type')='remote_dispatch' AND json_extract(ref.value,'$.id')=? LIMIT 1`, [dispatchId, dispatchId]) !== undefined;
}

export function hasIssuedRetry(tx: SqlReader, row: DispatchRow): boolean {
  const intent = tx.get<{ attempts: number }>("SELECT attempts FROM outbox WHERE dedupe_key=?", [`dispatch:spawn:${row.dispatch_id}`]);
  return intent !== undefined && issuedRetry(tx, row.dispatch_id, intent.attempts);
}

/**
 * ADR-0005 §2 п.5 (T380, Q-T388-1): запись стала `bound` любым путём — намерение `dispatch:spawn:<id>` закрывается в той же единице работы:
 * `pending` → `cancelled` (`present`: тред уже есть, второй вызов не нужен), `unknown` → `done` (`present`); `inflight` не трогается (хост уже вызван,
 * исход примет ответ или сверка), терминальные — тоже. Внешних вызовов нет, переходы слоя хранения — на текущей транзакции: сбой откатывает и привязку.
 */
export function settleSpawnIntent(tx: Tx, deps: DispatchDeps, dispatchId: string): void {
  const intent = tx.get<{ id: string; state: string }>("SELECT id, state FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${dispatchId}`]);
  if (intent === undefined) return;
  const now = deps.clock.now();
  if (intent.state === "pending") cancelInTx(tx, intent.id, { now, error: "thread_present", reconciliation: "present" });
  else if (intent.state === "unknown") markDoneInTx(tx, intent.id, { now, reconciliation: "present" });
}

/**
 * S-03 (T388, T380): блок `unknown_attempt_state`, поставленный сверкой (отметка `meta dispatch_block:<attempt_id>` со значением «прежняя
 * доступность»), снимается при привязке: доступность возвращается к прежней (в том числе к паузе); чужой блок (нет отметки или причина другая — например,
 * владелец поставил паузу) остаётся. Открытые вопросы сверки → `superseded`, по одному событию `question.superseded{reason:"bound"}` на вопрос.
 */
/** Что нужно снятию блока сверки: ни базы, ни хоста. */
type MarkDeps = Pick<DispatchDeps, "clock" | "nodeId" | "newId" | "createdBy">;

interface RecoveryMark {
  readonly availability: string;
  readonly block_reason: string | null;
}

function recoveryMarks(tx: Tx, attemptId: string): { key: string; value: string }[] {
  return tx.all("SELECT key,value FROM meta WHERE key = ? OR (substr(key,1,11) = 'send_block:' AND json_extract(value,'$.attemptId') = ?)", [`dispatch_block:${attemptId}`, attemptId]);
}

export function rememberBlock(tx: Tx, deps: MarkDeps, row: DispatchRow, key: string, previous: RecoveryMark): void {
  const prior = recoveryMarks(tx, row.attempt_id)[0];
  // Паузу удерживает сама команда. Снимок send не должен ставить её заново после возобновления.
  const snapshot: RecoveryMark = prior ? JSON.parse(prior.value) : previous;
  const saved = key.startsWith("send_block:") && snapshot.availability === "paused"
    ? { availability: "runnable", block_reason: null } : snapshot;
  const now = deps.clock.now();
  tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,?) ON CONFLICT(key) DO NOTHING", [key, JSON.stringify({ availability: saved.availability, block_reason: saved.block_reason, attemptId: row.attempt_id }), now, now, deps.createdBy]);
}

/** Перед снятием снимка передаём его всем ещё неизвестным отправкам этого треда. */
function preservePendingSends(tx: Tx, deps: MarkDeps, row: DispatchRow, previous: RecoveryMark) {
  const unknown = tx.all<{ id: string }>(`SELECT id FROM outbox WHERE kind='thread.send' AND state='unknown'
    AND (json_extract(payload_json,'$.threadId')=? OR EXISTS (
      SELECT 1 FROM event e JOIN json_each(e.entity_refs_json) t JOIN json_each(e.entity_refs_json) r
      WHERE e.correlation_id=? AND e.action='dispatch.bound' AND json_extract(t.value,'$.type')='thread'
      AND json_extract(t.value,'$.id')=? || ':' || json_extract(outbox.payload_json,'$.threadId')
      AND json_extract(r.value,'$.type')='remote_dispatch' AND json_extract(r.value,'$.id')=?))`, [row.thread_id, row.correlation_id, deps.nodeId, row.dispatch_id]);
  for (const send of unknown) rememberBlock(tx, deps, row, `send_block:${send.id}`, previous);
}

function releaseEscalation(tx: Tx, deps: MarkDeps, row: DispatchRow, marks: { key: string }[], to: RecoveryMark, now: number, outboxId?: string) {
  const blocks = {
    spawn: marks.some(m => m.key.startsWith("dispatch_block:")),
    sends: marks.filter(m => m.key.startsWith("send_block:")).map(m => m.key.slice(11)),
  };
  const { restore } = clearPlan(blocks, outboxId === undefined ? { kind: "spawn" } : { kind: "send", outboxId });
  const response = responseOf(row);
  if (restore) {
    const recovered = (outboxId === undefined ? undefined : releaseConfirmedMismatch(tx, response, deps.nodeId, outboxId, now))
      ?? releaseStoppedGoneThread(tx, response, to, now)
      ?? releaseProvenStop(tx, response, to, row.dispatch_id, now);
    if (recovered) return { changed: recovered, questionsChecked: true };
  }
  const release = { from: { availability: "unknown", block_reason: "unknown_attempt_state" }, to };
  const changed = changeCurrentWork(tx, response, restore ? { kind: "escalation", release } : { kind: "escalation" }, now);
  return { changed, questionsChecked: false };
}

/** Неясные отправки попытки с доказанной остановкой: их блоки снимаются тем же правилом, что у сверки (D865). */
export function releaseStoppedSends(tx: Tx, deps: MarkDeps, attemptId: string): void {
  const found = tx.get<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch WHERE attempt_id = ? ORDER BY state = 'bound' DESC LIMIT 1", [attemptId]);
  const row = found && readDispatch(tx, found.dispatch_id);
  if (!row) return;
  const marks = recoveryMarks(tx, attemptId);
  const sends = marks.filter(mark => mark.key.startsWith("send_block:"));
  const [first] = sends;
  if (!first) return;
  const now = deps.clock.now();
  // Отметки уходят вместе и блок пересчитывается один раз: поодиночке `clearPlan` держит блок, пока отметок больше одной,
  // а `preservePendingSends` возвращает снятые. Пересчёту видна одна отметка отправки; блок запуска остаётся при нём.
  const seen = marks.filter(mark => mark === first || !sends.includes(mark));
  liftMarks(tx, deps, row, seen, JSON.parse(first.value), now, sends.map(mark => mark.key), first.key.slice("send_block:".length));
  for (const { key } of sends) supersedeQuestions(tx, deps, row, now, key.slice("send_block:".length));
}

/** Пересчёт блока по отметкам и удаление `keys`; `false` — отказ для блока запуска: отметка и вопросы остаются. */
function liftMarks(tx: Tx, deps: MarkDeps, row: DispatchRow, marks: { key: string }[], previous: RecoveryMark, now: number, keys: readonly string[], outboxId?: string): boolean {
  const { changed, questionsChecked } = releaseEscalation(tx, deps, row, marks, previous, now, outboxId);
  if (!changed.allow) {
    recordLateResponse(tx, deps, row, row.rev, changed.reason, "clear_escalation");
    if (outboxId === undefined) return false;
  }
  for (const key of keys) tx.run("DELETE FROM meta WHERE key = ?", [key]);
  if (changed.allow && !questionsChecked) applyOpenQuestionBlock(tx, deps, row);
  return true;
}

export function clearEscalation(tx: Tx, deps: MarkDeps, row: DispatchRow, outboxId?: string): void {
  const now = deps.clock.now();
  const markKey = outboxId === undefined ? `dispatch_block:${row.attempt_id}` : `send_block:${outboxId}`;
  const own = recoveryMarks(tx, row.attempt_id).find(mark => mark.key === markKey);
  if (own !== undefined) {
    const previous: RecoveryMark = JSON.parse(own.value);
    preservePendingSends(tx, deps, row, previous);
    if (!liftMarks(tx, deps, row, recoveryMarks(tx, row.attempt_id), previous, now, [markKey], outboxId)) return;
  }
  supersedeQuestions(tx, deps, row, now, outboxId);
}

/** Коды вопросов сверки об исходе пуска: ключ вопроса — код и попытка. */
const UNKNOWN_CODES = ["dispatch.unknown_attempt_state", "dispatch.forged_thread_blocks_retry", "attempt.host_mismatch"];

function supersedeQuestions(tx: Tx, deps: MarkDeps, row: DispatchRow, now: number, outboxId?: string) {
  const questions = outboxId === undefined
    ? UNKNOWN_CODES.map(code => `question:${code}:${row.attempt_id}`)
    : [`question:send.reconciliation_required:${outboxId}`];
  for (const qid of questions) supersedeQuestion(tx, deps, row, qid, "bound", now);
}

/** Закрывает открытый вопрос `code` по попытке; `false` — открытого не было. */
function supersedeOwn(tx: Tx, deps: MarkDeps, attemptId: string, code: string): boolean {
  const qid = `question:${code}:${attemptId}`;
  const found = tx.get<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch WHERE attempt_id = ? ORDER BY state = 'bound' DESC LIMIT 1", [attemptId]);
  const row = found && readDispatch(tx, found.dispatch_id);
  if (!row || tx.get("SELECT 1 FROM question WHERE id = ? AND status = 'open'", [qid]) === undefined) return false;
  supersedeQuestion(tx, deps, row, qid, "stopped");
  return true;
}

/** Остановка доказана (T1564): вопрос о пропавшем треде этой попытки решён самой остановкой. `false` — открытого не было. */
export const supersedeGoneQuestion = (tx: Tx, deps: MarkDeps, attemptId: string): boolean => supersedeOwn(tx, deps, attemptId, "attempt.thread_gone");

/** Попытку заменил новый пуск: вопросы сверки об её исходе отвечать больше нечем. `false` — открытых не было. */
export function supersedeUnknownQuestions(tx: Tx, deps: MarkDeps, attemptId: string): boolean {
  const closed = UNKNOWN_CODES.map(code => supersedeOwn(tx, deps, attemptId, code)).includes(true);
  const unreadable = tx.all<DispatchRow>(`SELECT ${COLUMNS} FROM remote_dispatch WHERE attempt_id = ?
    AND EXISTS (SELECT 1 FROM question WHERE id = 'question:dispatch.reconcile_stuck:' || remote_dispatch.dispatch_id AND status = 'open')`, [attemptId]);
  for (const row of unreadable) supersedeQuestion(tx, deps, row, `question:dispatch.reconcile_stuck:${row.dispatch_id}`, "stopped");
  return closed || unreadable.length > 0;
}

/** Системное закрытие вопроса сверки: открытый переходит в `superseded` с событием; владелец на него уже не отвечает. */
export function supersedeQuestion(tx: Tx, deps: MarkDeps, row: DispatchRow, qid: string, reason: string, now = deps.clock.now()): void {
  if (tx.run("UPDATE question SET status = 'superseded', updated_at = ?, rev = rev + 1 WHERE id = ? AND status = 'open'", [now, qid]).changes > 0) {
    recordDispatchEvent(tx, deps, row, row.rev, { action: "question.superseded", result: "superseded", confidence: "reconciled", payload: { questionId: qid, reason } });
  }
}

export type BindResult = { readonly outcome: BindOutcome; readonly changed: boolean; readonly mismatch?: string; readonly historical?: true };

// ── раунд сверки (P3D-03e): что сверка показала владельцу ──

/** `not_ours` — нет среди наших тредов при текущем чтении хоста; `recorded` — известен только по журналу или прежним ссылкам вопроса (D533). */
export type Verdict = "owned" | "forged" | "not_ours" | "recorded";
export interface RoundCandidate {
  readonly node_id: string;
  readonly thread_id: string;
  readonly verdict: Verdict;
  readonly deleted: boolean;
}

// Из повторов одной пары остаётся вердикт с меньшим рангом: текущее чтение важнее журнала, отказ важнее принадлежности.
const VERDICT_RANK: Readonly<Record<Verdict, number>> = { forged: 0, not_ours: 1, owned: 2, recorded: 3 };
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Набор раунда: по возрастанию `node_id`, затем `thread_id` (сравнение строк JS), без повторов по паре «узел, тред». */
export function orderCandidates(candidates: readonly RoundCandidate[]): RoundCandidate[] {
  const sorted = [...candidates].sort((a, b) => byText(a.node_id, b.node_id) || byText(a.thread_id, b.thread_id) || VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict]);
  return sorted.filter((c, i) => c.node_id !== sorted[i - 1]?.node_id || c.thread_id !== sorted[i - 1]?.thread_id);
}

const candidatesKey = (list: readonly RoundCandidate[]): string => JSON.stringify(list.map((c) => [c.node_id, c.thread_id, c.verdict, c.deleted]));

/** Раунд прежний: тот же набор и не назван другой вопрос (D735). `null` — вопрос этим наблюдением не ставится. */
function sameRound(payloadJson: string, questionId: string | null, candidates: readonly RoundCandidate[]): boolean {
  const last = JSON.parse(payloadJson) as { question_id: string | null; candidates: RoundCandidate[] };
  return candidatesKey(last.candidates) === candidatesKey(candidates) && (questionId === null || last.question_id === questionId);
}

export interface RoundInput {
  /** Намерение outbox раунда: запуск записи либо отправка по идентификатору. */
  readonly intent: { readonly kind: "spawn"; readonly dispatchId: string } | { readonly kind: "send"; readonly outboxId: string };
  readonly row?: DispatchRow | undefined;
  readonly attemptId?: string | undefined;
  readonly questionId: string | null;
  readonly candidates: readonly RoundCandidate[];
}

interface RoundIntent {
  readonly id: string;
  readonly payload_json: string;
}

const roundIntent = (tx: Tx, intent: RoundInput["intent"]): RoundIntent | undefined =>
  intent.kind === "spawn"
    ? tx.get<RoundIntent>("SELECT id, payload_json FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${intent.dispatchId}`])
    : tx.get<RoundIntent>("SELECT id, payload_json FROM outbox WHERE id = ?", [intent.outboxId]);

/** Проект раунда: из связей попытки, иначе из сохранённого намерения, иначе пусто (строка идёт в общую очередь). */
function roundScope(tx: Tx, attemptId: string | undefined, intent: RoundIntent): { readonly project_id?: string } {
  const linked = attemptId === undefined ? undefined
    : tx.get<{ project_id: string | null }>("SELECT t.project_id FROM execution_attempt a JOIN task t ON t.id = a.task_id WHERE a.id = ?", [attemptId])?.project_id;
  const project = linked ?? intentFields(intent.payload_json).projectId;
  return project === undefined ? {} : { project_id: project };
}

/**
 * Событие `reconcile.opened` в транзакции вызывающего: пишется, когда открытия не было, набор кандидатов намерения отличается от
 * прошлого либо поставлен другой вопрос (D735). `event.seq` последнего открытия — номер раунда для ответа владельца (P3D-03b).
 * Нет намерения outbox — отказ всей единицы: вопрос без раунда остался бы без ответа.
 */
export function openReconcileRound(tx: Tx, deps: DispatchDeps, o: RoundInput): void {
  const intent = roundIntent(tx, o.intent);
  if (intent === undefined) throw new InvalidArgument("Нет намерения outbox для раунда сверки.", "intent_not_found");
  const correlationId = o.intent.kind === "send" ? `send:${intent.id}` : o.row!.correlation_id;
  const candidates = orderCandidates(o.candidates);
  const last = tx.get<{ payload_json: string }>(
    "SELECT payload_json FROM event WHERE correlation_id = ? AND action = 'reconcile.opened' AND origin_node_id = ? AND json_extract(payload_json, '$.intent_id') = ? ORDER BY seq DESC LIMIT 1",
    [correlationId, deps.nodeId, intent.id],
  );
  if (last !== undefined && sameRound(last.payload_json, o.questionId, candidates)) return;
  const record = o.row === undefined ? undefined : readDispatch(tx, o.row.dispatch_id);
  const now = deps.clock.now();
  appendEvent(tx, {
    id: deps.newId(), originNodeId: deps.nodeId, sourceTs: now, receivedTs: now, confidence: "reconciled", actor: { kind: "system", id: "orchestration" },
    action: "reconcile.opened", correlationId, entityRefs: [{ type: "outbox", id: intent.id, rev: 0 }], result: "opened",
    payload: {
      intent_id: intent.id, kind: o.intent.kind, attempt_id: o.attemptId ?? null, dispatch_id: record?.dispatch_id ?? null, dispatch_rev: record?.rev ?? null,
      question_id: o.questionId, scope: roundScope(tx, o.attemptId, intent), candidates,
    },
  });
}

/**
 * Текст вопроса и его варианты перед записью (P7-08b): класс «текст». Вопрос из перечня фраз с подробностями по закрытой
 * схеме (`storage/closed-question.ts`) не ждёт списка значений (D873, D913).
 */
function questionText(tx: Tx, text: string, options: { readonly code: string; readonly detail: unknown }): { readonly text: string; readonly options: string } {
  const clean = cleanerOf(tx);
  if (clean === undefined) return { text, options: JSON.stringify(options) };
  const closed = isClosedQuestion(options.code, text, options.detail);
  const cleaned = <T>(value: T): T => (closed ? clean.identifiers(value) : clean.text(value));
  return { text: cleaned(text), options: JSON.stringify(cleaned(options)) };
}

/**
 * Вопрос в очередь внимания (таблица `question`, адресат — владелец); один на ключ, повтор сверки не плодит вопросы.
 * Закрытый вопрос при том же исходе открывается заново: задача не остаётся заблокированной без открытого вопроса.
 */
export function raiseQuestion(tx: Tx, deps: DispatchDeps, o: { readonly key: string; readonly taskId: string; readonly code: string; readonly text: string; readonly detail: unknown }): void {
  const task = tx.get<{ campaign_id: string }>("SELECT campaign_id FROM task WHERE id = ?", [o.taskId]);
  if (task === undefined) return;
  const now = deps.clock.now();
  const { text, options } = questionText(tx, o.text, { code: o.code, detail: o.detail });
  const inserted = tx.run(
    "INSERT INTO question (id, campaign_id, addressee, text, options_json, blocks_json, status, created_at, updated_at, created_by) VALUES (?, ?, 'owner', ?, ?, ?, 'open', ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    [`question:${o.key}`, task.campaign_id, text, options, JSON.stringify([o.taskId]), now, now, deps.createdBy],
  );
  if (inserted.changes === 0) tx.run("UPDATE question SET status = 'open', text = ?, options_json = ?, updated_at = ?, rev = rev + 1 WHERE id = ? AND status <> 'open'", [text, options, now, `question:${o.key}`]);
}

function updateDuplicateQuestion(tx: Tx, deps: DispatchDeps, key: string, text: string, detail: unknown): void {
  const stored = questionText(tx, text, { code: "duplicate_thread_needs_owner", detail });
  tx.run("UPDATE question SET options_json=?,text=?,updated_at=?,rev=rev+1 WHERE id=?", [stored.options, stored.text, deps.clock.now(), `question:${key}`]);
}

/** По сохранённому конфликту поднимается один вопрос даже после перезапуска. */
export function restoreDuplicateQuestion(tx: Tx, deps: DispatchDeps, row: DispatchRow, refs: readonly string[], seen: readonly RoundCandidate[] = [], reopen = false): void {
  if (refs.length === 0) return;
  const key = `duplicate_thread_needs_owner:${row.dispatch_id}`;
  const existing = tx.get<{ status: string; options_json: string }>("SELECT status,options_json FROM question WHERE id=?", [`question:${key}`]);
  if (existing && existing.status !== "open" && !reopen) return;
  const task = tx.get<{ task_id: string }>("SELECT task_id FROM execution_attempt WHERE id = ?", [row.attempt_id]);
  if (!task) return;
  const prior: string[] = existing ? JSON.parse(existing.options_json).detail.threads : [];
  const bound = threadRefOf(row);
  const threads = Array.from(new Set([...prior, ...refs, ...(bound ? [`${bound.nodeId}:${bound.threadId}`] : [])])).sort();
  const detail = { dispatchId: row.dispatch_id, threads };
  const text = `Возможный дубликат запуска. Проверьте треды: ${threads.join(", ")}.`;
  if (existing?.status !== "open") raiseQuestion(tx, deps, { key, taskId: task.task_id, code: "duplicate_thread_needs_owner", text, detail });
  else if (threads.length !== prior.length) updateDuplicateQuestion(tx, deps, key, text, detail);
  openReconcileRound(tx, deps, {
    intent: { kind: "spawn", dispatchId: row.dispatch_id }, row, attemptId: row.attempt_id, questionId: `question:${key}`,
    candidates: [...seen, ...threads.map(recordedCandidate)],
  });
  applyOpenQuestionBlock(tx, deps, row);
}

/** Ссылка вопроса `узел:тред`; если текущее чтение тред не назвало, в наборе он `recorded`. */
function recordedCandidate(ref: string): RoundCandidate {
  const cut = ref.indexOf(":");
  return { node_id: ref.slice(0, cut), thread_id: ref.slice(cut + 1), verdict: "recorded", deleted: false };
}

/** Открытый вопрос о дубликате записи или о пропавшем треде попытки держит задачу и после снятия «неизвестно». */
function applyOpenQuestionBlock(tx: Tx, deps: MarkDeps, row: DispatchRow) {
  const held = [`question:duplicate_thread_needs_owner:${row.dispatch_id}`, `question:attempt.thread_gone:${row.attempt_id}`];
  if (!tx.get("SELECT 1 FROM question WHERE id IN (?, ?) AND status='open'", held)) return;
  const changed = changeCurrentWork(tx, responseOf(row), { kind: "escalation", block: { availability: "waiting_decision", reason: "decision_pending" } }, deps.clock.now());
  // У закрытой задачи вопрос хранит факт конкуренции. Повтор установки блока не является новым ответом хоста.
  if (!changed.allow && changed.reason !== "task_closed") recordLateResponse(tx, deps, row, row.rev, changed.reason, "binding_conflict");
}

function competingResponse(tx: Tx, deps: DispatchDeps, row: DispatchRow, o: ObservedThread): BindResult {
  const previous = threadRefOf(row)!;
  const response = { nodeId: o.threadNodeId, threadId: o.threadId };
  const winner = bindingWinner({ fromEvent: { threadRef: previous }, fromResponse: { threadRef: response, isRepeat: o.isRepeat === true } });
  const replaced = winner.bindTo.threadId !== previous.threadId || winner.bindTo.nodeId !== previous.nodeId;
  const now = deps.clock.now();
  if (replaced) {
    const prior = recoveryMarks(tx, row.attempt_id)[0];
    if (prior) preservePendingSends(tx, deps, row, JSON.parse(prior.value));
    tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: row.dispatch_id }, rev: row.rev, set: { thread_node_id: response.nodeId, thread_id: response.threadId, settled_at: now, updated_at: now } });
    tx.run("UPDATE execution_attempt SET thread_node_id=?,thread_id=?,updated_at=?,rev=rev+1 WHERE id=? AND thread_node_id=? AND thread_id=?", [response.nodeId, response.threadId, now, row.attempt_id, previous.nodeId, previous.threadId]);
  }
  const rev = replaced ? row.rev + 1 : row.rev;
  recordDispatchEvent(tx, deps, row, rev, { action: "dispatch.binding_conflict", result: "other_thread_bound", confidence: "observed", threads: [previous, response] });
  if (!replaced) return { outcome: "other_thread_bound", changed: false };
  const updated = { ...row, rev, thread_node_id: response.nodeId, thread_id: response.threadId };
  queueRoleObservation(tx, row.attempt_id, now);
  recordDispatchEvent(tx, deps, updated, rev, { action: "dispatch.bound", result: "ok", confidence: "observed", threads: [response] });
  // D533: ответ собственного spawn авторитетен (ADR-0005 §1 п.6), прежний тред уже прошёл проверку ключей — оба `owned`.
  restoreDuplicateQuestion(tx, deps, updated, [previous, response].map(ref => `${ref.nodeId}:${ref.threadId}`),
    [previous, response].map(ref => ({ node_id: ref.nodeId, thread_id: ref.threadId, verdict: "owned", deleted: false })));
  return { outcome: "bound", changed: true };
}

/**
 * Привязка внутри чужой единицы работы (общая для события, сверки и ответа spawn); без собственной транзакции.
 * Событие и сверка: тред чужой, если любой из семи ключей метаданных или проект не совпал с записью (ADR-0005 §4, метаданные недоверенные).
 * Ответ собственного вызова подтверждает создание треда. При конфликте с событием привязку меняет только ответ на повторный spawn. Идентификатор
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
    if (same) {
      // Повтор после восстановления: привязка уже есть, а намерение или блок могли остаться (обрыв до этой правки) — сходимость идемпотентна.
      settleSpawnIntent(tx, deps, o.dispatchId);
      clearEscalation(tx, deps, cur);
      return { outcome: "already_bound", changed: false };
    }
    if (own) return competingResponse(tx, deps, cur, o);
    const bound = threadRefOf(cur);
    return candidate("other_thread_bound", "dispatch.binding_conflict", bound === null ? [] : [bound]);
  }
  if (!transitionDispatch(cur.state, "bound") || (cur.state !== "spawning" && cur.state !== "unknown")) return candidate("not_bindable", "dispatch.thread_candidate");
  if (deps.refuseBinding?.(tx, cur, o.threadId)) return { outcome: "not_bindable", changed: false };
  const res = tx.run(
    "UPDATE remote_dispatch SET state = 'bound', thread_node_id = ?, thread_id = ?, settled_at = ?, updated_at = ?, rev = rev + 1 WHERE dispatch_id = ? AND state IN ('spawning', 'unknown')",
    [o.threadNodeId, o.threadId, now, now, o.dispatchId],
  );
  if (res.changes !== 1) return candidate("not_bindable", "dispatch.thread_candidate");
  tx.run("UPDATE execution_attempt SET thread_node_id = ?, thread_id = ?, updated_at = ?, rev = rev + 1 WHERE id = ? AND thread_id IS NULL", [o.threadNodeId, o.threadId, now, cur.attempt_id]);
  const bound = { ...cur, rev: cur.rev + 1, thread_id: o.threadId, thread_node_id: o.threadNodeId };
  const historical = deps.onBound?.(tx, bound, thread, now) === true;
  if (!historical) {
    queueRoleObservation(tx, cur.attempt_id, now);
    // P3D-10 (8): исполнитель получил тред — принятое назначение действует. Отозванное и заменённое не переписываются.
    tx.run("UPDATE assignment SET state = 'active', updated_at = ?, rev = rev + 1 WHERE id = ? AND state = 'accepted'", [now, cur.assignment_id]);
  }
  recordDispatchEvent(tx, deps, cur, cur.rev + 1, { action: "dispatch.bound", result: "ok", confidence: o.source === "reconcile" ? "reconciled" : "observed", threads: [thread] });
  settleSpawnIntent(tx, deps, o.dispatchId);
  clearEscalation(tx, deps, bound);
  if (o.rivals !== undefined) noteRivals(tx, deps, bound, thread, o.rivals);
  if (!historical && !foreignModel(tx, o.dispatchId, o.observedModel)) reviveLostSpawn(tx, responseOf(cur), cur, `${o.threadNodeId}:${o.threadId}`, now);
  return { outcome: "bound", changed: true, ...(historical ? { historical: true } : {}) };
}

/**
 * Переход `spawning|unknown → bound` одним условным обновлением с записью события и проверкой, что тред принадлежит `dispatchId`.
 * Повтор, событие после сверки и сверка после события — `changed=false`, второго перехода нет. Заменяет `bindObservedThread` из startup.ts (T237 R-11).
 */
export function bindObservedThread(deps: DispatchDeps, o: Omit<ObservedThread, "source"> & { readonly source: "event" | "reconcile" }, evidence?: ReadModelEvidence): DispatchResult<BindResult> {
  // «Ответ собственного spawn» обходит проверки принадлежности и доступен только обработчику исхода через `bindInTx` (Р2-1).
  if (!["event", "reconcile"].includes(o.source)) return refusal("invalid_request");
  if ([o.threadId, o.threadNodeId].some(blank)) return refusal("invalid_request");
  const res = deps.uow.run((tx) => {
    const bound = bindInTx(tx, deps, o);
    // Проверка ожидаемой модели на путях event и reconcile (ADR-0005 §1 п.5); только если вызывающий прочитал модель хоста.
    if (!("missing" in bound) && !bound.historical && (bound.outcome === "bound" || bound.outcome === "already_bound") && o.observedModel !== undefined) {
      checkObservedModel(tx, deps, o.dispatchId, { nodeId: o.threadNodeId, threadId: o.threadId }, o.observedModel, evidence);
    }
    return bound;
  });
  if (!res.ok) return storageRefusal(res);
  return "missing" in res.value ? refusal("dispatch_not_found") : { ok: true, value: res.value };
}
