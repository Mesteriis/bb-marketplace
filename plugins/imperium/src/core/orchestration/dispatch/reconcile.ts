// Сверка неопределённого исхода запуска треда (P3D-03; ADR-0005 §2, §2а, ADR-0003 §4). Хост только читается; повтор создания —
// намерение outbox (`release` строки `unknown` с результатом `absent_confirmed`), исполняет диспетчер. Главный инвариант: сверка не
// приводит ко второму треду на хосте — повтор только после подтверждённого отсутствия, не пишущему поручению с `retry_on_absence`
// и не более одного раза. Окно `T_settle` отсчитывается по внедрённым часам и переживает перезапуск (отметка в `meta`).
import type { ThreadSnapshot } from "../../ports/index.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { InvalidArgument, type Tx } from "../../storage/unit-of-work.ts";
import { collectCandidates, fenceDuplicate, guardDuplicates, recordThreadEventOnce, type GuardDeps, type ThreadReadPort, type ThreadRef } from "./duplicate-guard.ts";
import {
  bindObservedThread, checkObservedModel, intentOf, moveAttempt, readDispatch, recordDispatchEvent, refusal, storageRefusal, threadRefOf, transitionDispatch,
  type DispatchDeps, type DispatchResult, type DispatchRow,
} from "./registry.ts";
import { recoverSpawningDispatches, type RecoverSpawningValue } from "./spawn-flow.ts";

/** Окно ожидания перед повторным поиском (ADR-0005 §2 п.4). Значение — гипотеза: подтверждается замером на стенде (P3C-07, ADR4:A-2). */
export const T_SETTLE_DEFAULT_MS = 30_000;

export interface ReconcileDeps extends GuardDeps {
  readonly threads: Pick<ThreadReadPort, "listThreads" | "getThread" | "listThreadEvents">;
  /** `T_settle`, мс. */
  readonly settleMs?: number;
}

export type ReconcileResult =
  | { readonly result: "bound"; readonly thread: ThreadRef }
  | { readonly result: "already_bound"; readonly thread: ThreadRef }
  /** Не найден, окно `T_settle` не истекло: повторить вызов не раньше `settleAt` (мс UTC). */
  | { readonly result: "waiting"; readonly settleAt: number }
  /** Подтверждено отсутствие; запись возвращена в `spawning`, намерение освобождено — исполнит диспетчер (один раз). */
  | { readonly result: "retry_scheduled" }
  /** Подтверждено отсутствие, но повтор запрещён (пишущее, нет `retry_on_absence`, повтор уже был): вопрос владельцу, запись `unknown`. */
  | { readonly result: "unknown_attempt_state" }
  | { readonly result: "host_mismatch" }
  | { readonly result: "not_applicable"; readonly state: string };

const settleOf = (deps: ReconcileDeps): number => deps.settleMs ?? T_SETTLE_DEFAULT_MS;

// ── отметки в meta: начало окна и «повтор был» (переживают перезапуск; хост не участвует) ──
export const metaGet = (tx: { get<T>(sql: string, params?: readonly (string | number | null)[]): T | undefined }, key: string): string | undefined =>
  tx.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;
export function metaSet(tx: Tx, key: string, value: string, now: number, by: string): void {
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", [key, value, now, now, by]);
}
export const metaDelete = (tx: Tx, key: string): void => void tx.run("DELETE FROM meta WHERE key = ?", [key]);

/** Вопрос в очередь внимания (таблица `question`, адресат — владелец); один на ключ, повтор сверки не плодит вопросы. */
export function raiseQuestion(tx: Tx, deps: DispatchDeps, o: { readonly key: string; readonly taskId: string; readonly code: string; readonly text: string; readonly detail: unknown }): void {
  const task = tx.get<{ campaign_id: string }>("SELECT campaign_id FROM task WHERE id = ?", [o.taskId]);
  if (task === undefined) return;
  const now = deps.clock.now();
  tx.run(
    "INSERT INTO question (id, campaign_id, addressee, text, options_json, blocks_json, status, created_at, updated_at, created_by) VALUES (?, ?, 'owner', ?, ?, ?, 'open', ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    [`question:${o.key}`, task.campaign_id, o.text, JSON.stringify({ code: o.code, detail: o.detail }), JSON.stringify([o.taskId]), now, now, deps.createdBy],
  );
}

/**
 * Исход попытки неизвестен и повторять запрещено (ADR-0005 §2 п.5, п.7): `execution_state=unknown`, у задачи `availability=unknown` и
 * `block_reason=unknown_attempt_state` (пишущие запуски блокируются), вопрос в очередь внимания. Ресурсы попытки не освобождаются (R26).
 */
export function escalateUnknownAttempt(tx: Tx, deps: DispatchDeps, o: { readonly attemptId: string; readonly dispatch?: DispatchRow; readonly code: string; readonly text: string; readonly detail: unknown }): void {
  const now = deps.clock.now();
  const moved = moveAttempt(tx, o.attemptId, "unknown", now);
  if (moved === undefined) return;
  const t = tx.get<{ availability: string; block_reason: string | null; rev: number }>("SELECT availability, block_reason, rev FROM task WHERE id = ?", [moved.taskId]);
  if (t !== undefined && !(t.availability === "unknown" && t.block_reason === "unknown_attempt_state")) {
    tx.updateByRev({ table: "task", key: { column: "id", value: moved.taskId }, rev: t.rev, set: { availability: "unknown", block_reason: "unknown_attempt_state", updated_at: now } });
  }
  raiseQuestion(tx, deps, { key: `${o.code}:${o.attemptId}`, taskId: moved.taskId, code: o.code, text: o.text, detail: o.detail });
}

interface AttemptFacts {
  readonly attemptId: string;
  readonly hostId: string | null;
  readonly sideEffecting: boolean;
  readonly retryOnAbsence: boolean;
}

/** Факты попытки и поручения; нет данных — пишущее и без повтора (сбой в безопасную сторону). */
export function attemptFacts(tx: { get<T>(sql: string, params?: readonly (string | number | null)[]): T | undefined }, attemptId: string): AttemptFacts {
  const r = tx.get<{ host_id: string | null; side_effecting: number | null; retry_on_absence: number | null }>(
    "SELECT a.host_id AS host_id, s.side_effecting AS side_effecting, s.retry_on_absence AS retry_on_absence FROM execution_attempt a LEFT JOIN assignment s ON s.id = a.assignment_id WHERE a.id = ?",
    [attemptId],
  );
  return { attemptId, hostId: r?.host_id ?? null, sideEffecting: r?.side_effecting !== 0, retryOnAbsence: r?.retry_on_absence === 1 };
}

/** Треды-кандидаты, названные событиями о привязке (`thread_candidate`, `binding_conflict`, `metadata_anomaly`): проверяются по id (Р2-4б). */
function eventCandidateIds(tx: Tx, row: DispatchRow, nodeId: string): string[] {
  const rows = tx.all<{ entity_refs_json: string | null }>(
    "SELECT entity_refs_json FROM event WHERE correlation_id = ? AND action IN ('dispatch.thread_candidate', 'dispatch.binding_conflict', 'dispatch.metadata_anomaly') ORDER BY seq",
    [row.correlation_id],
  );
  const ids = new Set<string>();
  for (const r of rows) {
    for (const ref of JSON.parse(r.entity_refs_json ?? "[]") as { type: string; id: string }[]) {
      if (ref.type === "thread" && ref.id.startsWith(`${nodeId}:`)) ids.add(ref.id.slice(nodeId.length + 1));
    }
  }
  return [...ids];
}

/** Порядок создания: по времени первого события, затем по id (в снимке времени создания нет). Нечем определить — `creation_order_unknown`. */
async function byCreation(deps: ReconcileDeps, snaps: readonly ThreadSnapshot[]): Promise<DispatchResult<ThreadSnapshot[]>> {
  if (snaps.length === 1) return { ok: true, value: [snaps[0] as ThreadSnapshot] };
  const stamped: { s: ThreadSnapshot; at: number }[] = [];
  for (const s of snaps) {
    const page = await deps.threads.listThreadEvents({ threadId: s.id, limit: 1 });
    if (!page.ok) return refusal("host_read_failed", page.error.code);
    const first = page.value.events[0];
    if (first === undefined) return refusal("creation_order_unknown");
    stamped.push({ s, at: first.at });
  }
  stamped.sort((a, b) => a.at - b.at || (a.s.id < b.s.id ? -1 : 1));
  return { ok: true, value: stamped.map((x) => x.s) };
}

/** Вопросы эскалации сверки; закрываются, когда исход стал известен (тред привязан). Вопрос о конфликте привязки остаётся владельцу. */
const ESCALATION_CODES = ["dispatch.unknown_attempt_state", "dispatch.forged_thread_blocks_retry", "attempt.host_mismatch"] as const;

/**
 * S-03 (T388): блок `unknown_attempt_state`, поставленный сверкой, снимается, когда тред найден и привязан сверкой: исход известен. Задача возвращается в
 * `runnable` (прочие блоки ей не ставила сверка), открытые вопросы эскалации получают статус `superseded`; событие пишется один раз.
 */
function clearEscalation(tx: Tx, deps: DispatchDeps, row: DispatchRow): void {
  const task = tx.get<{ id: string; availability: string; block_reason: string | null; rev: number }>(
    "SELECT t.id AS id, t.availability AS availability, t.block_reason AS block_reason, t.rev AS rev FROM task t JOIN execution_attempt a ON a.task_id = t.id WHERE a.id = ?", [row.attempt_id],
  );
  const now = deps.clock.now();
  let cleared = false;
  if (task !== undefined && task.availability === "unknown" && task.block_reason === "unknown_attempt_state") {
    tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { availability: "runnable", block_reason: null, updated_at: now } });
    cleared = true;
  }
  for (const code of ESCALATION_CODES) {
    const closed = tx.run("UPDATE question SET status = 'superseded', updated_at = ?, rev = rev + 1 WHERE id = ? AND status = 'open'", [now, `question:${code}:${row.attempt_id}`]);
    if (closed.changes > 0) cleared = true;
  }
  if (cleared) recordDispatchEvent(tx, deps, row, row.rev, { action: "dispatch.escalation_cleared", result: "bound", confidence: "reconciled" });
}

/**
 * ADR-0003 §2 (R-10): выполненное действие (тред найден) — строке намерения нужен `done`, а не `unknown` (иначе владелец отменит выполненное,
 * health посчитает его незакрытым, каждый старт сверит заново). Идемпотентно: `done`/`cancelled`/иное состояние не трогаются. Заодно сбрасывается окно.
 */
function closeSpawnIntent(deps: ReconcileDeps, dispatchId: string): DispatchResult<true> {
  const intent = deps.uow.read((rd) => rd.get<{ id: string; state: string }>("SELECT id, state FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${dispatchId}`]));
  if (intent?.state === "unknown") {
    const done = createOutboxRepository(deps.uow).markDone(intent.id, { now: deps.clock.now(), reconciliation: "present" });
    if (!done.ok) return storageRefusal(done);
  }
  const cleared = deps.uow.run((tx) => {
    metaDelete(tx, `dispatch_first_miss:${dispatchId}`);
    metaDelete(tx, `dispatch_retried:${dispatchId}`); // §7a: отметка нужна, только пока запись `spawning`; после `bound` не нужна
  });
  return cleared.ok ? { ok: true, value: true } : storageRefusal(cleared);
}

const ok = (value: ReconcileResult): DispatchResult<ReconcileResult> => ({ ok: true, value });

/** `dispatch.model_unverified`: владелец повторной проверки модели — сверка (Р2-4в). У привязанной записи читает `getThread` и применяет проверку. */
async function recheckBoundModel(deps: ReconcileDeps, row: DispatchRow, thread: ThreadRef): Promise<DispatchResult<ReconcileResult>> {
  const pending = deps.uow.read((rd) =>
    rd.get("SELECT 1 AS x FROM event WHERE correlation_id = ? AND action = 'dispatch.model_unverified' LIMIT 1", [row.correlation_id]) !== undefined &&
    rd.get("SELECT 1 AS x FROM event WHERE correlation_id = ? AND action = 'dispatch.model_verified' LIMIT 1", [row.correlation_id]) === undefined &&
    row.state === "bound");
  const closed = closeSpawnIntent(deps, row.dispatch_id);
  if (!closed.ok) return closed;
  if (pending) {
    const got = await deps.threads.getThread({ threadId: thread.threadId });
    if (!got.ok) return refusal("host_read_failed", got.error.code);
    const w = deps.uow.run((tx) => checkObservedModel(tx, deps, row.dispatch_id, thread, got.value.model));
    if (!w.ok) return storageRefusal(w);
  }
  return ok({ result: "already_bound", thread });
}

/**
 * Сверка записи `unknown` (ADR-0005 §2). Порядок: кандидаты событий по id и список наших тредов проекта (все страницы) → привязка найденного
 * (семь ключей, проект, `originPluginId` через фильтр, модель через `getThread`) → иначе окно `T_settle` и второй поиск → `absent_confirmed` →
 * повтор один раз (не пишущее с `retry_on_absence`) либо вопрос владельцу. Сбой чтения хоста — отказ без изменения состояния.
 */
export async function reconcile(deps: ReconcileDeps, dispatchId: string): Promise<DispatchResult<ReconcileResult>> {
  const res = await reconcileOnce(deps, dispatchId);
  if (!res.ok && res.error.code === "host_read_failed") {
    // R-10 (T343): сбой чтения хоста виден в журнале; состояние записи не меняется (остаётся `unknown`), окно `T_settle` не стартует.
    deps.uow.run((tx) => {
      const cur = readDispatch(tx, dispatchId);
      if (cur !== undefined) recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.reconcile_failed", result: "host_read_failed", confidence: "observed", payload: { code: res.error.reason ?? "unknown" } });
    });
  }
  return res;
}

async function reconcileOnce(deps: ReconcileDeps, dispatchId: string): Promise<DispatchResult<ReconcileResult>> {
  const row = deps.uow.read((rd) => readDispatch(rd, dispatchId));
  if (row === undefined) return refusal("dispatch_not_found");
  const bound = threadRefOf(row);
  if (row.state === "bound" && bound !== null) return recheckBoundModel(deps, row, bound);
  if (row.state !== "unknown") return ok({ result: "not_applicable", state: row.state });
  const intent = deps.uow.read((rd) => intentOf(rd, dispatchId));
  if (intent.projectId === undefined) return refusal("intent_not_found");
  const facts = deps.uow.read((rd) => attemptFacts(rd, row.attempt_id));
  const eventIds = deps.uow.read((rd) => eventCandidateIds(rd as Tx, row, deps.nodeId));

  const found = await collectCandidates(deps, row, intent.projectId, eventIds);
  if (!found.ok) return found;
  const noted = deps.uow.run((tx) => {
    for (const s of found.value.forged) {
      recordThreadEventOnce(tx, deps, row, { action: "dispatch.metadata_anomaly", result: "forged_or_invalid", confidence: "observed", payload: { field: "keys_or_project" } }, { nodeId: deps.nodeId, threadId: s.id });
    }
    for (const id of found.value.notOurs) {
      recordThreadEventOnce(tx, deps, row, { action: "dispatch.metadata_anomaly", result: "origin_not_ours", confidence: "observed" }, { nodeId: deps.nodeId, threadId: id });
    }
  });
  if (!noted.ok) return storageRefusal(noted);

  let owned = found.value.owned;
  if (owned.length > 0 && facts.hostId !== null) {
    // ADR-0005 §2 п.7: молчаливого «host = H» нет — тред должен быть виден по фильтру записанного host.
    const atHost = await deps.threads.listThreads({ originPluginId: deps.pluginId, projectId: intent.projectId, hostId: facts.hostId, includeHidden: true });
    if (!atHost.ok) return refusal("host_read_failed", atHost.error.code);
    const ids = new Set(atHost.value.map((s) => s.id));
    owned = owned.filter((s) => ids.has(s.id));
    if (owned.length === 0) return hostMismatch(deps, row, facts, found.value.owned);
  }

  // S-01 (T388): кандидаты пробуются по порядку создания; тот, кого `getThread` не подтвердил, — подделка (блокирует повтор, Q-R04), перебор идёт дальше.
  const failed: ThreadSnapshot[] = [];
  if (owned.length > 0) {
    const ordered = await byCreation(deps, owned);
    if (!ordered.ok) {
      // R-10: порядок создания не определить — запись не висит молча: binding_conflict и вопрос владельцу (как при двух кандидатах), без привязки.
      if (ordered.error.code === "creation_order_unknown") {
        const w = deps.uow.run((tx) => {
          recordDispatchEvent(tx, deps, row, row.rev, { action: "dispatch.binding_conflict", result: "creation_order_unknown", confidence: "reconciled", threads: owned.map((s) => ({ nodeId: deps.nodeId, threadId: s.id })) });
          raiseQuestion(tx, deps, { key: `binding_conflict:${dispatchId}`, taskId: taskOf(tx, row.attempt_id), code: "dispatch.binding_conflict", text: "Найдено несколько тредов одного запуска, порядок создания не определить. Выберите тред вручную.", detail: { dispatchId } });
        });
        if (!w.ok) return storageRefusal(w);
      }
      return ordered;
    }
    for (const candidate of ordered.value) {
      const got = await deps.threads.getThread({ threadId: candidate.id });
      if (!got.ok) return refusal("host_read_failed", got.error.code);
      const bind = bindObservedThread(deps, {
        dispatchId, threadNodeId: deps.nodeId, threadId: got.value.id, source: "reconcile", threadMetadata: got.value.imperium,
        threadProjectId: got.value.projectId, observedModel: got.value.model,
      });
      if (!bind.ok) return bind;
      if (bind.value.outcome === "bound" || bind.value.outcome === "already_bound") {
        const thread = { nodeId: deps.nodeId, threadId: got.value.id };
        const extras = owned.filter((s) => s.id !== got.value.id && !failed.some((f) => f.id === s.id));
        const w = deps.uow.run((tx) => {
          const cur = readDispatch(tx, dispatchId) as DispatchRow;
          if (extras.length > 0) {
            recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.binding_conflict", result: "multiple_candidates", confidence: "reconciled", threads: [thread, ...extras.map((s) => ({ nodeId: deps.nodeId, threadId: s.id }))] });
            for (const s of extras) fenceDuplicate(tx, deps, cur, s);
            raiseQuestion(tx, deps, { key: `binding_conflict:${dispatchId}`, taskId: taskOf(tx, cur.attempt_id), code: "dispatch.binding_conflict", text: "Найдено несколько тредов одного запуска: оставлен ранний, остальные остановлены и архивируются. Проверьте результат.", detail: { dispatchId } });
          }
          clearEscalation(tx, deps, cur);
        });
        if (!w.ok) return storageRefusal(w);
        const closed = closeSpawnIntent(deps, dispatchId);
        if (!closed.ok) return closed;
        const guarded = await guardDuplicates(deps, dispatchId);
        if (!guarded.ok) return guarded;
        return ok({ result: "bound", thread });
      }
      // Метаданные или проект изменились между списком и getThread (их пишет и сам агент треда): наш по `originPluginId` тред не прошёл проверку — подделка.
      failed.push(candidate);
      const w = deps.uow.run((tx) => recordThreadEventOnce(tx, deps, row, { action: "dispatch.metadata_anomaly", result: "forged_or_invalid", confidence: "observed", payload: { field: bind.value.mismatch ?? "unknown" } }, { nodeId: deps.nodeId, threadId: candidate.id }));
      if (!w.ok) return storageRefusal(w);
    }
  }
  return noThread(deps, row, facts, [...found.value.forged, ...failed]);
}

const taskOf = (tx: { get<T>(sql: string, params?: readonly (string | number | null)[]): T | undefined }, attemptId: string): string =>
  tx.get<{ task_id: string }>("SELECT task_id FROM execution_attempt WHERE id = ?", [attemptId])?.task_id ?? "";

function hostMismatch(deps: ReconcileDeps, row: DispatchRow, facts: AttemptFacts, seen: readonly ThreadSnapshot[]): DispatchResult<ReconcileResult> {
  const w = deps.uow.run((tx) => {
    recordDispatchEvent(tx, deps, row, row.rev, {
      action: "attempt.host_mismatch", result: "host_mismatch", confidence: "reconciled",
      payload: { recordedHostId: facts.hostId, threadIds: seen.map((s) => s.id), foundAtRecordedHost: false },
      threads: seen.map((s) => ({ nodeId: deps.nodeId, threadId: s.id })),
    });
    escalateUnknownAttempt(tx, deps, { attemptId: row.attempt_id, dispatch: row, code: "attempt.host_mismatch", text: "Тред запуска найден не на записанном узле: исправьте запись host или остановите тред.", detail: { dispatchId: row.dispatch_id, recordedHostId: facts.hostId } });
  });
  return w.ok ? ok({ result: "host_mismatch" }) : storageRefusal(w);
}

/** Тред не найден: окно `T_settle`, второй поиск, `absent_confirmed`, повтор или вопрос. */
async function noThread(deps: ReconcileDeps, row: DispatchRow, facts: AttemptFacts, forged: readonly ThreadSnapshot[]): Promise<DispatchResult<ReconcileResult>> {
  const now = deps.clock.now();
  const missKey = `dispatch_first_miss:${row.dispatch_id}`;
  const started = deps.uow.read((rd) => metaGet(rd, missKey));
  if (started === undefined) {
    const w = deps.uow.run((tx) => metaSet(tx, missKey, String(now), now, deps.createdBy));
    return w.ok ? ok({ result: "waiting", settleAt: now + settleOf(deps) }) : storageRefusal(w);
  }
  const settleAt = Number(started) + settleOf(deps);
  if (now < settleAt) return ok({ result: "waiting", settleAt });
  // Q-R04 (ADR-0005 §2 п.4, T343): тред с НАШИМ `originPluginId` (его ставит хост — создан нашим плагином) и нашим `dispatchId`, не прошедший проверку ключей,
  // блокирует автоповтор: второй `spawn` мог бы породить второй тред. `absent_confirmed` не пишется, запись остаётся `unknown`, владельцу — вопрос
  // (привязать / считать подделкой / отменить). Треды с чужим `originPluginId` сюда не попадают (список отфильтрован хостом) и повтор не блокируют.
  if (forged.length > 0) {
    const w = deps.uow.run((tx) =>
      escalateUnknownAttempt(tx, deps, {
        attemptId: row.attempt_id, dispatch: row, code: "dispatch.forged_thread_blocks_retry",
        text: "На хосте есть тред, заявляющий этот запуск, но его метаданные не прошли проверку: привязать, считать подделкой или отменить?",
        detail: { dispatchId: row.dispatch_id, threadIds: forged.map((s) => s.id) },
      }));
    return w.ok ? ok({ result: "unknown_attempt_state" }) : storageRefusal(w);
  }
  // Здесь второй поиск уже выполнен (reconcile начинается с него) и тред не найден после окна: отсутствие подтверждено.
  const retriedKey = `dispatch_retried:${row.dispatch_id}`;
  const intent = deps.uow.read((rd) => rd.get<{ id: string; state: string; attempts: number }>("SELECT id, state, attempts FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${row.dispatch_id}`]));
  const retried = deps.uow.read((rd) => metaGet(rd, retriedKey)) !== undefined;
  const mayRetry = !facts.sideEffecting && facts.retryOnAbsence && !retried && intent !== undefined && intent.state === "unknown";
  const denied = (): DispatchResult<ReconcileResult> => {
    const w = deps.uow.run((tx) => {
      recordThreadEventOnceless(tx, deps, row, "dispatch.absent_confirmed", { retryDenied: true });
      escalateUnknownAttempt(tx, deps, { attemptId: row.attempt_id, dispatch: row, code: "dispatch.unknown_attempt_state", text: "Исход запуска неизвестен: тред не найден после окна сверки, повтор запрещён. Определите результат вручную.", detail: { dispatchId: row.dispatch_id, sideEffecting: facts.sideEffecting } });
    });
    return w.ok ? ok({ result: "unknown_attempt_state" }) : storageRefusal(w);
  };
  if (!mayRetry || intent === undefined) return denied();
  const w = deps.uow.run((tx) => {
    const cur = readDispatch(tx, row.dispatch_id) as DispatchRow;
    if (cur.state !== "unknown") throw new InvalidArgument("Запись изменилась во время сверки.", "dispatch_changed");
    // C-DSP-1, data-schema.md §0 переход 2: `unknown → absent_confirmed` (сверка) и только затем `absent_confirmed → spawning` (повтор), оба шага через автомат.
    if (!transitionDispatch("unknown", "absent_confirmed") || !transitionDispatch("absent_confirmed", "spawning")) throw new InvalidArgument("Переход запрещён автоматом.", "illegal_transition");
    tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: cur.dispatch_id }, rev: cur.rev, set: { state: "absent_confirmed", updated_at: now } });
    recordThreadEventOnceless(tx, deps, { ...cur, rev: cur.rev + 1 }, "dispatch.absent_confirmed", { retryDenied: false });
    tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: cur.dispatch_id }, rev: cur.rev + 1, set: { state: "spawning", last_error_code: null, updated_at: now } });
    moveAttempt(tx, cur.attempt_id, "dispatching", now);
    // `attempts` строки на момент освобождения: по нему старт отличает отмену «после повтора, вызовов не было» от отмены после нового вызова (Р3-1, R-02).
    metaSet(tx, retriedKey, String(intent.attempts), now, deps.createdBy);
    metaDelete(tx, missKey);
    recordDispatchEvent(tx, deps, { ...cur, rev: cur.rev + 1 }, cur.rev + 2, { action: "dispatch.spawn_retried", result: "retry_scheduled", confidence: "reconciled" });
  });
  if (!w.ok) return storageRefusal(w);
  // Сначала запись и отметка «повтор был», затем освобождение намерения: обрыв между ними оставляет запись `spawning` при намерении `unknown`,
  // старт вернёт её в `unknown`, а повторного повтора не будет (отметка есть) — второго треда не бывает.
  const released = createOutboxRepository(deps.uow).release(intent.id, { now, nextAt: now, reconciliation: "absent_confirmed" });
  return released.ok ? ok({ result: "retry_scheduled" }) : storageRefusal(released);
}

function recordThreadEventOnceless(tx: Tx, deps: DispatchDeps, row: DispatchRow, action: string, payload: unknown): void {
  const seen = tx.get("SELECT 1 AS x FROM event WHERE correlation_id = ? AND action = ? LIMIT 1", [row.correlation_id, action]);
  if (seen === undefined) recordDispatchEvent(tx, deps, row, row.rev, { action, result: "absent_confirmed", confidence: "reconciled", payload });
}

export interface StartupReconcileValue {
  readonly recovered: RecoverSpawningValue;
  readonly results: readonly { readonly dispatchId: string; readonly result?: ReconcileResult["result"]; readonly error?: string }[];
  readonly guarded: readonly { readonly dispatchId: string; readonly fenced: number }[];
}

/**
 * Шаг сверки старта (ADR-0003 §3 п.4, Р2-4а): СНАЧАЛА `recoverSpawningDispatches` (запись `spawning` при уже решённом намерении — в `unknown`/`rejected`),
 * ЗАТЕМ поиск тредов для каждой `unknown`, затем страж дубликатов для привязанных. Сбой хоста по одной записи не прерывает остальные.
 */
export async function reconcileOnStart(deps: ReconcileDeps): Promise<DispatchResult<StartupReconcileValue>> {
  const recovered = recoverSpawningDispatches(deps);
  if (!recovered.ok) return recovered;
  const unknown = deps.uow.read((rd) => rd.all<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch WHERE state = 'unknown' ORDER BY dispatch_id"));
  const results: StartupReconcileValue["results"][number][] = [];
  for (const u of unknown) {
    const r = await reconcile(deps, u.dispatch_id);
    results.push(r.ok ? { dispatchId: u.dispatch_id, result: r.value.result } : { dispatchId: u.dispatch_id, error: r.error.code });
  }
  const boundRows = deps.uow.read((rd) => rd.all<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch WHERE state = 'bound' ORDER BY dispatch_id"));
  const guarded: { dispatchId: string; fenced: number }[] = [];
  for (const b of boundRows) {
    const g = await guardDuplicates(deps, b.dispatch_id);
    if (g.ok) guarded.push({ dispatchId: b.dispatch_id, fenced: g.value.fenced.length });
  }
  return { ok: true, value: { recovered: recovered.value, results, guarded } };
}

/** Для `StartupDeps.reconcile.attempts`: сбой самого восстановления — исключение (шаг `reconcile` старта упадёт), сбои хоста по записям — в результатах. */
export const createAttemptsReconciler = (deps: ReconcileDeps) => async (): Promise<void> => {
  const r = await reconcileOnStart(deps);
  if (!r.ok) throw new Error(`reconcile_on_start_failed: ${r.error.code}`);
};
