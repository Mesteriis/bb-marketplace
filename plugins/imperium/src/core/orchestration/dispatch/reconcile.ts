import { confirmedCardAbsence, retiredCardSince } from "../../storage/uncertain-card-launch.ts";
// Сверка неопределённого исхода запуска треда (P3D-03; ADR-0005 §2, §2а, ADR-0003 §4). Хост только читается; повтор создания —
// намерение outbox (`release` строки `unknown` с результатом `absent_confirmed`), исполняет диспетчер. Главный инвариант: сверка не
// приводит ко второму треду на хосте — повтор только после подтверждённого отсутствия, не пишущему поручению с `retry_on_absence`
// и не более одного раза. Окно `T_settle` отсчитывается по внедрённым часам и переживает перезапуск (отметка в `meta`).
import { escalationPlan, reconcileStartAction } from "./reconcile-policy.ts";
import { authorizeCurrentWork, changeCurrentWork, finishRetiredAttempt, readCurrentWorkFacts } from "./current-work.ts";
import type { ThreadSnapshot } from "../../ports/index.ts";
import { cancelInTx, createOutboxRepository, holdInTx } from "../../storage/outbox.ts";
import { metaDelete, metaGet, metaSet } from "./meta-marks.ts";
import { countReadFailure, noteReadSuccess, watchReads, type ReadFailure } from "./read-failures.ts";
import { checkThreadPresence } from "./thread-presence.ts";
import { InvalidArgument, type Tx } from "../../storage/unit-of-work.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { ThreadReadPort } from "../../ports/threads.ts";
import { eventCandidateIds, fenceDuplicate, guardDuplicates, journaledOwned, recordThreadEventOnce, rivalRefs, roundCandidates, searchCandidates, type Candidates, type GuardDeps, type ThreadRef } from "./duplicate-guard.ts";
import {
  askBindingConflict, MANY_THREADS, bindObservedThread, hasIssuedRetry, metadataMismatch, modelEvent, checkObservedModel, intentOf, raiseQuestion, rememberBlock, responseOf, recordLateResponse, readDispatch, recordDispatchEvent, refusal, storageRefusal, threadRefOf, transitionDispatch,
  openReconcileRound, responseLost, restoreDuplicateQuestion, type DispatchDeps, type DispatchResult, type DispatchRow, type ModelEvidence, type RoundCandidate,
} from "./registry.ts";
import { recoverSpawningDispatches, settleWithoutThread, type RecoverSpawningValue } from "./spawn-flow.ts";
import { CARD_DECISION_LIMIT_MS, CARD_SEEK_FAST_MS, CARD_SEEK_FOR_MS, cardBindingEffects, forgetCardAbsence, recordCardAbsence, stopLateCardThread } from "./card-launch.ts";

/** Окно ожидания перед повторным поиском (ADR-0005 §2 п.4). Значение — гипотеза: подтверждается замером на стенде (P3C-07, ADR4:A-2). */
export const T_SETTLE_DEFAULT_MS = 30_000;

export interface ReconcileDeps extends GuardDeps {
  readonly threads: Pick<ThreadReadPort, "listThreads" | "getThread" | "listThreadEvents">;
  /** `T_settle`, мс. */
  readonly settleMs?: number;
  /** Для карточки конвейер повторяет работу отдельной попыткой. */
  readonly requiresNewAttempt?: (reader: SqlReader, attemptId: string) => boolean;
  readonly eventReadFailed?: () => void;
  readonly projectAbsence?: () => Promise<DispatchResult<{ fingerprint?: string; canRetry: boolean }>>;
  /** Строка диагностики в журнал хоста (D803); проводка — P3D-01e. */
  readonly diagnose?: (line: string) => void;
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
  /** Тред привязанной попытки пропал либо остановлен вне Империума: вопрос владельцу. */
  | { readonly result: "thread_gone"; readonly thread: ThreadRef }
  | { readonly result: "not_applicable"; readonly state: string };

const settleOf = (deps: ReconcileDeps): number => deps.settleMs ?? T_SETTLE_DEFAULT_MS;

export { metaDelete, metaGet, metaSet };

export { raiseQuestion } from "./registry.ts";

function escalationRow(tx: Tx, o: { dispatch?: DispatchRow; attemptId: string }) {
  const id = o.dispatch?.dispatch_id ?? tx.get<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch WHERE attempt_id=? AND state='bound' AND side='executor'", [o.attemptId])?.dispatch_id;
  return id === undefined ? undefined : readDispatch(tx, id);
}

function planForSource(tx: Tx, o: { outboxId?: string; attemptId: string; code: string }, row: DispatchRow, task: {availability:string;block_reason:string|null}) {
  const source = o.outboxId === undefined ? row : tx.get<{ state: string }>("SELECT state FROM outbox WHERE id = ?", [o.outboxId]);
  if (!source) return;
  return escalationPlan({ ...o, task, sourceKind: o.outboxId === undefined ? "spawn" : "send", dispatch: source });
}

interface Escalation {
  readonly attemptId: string;
  readonly dispatch?: DispatchRow;
  readonly outboxId?: string;
  readonly code: string;
  readonly text: string;
  readonly detail: unknown;
  /** Что сверка увидела на хосте: набор раунда. */
  readonly candidates?: readonly RoundCandidate[];
}

/**
 * Исход попытки неизвестен и повторять запрещено (ADR-0005 §2 п.5, п.7): `execution_state=unknown`, у задачи `availability=unknown` и
 * `block_reason=unknown_attempt_state` (пишущие запуски блокируются), вопрос в очередь внимания. Ресурсы попытки не освобождаются (R26).
 */
export function escalateUnknownAttempt(tx: Tx, deps: DispatchDeps, o: Escalation): void {
  const now = deps.clock.now();
  const row = escalationRow(tx, o);
  if (!row) return;
  const response = responseOf(row);
  const task = readCurrentWorkFacts(tx, response).task;
  if (!task) return;
  const plan = planForSource(tx, o, row, task);
  if (!plan?.escalate) return;
  const block = { availability: "unknown", reason: "unknown_attempt_state" } as const;
  const changed = changeCurrentWork(tx, response, { attemptTo: plan.attempt }, now);
  if (!changed.allow) {
    recordLateResponse(tx, deps, row, row.rev, changed.reason, "escalation");
    return;
  }

  if (plan.task === "set_unknown" || o.outboxId !== undefined) {
    rememberBlock(tx, deps, row, o.outboxId === undefined ? `dispatch_block:${o.attemptId}` : `send_block:${o.outboxId}`, task);
  }
  if (plan.task === "set_unknown") changeCurrentWork(tx, response, { block }, now);
  raiseQuestion(tx, deps, { key: plan.question.key, taskId: task.id, code: o.code, text: o.text, detail: o.detail });
  openAttemptRound(tx, deps, row, o, `question:${plan.question.key}`);
}

/** Раунд вопроса о неизвестной попытке: намерение запуска либо отправки. */
function openAttemptRound(tx: Tx, deps: DispatchDeps, row: DispatchRow, o: Escalation, questionId: string): void {
  openReconcileRound(tx, deps, {
    intent: o.outboxId === undefined ? { kind: "spawn", dispatchId: row.dispatch_id } : { kind: "send", outboxId: o.outboxId },
    row, attemptId: o.attemptId, questionId, candidates: o.candidates ?? [],
  });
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

/**
 * ADR-0003 §2 (R-10): выполненное действие (тред найден) — строке намерения нужен `done`, а не `unknown` (иначе владелец отменит выполненное,
 * health посчитает его незакрытым, каждый старт сверит заново). Идемпотентно: `done`/`cancelled`/иное состояние не трогаются. Заодно сбрасывается окно.
 */
function closeSpawnIntent(deps: ReconcileDeps, dispatchId: string): DispatchResult<true> {
  const intent = deps.uow.read((rd) => rd.get<{ id: string; state: string }>("SELECT id, state FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${dispatchId}`]));
  if (intent && reconcileStartAction({ dispatch: { state: "bound" }, intent: { kind: "spawn", state: intent.state } }) === "close_intent_done") {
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
  const pending = deps.uow.read(rd =>
    modelEvent(rd, row, "dispatch.model_unverified") && !modelEvent(rd, row, "dispatch.model_verified"));
  const closed = closeSpawnIntent(deps, row.dispatch_id);
  if (!closed.ok) return closed;
  if (pending) {
    const checked = await recheckPendingModel(deps, row, thread);
    if (!checked.ok) return checked;
  }
  return ok({ result: "already_bound", thread });
}

/** Конкуренты привязанного треда — только когда ответ повтора потерян; хост читается до транзакции. */
async function competition(deps: ReconcileDeps, row: DispatchRow): Promise<DispatchResult<{ readonly evidence: ModelEvidence; readonly seen: Candidates } | undefined>> {
  if (!deps.uow.read(rd => responseLost(rd, row))) return { ok: true, value: undefined };
  const projectId = deps.uow.read(rd => intentOf(rd, row.dispatch_id)).projectId;
  if (projectId === undefined) return refusal("intent_not_found");
  const found = await searchCandidates(deps, row, projectId);
  if (!found.ok) return found;
  const rivals = deps.uow.read(rd => rivalRefs(rd, deps.nodeId, row, found.value.owned));
  return { ok: true, value: { evidence: { rivals }, seen: found.value } };
}

async function recheckPendingModel(deps: ReconcileDeps, row: DispatchRow, thread: ThreadRef): Promise<DispatchResult<true>> {
  const rivalry = await competition(deps, row);
  if (!rivalry.ok) return rivalry;
  const got = await deps.threads.getThread({ threadId: thread.threadId });
  if (!got.ok) return refusal("host_read_failed", got.error.code);
  const w = deps.uow.run((tx) => {
    checkObservedModel(tx, deps, row.dispatch_id, thread, got.value.model, rivalry.value?.evidence);
    const rivals = rivalry.value?.evidence.rivals ?? [];
    // Неразрешимая конкуренция: выбирает владелец, бесконечного ожидания ответа повтора нет.
    if (rivals.length > 0) restoreDuplicateQuestion(tx, deps, readDispatch(tx, row.dispatch_id)!, [`${thread.nodeId}:${thread.threadId}`, ...rivals], roundCandidates(deps.nodeId, rivalry.value!.seen));
  });
  return w.ok ? { ok: true, value: true } : storageRefusal(w);
}

/**
 * Сверка записи `unknown` (ADR-0005 §2). Порядок: кандидаты событий по id и список наших тредов проекта (все страницы) → привязка найденного
 * (семь ключей, проект, `originPluginId` через фильтр, модель через `getThread`) → иначе окно `T_settle` и второй поиск → `absent_confirmed` →
 * повтор один раз (не пишущее с `retry_on_absence`) либо вопрос владельцу. Сбой чтения хоста — отказ без изменения состояния.
 */
export async function reconcile(deps: ReconcileDeps, dispatchId: string): Promise<DispatchResult<ReconcileResult>> {
  const reads = watchReads(deps.threads);
  const res = await reconcileOnce({ ...deps, threads: reads.port,
    ...(deps.requiresNewAttempt === undefined ? {} : cardBindingEffects(deps)) }, dispatchId);
  if (!res.ok && res.error.code === "host_read_failed") {
    const noted = noteReadFailure(deps, dispatchId, res.error.reason, reads.failure());
    return noted.ok ? res : noted;
  }
  if (!reads.succeeded()) return res;
  const cleared = noteReadSuccess(deps, dispatchId);
  return cleared.ok ? res : cleared;
}

/** R-10 (T343): сбой чтения виден в журнале, состояние записи не меняется, окно `T_settle` не стартует; отказы подряд считаются. */
function noteReadFailure(deps: ReconcileDeps, dispatchId: string, code: string | undefined, failure: ReadFailure | undefined): DispatchResult<true> {
  const noted = deps.uow.run((tx) => {
    const cur = readDispatch(tx, dispatchId);
    if (cur !== undefined) recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.reconcile_failed", result: "host_read_failed", confidence: "observed", payload: { code: code ?? "unknown" } });
  });
  if (!noted.ok) return storageRefusal(noted);
  return countReadFailure(deps, dispatchId, failure ?? { code: code ?? "unknown" });
}

async function reconcileOnce(deps: ReconcileDeps, dispatchId: string): Promise<DispatchResult<ReconcileResult>> {
  const row = deps.uow.read((rd) => readDispatch(rd, dispatchId));
  if (row === undefined) return refusal("dispatch_not_found");
  const bound = threadRefOf(row);
  if (row.state === "bound" && bound !== null) {
    const presence = await checkThreadPresence(deps, row);
    if (!presence.ok) return presence;
    return presence.value === "gone" ? ok({ result: "thread_gone", thread: bound }) : recheckBoundModel(deps, row, bound);
  }
  if (reconcileStartAction({ dispatch: row, intent: null }) !== "reconcile") return ok({ result: "not_applicable", state: row.state });
  const intent = deps.uow.read((rd) => intentOf(rd, dispatchId));
  if (intent.projectId === undefined) return refusal("intent_not_found");
  const facts = deps.uow.read((rd) => attemptFacts(rd, row.attempt_id));

  const found = await searchCandidates(deps, row, intent.projectId);
  if (!found.ok) return found;
  return reconcileCandidates(deps, row, facts, intent.projectId, found.value.owned, found.value.forged, roundCandidates(deps.nodeId, found.value));
}

/** Ускорение по событию BB. При пропуске события тред всё равно найдёт плановая сверка. */
export async function reconcileCreatedThread(deps: ReconcileDeps, threadId: string): Promise<boolean> {
  if (!deps.uow.read(rd => rd.get("SELECT 1 FROM remote_dispatch WHERE state = 'unknown' OR last_error_code = 'late_thread_not_seen'"))) return false;
  const found = await deps.threads.listThreads({ originPluginId: deps.pluginId, threadIds: [threadId], includeHidden: true });
  if (!found.ok) {
    deps.eventReadFailed?.();
    return false;
  }
  const candidate = found.value.find(thread => thread.id === threadId);
  if (candidate?.imperium.state !== "dispatch") return false;
  const id = candidate.imperium.value.dispatchId;
  const row = deps.uow.read(rd => readDispatch(rd, id));
  if (row === undefined || !deps.uow.read(rd => deps.requiresNewAttempt?.(rd, row.attempt_id))) return false;
  const project = deps.uow.read(rd => intentOf(rd, id)).projectId;
  if (project === undefined || project !== candidate.projectId) return false;
  if (row.state === "unknown" && metadataMismatch(candidate.imperium, row) === null) {
    const noted = deps.uow.run(tx => recordThreadEventOnce(tx, deps, row, {
      action: "dispatch.thread_candidate", result: "observed", confidence: "observed",
    }, { nodeId: deps.nodeId, threadId }));
    if (!noted.ok) return false;
  }
  const facts = deps.uow.read(rd => attemptFacts(rd, row.attempt_id));
  if (facts.hostId !== null) {
    const local = await deps.threads.listThreads({ originPluginId: deps.pluginId, projectId: project, hostId: facts.hostId, threadIds: [threadId], includeHidden: true });
    if (!local.ok || !local.value.some(thread => thread.id === threadId)) {
      if (!local.ok) {
        deps.eventReadFailed?.();
        noteReadFailure(deps, id, local.error.code, { code: local.error.reason ?? local.error.code, threadId });
      }
      return false;
    }
  }
  if (row.state === "terminal") {
    const ended = deps.uow.run(tx => {
      if (tx.get("SELECT 1 FROM remote_dispatch WHERE dispatch_id = ? AND last_error_code = 'late_thread_not_seen'", [id]) === undefined
        || metadataMismatch(candidate.imperium, row) !== null) return false;
      stopLateCardThread(tx, row, { nodeId: deps.nodeId, threadId }, deps.clock.now());
      return true;
    });
    return ended.ok && ended.value;
  }
  if (row.state !== "unknown") return false;
  const historical = deps.uow.read(rd => retiredCardSince(rd, row.attempt_id)) !== undefined;
  const got = historical ? { ok: true as const, value: candidate } : await deps.threads.getThread({ threadId });
  if (!got.ok) {
    deps.eventReadFailed?.();
    noteReadFailure(deps, id, got.error.code, { code: got.error.reason ?? got.error.code, threadId });
    return false;
  }
  const bound = bindObservedThread({ ...deps, ...cardBindingEffects(deps) }, {
    dispatchId: id, threadId, threadNodeId: deps.nodeId, source: "event", threadMetadata: got.value.imperium,
    threadProjectId: got.value.projectId, ...(historical ? {} : { observedModel: got.value.model }),
  });
  return bound.ok && bound.value.changed;
}
async function reconcileCandidates(deps: ReconcileDeps, row: DispatchRow, facts: AttemptFacts, projectId: string, original: readonly ThreadSnapshot[], forged: readonly ThreadSnapshot[], seen: readonly RoundCandidate[]): Promise<DispatchResult<ReconcileResult>> {
  if ((original.length > 0 || forged.length > 0) && deps.projectAbsence !== undefined) {
    const cleared = deps.uow.run(tx => forgetCardAbsence(tx, row.dispatch_id));
    if (!cleared.ok) return storageRefusal(cleared);
  }
  let owned = original;
  if (owned.length > 0 && facts.hostId !== null) {
    // ADR-0005 §2 п.7: молчаливого «host = H» нет — тред должен быть виден по фильтру записанного host.
    const atHost = await deps.threads.listThreads({ originPluginId: deps.pluginId, projectId: projectId, hostId: facts.hostId, includeHidden: true,
      ...(deps.projectAbsence === undefined ? {} : { threadIds: owned.map(thread => thread.id) }) });
    if (!atHost.ok) return refusal("host_read_failed", atHost.error.code);
    const ids = new Set(atHost.value.map((s) => s.id));
    owned = owned.filter((s) => ids.has(s.id));
    if (owned.length === 0) return hostMismatch(deps, row, facts, original, seen);
  }

  // S-01 (T388): кандидаты пробуются по порядку создания; тот, кого `getThread` не подтвердил, — подделка (блокирует повтор, Q-R04), перебор идёт дальше.
  return tryOwned(deps, row, facts, owned, forged, seen);
}

async function tryOwned(deps: ReconcileDeps, row: DispatchRow, facts: AttemptFacts, owned: readonly ThreadSnapshot[], forged: readonly ThreadSnapshot[], seen: readonly RoundCandidate[]): Promise<DispatchResult<ReconcileResult>> {
  const dispatchId = row.dispatch_id;
  const failed: ThreadSnapshot[] = [];
  if (owned.length > 0) {
    const ordered = await byCreation(deps, owned);
    if (!ordered.ok) {
      // R-10: порядок создания не определить — запись не висит молча: binding_conflict и вопрос владельцу (как при двух кандидатах), без привязки.
      if (ordered.error.code === "creation_order_unknown") {
        const w = deps.uow.run((tx) => {
          recordDispatchEvent(tx, deps, row, row.rev, { action: "dispatch.binding_conflict", result: "creation_order_unknown", confidence: "reconciled", threads: owned.map((s) => ({ nodeId: deps.nodeId, threadId: s.id })) });
          askBindingConflict(tx, deps, row, "Найдено несколько тредов одного запуска, порядок создания не определить. Выберите тред вручную.", seen);
        });
        if (!w.ok) return storageRefusal(w);
      }
      return ordered;
    }
    return inspectCandidates(deps, row, facts, owned, forged, ordered.value, seen);
  }
  return noThread(deps, row, facts, [...forged, ...failed], seen);
}

async function inspectCandidates(deps: ReconcileDeps, row: DispatchRow, facts: AttemptFacts, owned: readonly ThreadSnapshot[], forged: readonly ThreadSnapshot[], ordered: readonly ThreadSnapshot[], seen: readonly RoundCandidate[]): Promise<DispatchResult<ReconcileResult>> {
  const dispatchId = row.dispatch_id;
  const historical = owned.length === 1 && deps.requiresNewAttempt !== undefined
    && deps.uow.read(rd => retiredCardSince(rd, row.attempt_id)) !== undefined;
  const failed: ThreadSnapshot[] = [];
  for (const candidate of ordered) {
    const got = historical ? { ok: true as const, value: candidate } : await deps.threads.getThread({ threadId: candidate.id });
    if (!got.ok) return refusal("host_read_failed", got.error.code);
    const bind = bindObservedThread(deps, {
      dispatchId, threadNodeId: deps.nodeId, threadId: got.value.id, source: "reconcile", threadMetadata: got.value.imperium,
      threadProjectId: got.value.projectId, ...(historical ? {} : { observedModel: got.value.model }),
      ...rivalsOf(owned, seen, rejected(deps.nodeId, failed)),
    }, (tx, current) => ({ rivals: rivalRefs(tx, deps.nodeId, current, owned) }));
    if (!bind.ok) return bind;
    if (bind.value.outcome === "bound" || bind.value.outcome === "already_bound") {
      if (historical || (bind.value.historical && owned.length === 1)) return ok({ result: "bound", thread: { nodeId: deps.nodeId, threadId: got.value.id } });
      return finishCandidate(deps, dispatchId, got.value.id, owned, failed, [...seen, ...rejected(deps.nodeId, failed)]);
    }
    if (bind.value.outcome === "other_thread_bound" || bind.value.outcome === "not_bindable") {
      return currentBinding(deps, dispatchId);
    }
    // Метаданные или проект изменились между списком и getThread (их пишет и сам агент треда): наш по `originPluginId` тред не прошёл проверку — подделка.
    // В набор раунда идёт то, что увидел `getThread`, а не строка списка.
    failed.push(got.value);
    const w = deps.uow.run((tx) => recordThreadEventOnce(tx, deps, row, { action: "dispatch.metadata_anomaly", result: "forged_or_invalid", confidence: "observed", payload: { field: bind.value.mismatch ?? "unknown" } }, { nodeId: deps.nodeId, threadId: candidate.id }));
    if (!w.ok) return storageRefusal(w);
  }
  return noThread(deps, row, facts, [...forged, ...failed], seen);
}

/** Несколько тредов одного запуска: привязка получает набор раунда и ставит вопрос той же транзакцией (D992). */
const rivalsOf = (owned: readonly ThreadSnapshot[], seen: readonly RoundCandidate[], failed: readonly RoundCandidate[]) =>
  owned.length > 1 ? { rivals: [...seen, ...failed] } : {};

/** Тред из списка, не прошедший повторную проверку `getThread`, в наборе раунда — `forged`. */
const rejected = (nodeId: string, threads: readonly ThreadSnapshot[]): RoundCandidate[] => roundCandidates(nodeId, { owned: [], forged: threads, notOurs: [] });

function currentBinding(deps: ReconcileDeps, dispatchId: string) {
  const cur = deps.uow.read(rd => readDispatch(rd, dispatchId));
  const ref = cur && threadRefOf(cur);
  return ref ? ok({ result: "already_bound", thread: ref }) : ok({ result: "not_applicable", state: cur?.state ?? "missing" });
}

async function finishCandidate(deps: ReconcileDeps, dispatchId: string, threadId: string, owned: readonly ThreadSnapshot[], failed: readonly ThreadSnapshot[], seen: readonly RoundCandidate[]): Promise<DispatchResult<ReconcileResult>> {
  const thread = { nodeId: deps.nodeId, threadId: threadId };
  const extras = owned.filter((s) => s.id !== threadId && !failed.some((f) => f.id === s.id));
  const w = deps.uow.run((tx) => {
    const cur = readDispatch(tx, dispatchId) as DispatchRow;
    if (extras.length > 0 && !hasIssuedRetry(tx, cur)) {
      recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.binding_conflict", result: "multiple_candidates", confidence: "reconciled", threads: [thread, ...extras.map((s) => ({ nodeId: deps.nodeId, threadId: s.id }))] });
      for (const s of extras) fenceDuplicate(tx, deps, cur, s);
      askBindingConflict(tx, deps, cur, MANY_THREADS, seen);
    }
  });
  if (!w.ok) return storageRefusal(w);
  const closed = closeSpawnIntent(deps, dispatchId);
  if (!closed.ok) return closed;
  const guarded = await guardDuplicates(deps, dispatchId);
  if (!guarded.ok) return guarded;
  return ok({ result: "bound", thread });
}

function whileUnknown(deps: ReconcileDeps, row: DispatchRow, result: ReconcileResult, apply: (tx: Tx) => void): DispatchResult<ReconcileResult> {
  const write = deps.uow.run((tx): ReconcileResult => {
    const current = readDispatch(tx, row.dispatch_id);
    if (current?.state !== "unknown") {
      const thread = current && threadRefOf(current);
      return thread ? { result: "already_bound", thread } : { result: "not_applicable", state: current?.state ?? "missing" };
    }
    apply(tx);
    return result;
  });
  return write.ok ? ok(write.value) : storageRefusal(write);
}

function hostMismatch(deps: ReconcileDeps, row: DispatchRow, facts: AttemptFacts, elsewhere: readonly ThreadSnapshot[], seen: readonly RoundCandidate[]): DispatchResult<ReconcileResult> {
  // Отложенный повтор (запись ещё `spawning`): вопрос ставит снятие повтора.
  if (row.state === "spawning") return ok({ result: "host_mismatch" });
  return whileUnknown(deps, row, { result: "host_mismatch" }, tx => askHostMismatch(tx, deps, row, facts, elsewhere, seen));
}

function askHostMismatch(tx: Tx, deps: DispatchDeps, row: DispatchRow, facts: AttemptFacts, elsewhere: readonly ThreadSnapshot[], seen: readonly RoundCandidate[]): void {
  recordDispatchEvent(tx, deps, row, row.rev, {
    action: "attempt.host_mismatch", result: "host_mismatch", confidence: "reconciled",
    payload: { recordedHostId: facts.hostId, threadIds: elsewhere.map((s) => s.id), foundAtRecordedHost: false },
    threads: elsewhere.map((s) => ({ nodeId: deps.nodeId, threadId: s.id })),
  });
  escalateUnknownAttempt(tx, deps, { attemptId: row.attempt_id, dispatch: row, code: "attempt.host_mismatch", text: "Тред запуска найден не на записанном узле: исправьте запись host или остановите тред.", detail: { dispatchId: row.dispatch_id, recordedHostId: facts.hostId }, candidates: seen });
}

/** Тред не найден: окно `T_settle`, второй поиск, `absent_confirmed`, повтор или вопрос. */
async function noThread(deps: ReconcileDeps, row: DispatchRow, facts: AttemptFacts, forged: readonly ThreadSnapshot[], seen: readonly RoundCandidate[]): Promise<DispatchResult<ReconcileResult>> {
  const proof = await deps.projectAbsence?.();
  if (proof?.ok === false) return proof;
  // Список снова читается. Прежний вопрос о недоступности больше не должен блокировать решение по найденным фактам.
  const { requiresNewAttempt } = deps;
  if (requiresNewAttempt && deps.uow.read(rd => requiresNewAttempt(rd, row.attempt_id))) {
    const cleared = noteReadSuccess(deps, row.dispatch_id);
    if (!cleared.ok) return cleared;
  }
  const candidates = [...seen, ...rejected(deps.nodeId, forged)];
  const now = deps.clock.now();
  if (requiresNewAttempt && deps.uow.read(rd => requiresNewAttempt(rd, row.attempt_id))) {
    const aged = deps.uow.run(tx => {
      const cur = readDispatch(tx, row.dispatch_id);
      if (cur?.state !== "unknown" || cur.rev !== row.rev || candidates.some(item => item.verdict === "owned" || item.verdict === "forged")) return false;
      const checked = new Set(candidates.map(item => item.thread_id));
      if (eventCandidateIds(tx, cur, deps.nodeId).some(id => !checked.has(id))) return false;
      const since = retiredCardSince(tx, cur.attempt_id);
      return since !== undefined && now >= since + CARD_SEEK_FOR_MS && closeLateWatch(tx, deps, cur, now);
    });
    if (!aged.ok) return storageRefusal(aged);
    if (aged.value) return ok({ result: "not_applicable", state: "terminal" });
  }
  const missKey = `dispatch_first_miss:${row.dispatch_id}`;
  const listKey = `dispatch_card_list:${row.dispatch_id}`;
  const started = deps.uow.read((rd) => metaGet(rd, missKey));
  const fingerprint = proof?.value.fingerprint;
  const updated = fingerprint === undefined ? undefined
    : deps.uow.read(rd => rd.get<{ updated_at: number }>("SELECT updated_at FROM remote_dispatch WHERE dispatch_id = ?", [row.dispatch_id]))?.updated_at;
  const deadline = updated === undefined ? Infinity : updated + CARD_DECISION_LIMIT_MS;
  if (fingerprint !== undefined && deps.uow.read(rd => metaGet(rd, listKey)) !== fingerprint) {
    if (now >= deadline) {
      return whileUnknown(deps, row, { result: "unknown_attempt_state" },
        tx => askUnknownOutcome(tx, deps, row, facts.sideEffecting, lostThreads(candidates), candidates, false));
    }
    return whileUnknown(deps, row, { result: "waiting", settleAt: Math.min(now + settleOf(deps), deadline) }, tx => {
      metaSet(tx, listKey, fingerprint, now, deps.createdBy);
      metaSet(tx, missKey, String(now), now, deps.createdBy);
    });
  }
  if (started === undefined) {
    return whileUnknown(deps, row, { result: "waiting", settleAt: now + settleOf(deps) }, tx => metaSet(tx, missKey, String(now), now, deps.createdBy));
  }
  const settleAt = Number(started) + settleOf(deps);
  if (now < settleAt) {
    if (now >= deadline) {
      return whileUnknown(deps, row, { result: "unknown_attempt_state" },
        tx => askUnknownOutcome(tx, deps, row, facts.sideEffecting, lostThreads(candidates), candidates, false));
    }
    return ok({ result: "waiting", settleAt: Math.min(settleAt, deadline) });
  }
  // Q-R04 (ADR-0005 §2 п.4, T343): тред с НАШИМ `originPluginId` (его ставит хост — создан нашим плагином) и нашим `dispatchId`, не прошедший проверку ключей,
  // блокирует автоповтор: второй `spawn` мог бы породить второй тред. `absent_confirmed` не пишется, запись остаётся `unknown`, владельцу — вопрос
  // (привязать / считать подделкой / отменить). Треды с чужим `originPluginId` сюда не попадают (список отфильтрован хостом) и повтор не блокируют.
  const suspects = deps.uow.read(rd => {
    const question = rd.get<{ status: string }>("SELECT status FROM question WHERE id=?", [`question:dispatch.forged_thread_blocks_retry:${row.attempt_id}`]);
    if (question && question.status !== "open") return forged.map(s => s.id);
    const recorded = rd.all<{ id: string }>(`SELECT DISTINCT json_extract(ref.value,'$.id') AS id
      FROM event e JOIN json_each(e.entity_refs_json) ref
      WHERE e.correlation_id=? AND e.action='dispatch.metadata_anomaly' AND e.result='forged_or_invalid'
      AND json_extract(ref.value,'$.type')='thread' AND EXISTS (SELECT 1 FROM json_each(e.entity_refs_json) r
        WHERE json_extract(r.value,'$.type')='remote_dispatch' AND json_extract(r.value,'$.id')=?)`, [row.correlation_id, row.dispatch_id]);
    return [...new Set([...forged.map(s => s.id), ...recorded.map(r => r.id.slice(deps.nodeId.length + 1))])];
  });
  if (suspects.length > 0) {
    return whileUnknown(deps, row, { result: "unknown_attempt_state" }, tx => askForged(tx, deps, row, suspects, candidates));
  }
  // Здесь второй поиск уже выполнен (reconcile начинается с него) и тред не найден после окна: отсутствие подтверждено.
  return retryAbsent(deps, row, facts, now, missKey, candidates, proof?.value.canRetry);
}

function askForged(tx: Tx, deps: DispatchDeps, row: DispatchRow, suspects: readonly string[], candidates: readonly RoundCandidate[]): void {
  const named = namedSuspects(suspects, candidates);
  escalateUnknownAttempt(tx, deps, {
    attemptId: row.attempt_id, dispatch: row, code: "dispatch.forged_thread_blocks_retry",
    text: `На хосте обнаружен тред, заявляющий этот запуск, но его метаданные не прошли проверку: привязать, считать подделкой или отменить?${named.notice}`,
    detail: { dispatchId: row.dispatch_id, threadIds: named.threadIds }, candidates,
  });
}

/** Вопрос называет те же треды, что раунд: тред из журнала, по свежему чтению не заявляющий запуск, в набор не входит — названо число. */
function namedSuspects(suspects: readonly string[], candidates: readonly RoundCandidate[]): { readonly threadIds: readonly string[]; readonly notice: string } {
  const inRound = new Set(candidates.map((c) => c.thread_id));
  const threadIds = suspects.filter((id) => inRound.has(id));
  return { threadIds, notice: threadIds.length < suspects.length ? ` Показаны не все треды: ${threadIds.length} из ${suspects.length}.` : "" };
}

/** Журнал перечитывается в транзакции решения: другой проход мог увидеть тред, пока этот читал хост. */
function withJournaled(tx: Tx, deps: DispatchDeps, row: DispatchRow, candidates: readonly RoundCandidate[]): readonly RoundCandidate[] {
  const named = new Set(candidates.map((c) => c.thread_id));
  const prefix = `${deps.nodeId}:`;
  const late = journaledOwned(tx, row).filter((ref) => ref.startsWith(prefix)).map((ref) => ref.slice(prefix.length)).filter((id) => !named.has(id));
  return [...candidates, ...[...new Set(late)].map((id): RoundCandidate => ({ node_id: deps.nodeId, thread_id: id, verdict: "recorded", deleted: false }))];
}

const lostThreads = (candidates: readonly RoundCandidate[]): string[] => candidates.filter((c) => c.verdict === "recorded").map((c) => c.thread_id);

/** Повтор запрещён: вопрос об исходе; увиденный и пропавший тред назван в нём. */
function askUnknownOutcome(tx: Tx, deps: DispatchDeps, row: DispatchRow, sideEffecting: boolean, lost: readonly string[], candidates: readonly RoundCandidate[], newAttempt?: boolean): void {
  const detail = { dispatchId: row.dispatch_id, sideEffecting, ...(newAttempt ? { newAttempt } : {}) };
  escalateUnknownAttempt(tx, deps, {
    attemptId: row.attempt_id, dispatch: row, code: "dispatch.unknown_attempt_state",
    text: lost.length === 0 && newAttempt !== undefined ? "orchestration.spawn_uncertain" : lost.length === 0
      ? "Исход запуска неизвестен: тред не найден после окна сверки, повтор запрещён. Определите результат вручную."
      : "Тред запуска был виден, но больше не читается как тред этого запуска: повтор запрещён. Определите результат вручную.",
    detail: lost.length === 0 ? detail : { ...detail, threadIds: lost }, candidates,
  });
}

interface SpawnIntent {
  readonly id: string;
  readonly state: string;
  readonly attempts: number;
}

/** Повтор один раз: не пишущее с `retry_on_absence`, намерение в `unknown`, и ни один увиденный свой тред не пропал. */
function retryAllowed(tx: Tx, intent: SpawnIntent | undefined, facts: AttemptFacts, retriedKey: string, lost: readonly string[]): intent is SpawnIntent {
  return lost.length === 0 && !facts.sideEffecting && facts.retryOnAbsence && intent?.state === "unknown" && metaGet(tx, retriedKey) === undefined;
}

function retryAbsent(deps: ReconcileDeps, row: DispatchRow, facts: AttemptFacts, now: number, missKey: string, candidates: readonly RoundCandidate[], canRetry = true): DispatchResult<ReconcileResult> {
  const retriedKey = `dispatch_retried:${row.dispatch_id}`;
  const result = deps.uow.run((tx): ReconcileResult => {
    const cur = readDispatch(tx, row.dispatch_id)!;
    if (cur.state !== "unknown") {
      const thread = threadRefOf(cur);
      return thread ? { result: "already_bound", thread } : { result: "not_applicable", state: cur.state };
    }
    const current = attemptFacts(tx, cur.attempt_id);
    const shown = withJournaled(tx, deps, cur, candidates);
    const lost = lostThreads(shown);
    if (deps.requiresNewAttempt?.(tx, cur.attempt_id)) {
      const since = retiredCardSince(tx, cur.attempt_id);
      if (since !== undefined) {
        if (lost.length !== 0 || !canRetry) return { result: "not_applicable", state: cur.state };
        const alreadyConfirmed = confirmedCardAbsence(tx, cur.dispatch_id);
        if (!alreadyConfirmed) {
          recordDispatchEvent(tx, deps, cur, cur.rev, { action: "dispatch.absent_confirmed", result: "absent_confirmed", confidence: "reconciled", payload: { retryDenied: true } });
          return { result: "waiting", settleAt: now + CARD_SEEK_FAST_MS };
        }
        return { result: "not_applicable", state: cur.state };
      }
    }
    const blocked = tx.get("SELECT 1 FROM question WHERE status='open' AND id IN (?,?,?,?)", [
      `question:attempt.host_mismatch:${cur.attempt_id}`, `question:dispatch.forged_thread_blocks_retry:${cur.attempt_id}`,
      `question:attempt.thread_gone:${cur.attempt_id}`, `question:dispatch.reconcile_stuck:${cur.dispatch_id}`]);
    if (blocked || current.hostId !== facts.hostId) return { result: "unknown_attempt_state" };
    const intent = tx.get<{ id: string; state: string; attempts: number }>("SELECT id,state,attempts FROM outbox WHERE dedupe_key=?", [`dispatch:spawn:${cur.dispatch_id}`]);
    const allowed = retryAllowed(tx, intent, current, retriedKey, lost) && canRetry;
    if (deps.requiresNewAttempt?.(tx, cur.attempt_id)) {
      if (!authorizeCurrentWork(readCurrentWorkFacts(tx, responseOf(cur))).allow) return { result: "not_applicable", state: cur.state };
      // Два снимка BB без треда не исключают запоздалое создание. Повтор карточки получает новый fence и новую попытку.
      if (lost.length === 0 && canRetry) {
        if (allowed) recordCardAbsence(tx, deps, cur, now);
        if (!confirmedCardAbsence(tx, cur.dispatch_id)) recordDispatchEvent(tx, deps, cur, cur.rev, {
          action: "dispatch.absent_confirmed", result: "absent_confirmed", confidence: "reconciled", payload: { retryDenied: !allowed },
        });
      }
      askUnknownOutcome(tx, deps, cur, current.sideEffecting, lost, shown, allowed);
      return { result: "unknown_attempt_state" };
    }
    if (!allowed) {
      // Пропавший свой тред — не подтверждённое отсутствие: `absent_confirmed` не пишется.
      if (lost.length === 0) recordThreadEventOnceless(tx, deps, cur, "dispatch.absent_confirmed", { retryDenied: true });
      askUnknownOutcome(tx, deps, cur, current.sideEffecting, lost, shown);
      return { result: "unknown_attempt_state" };
    }
    return authorizeRetry(tx, deps, cur, intent, now, missKey, retriedKey);
  });
  return result.ok ? ok(result.value) : storageRefusal(result);
}

function closeLateWatch(tx: Tx, deps: ReconcileDeps, row: DispatchRow, now: number): boolean {
  const intent = tx.get<{ id: string; state: string }>("SELECT id,state FROM outbox WHERE dedupe_key=?", [`dispatch:spawn:${row.dispatch_id}`]);
  if (intent?.state === "inflight" || intent?.state === "pending") return false;
  if (intent?.state === "unknown") cancelInTx(tx, intent.id, { now, error: "late_thread_not_seen", reconciliation: "absent_confirmed" });
  tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: row.dispatch_id }, rev: row.rev,
    set: { state: "terminal", last_error_code: "late_thread_not_seen", settled_at: now, updated_at: now } });
  finishRetiredAttempt(tx, responseOf(row), "failed_infra", now);
  recordDispatchEvent(tx, deps, row, row.rev + 1, { action: "dispatch.terminal", result: "late_thread_not_seen", confidence: "reconciled" });
  return true;
}

function authorizeRetry(tx: Tx, deps: ReconcileDeps, cur: DispatchRow, intent: { id: string; attempts: number }, now: number, missKey: string, retriedKey: string): ReconcileResult {
  const changed = authorizeCurrentWork(readCurrentWorkFacts(tx, responseOf(cur)));
  if (!changed.allow) {
    recordLateResponse(tx, deps, cur, cur.rev, changed.reason, "retry");
    return { result: "not_applicable", state: cur.state };
  }
  // C-DSP-1, data-schema.md §0 переход 2: `unknown → absent_confirmed` (сверка) и только затем `absent_confirmed → spawning` (повтор), оба шага через автомат.
  if (!transitionDispatch("unknown", "absent_confirmed") || !transitionDispatch("absent_confirmed", "spawning")) throw new InvalidArgument("Переход запрещён автоматом.", "illegal_transition");
  tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: cur.dispatch_id }, rev: cur.rev, set: { state: "absent_confirmed", updated_at: now } });
  recordThreadEventOnceless(tx, deps, { ...cur, rev: cur.rev + 1 }, "dispatch.absent_confirmed", { retryDenied: false });
  tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: cur.dispatch_id }, rev: cur.rev + 1, set: { state: "spawning", last_error_code: null, updated_at: now } });
  changeCurrentWork(tx, responseOf(cur), { attemptTo: "dispatching" }, now);
  // `attempts` строки на момент освобождения: по нему старт отличает отмену «после повтора, вызовов не было» от отмены после нового вызова (Р3-1, R-02).
  metaSet(tx, retriedKey, String(intent.attempts), now, deps.createdBy);
  metaDelete(tx, missKey);
  recordDispatchEvent(tx, deps, { ...cur, rev: cur.rev + 1 }, cur.rev + 2, { action: "dispatch.spawn_retried", result: "retry_scheduled", confidence: "reconciled" });
  const released = createOutboxRepository(deps.uow).release(intent.id, { now, nextAt: now, reconciliation: "absent_confirmed" });
  if (!released.ok) throw new InvalidArgument(released.error.message, released.error.code);
  return { result: "retry_scheduled" };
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
 * Повтор стоит в очереди, а подтверждённого своего треда нет: намерение снимается (выдача смотрит лишь на outbox), запись уходит в
 * `unknown`, владельцу — вопрос. Текущая работа перечитывается в той же транзакции.
 */
function blockPendingRetry(deps: ReconcileDeps, dispatchId: string, reason: string, ask: (tx: Tx, row: DispatchRow) => void): DispatchResult<true> {
  const written = deps.uow.run((tx) => {
    const cur = readDispatch(tx, dispatchId);
    const intent = tx.get<{ id: string; state: string }>("SELECT id, state FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${dispatchId}`]);
    if (cur?.state !== "spawning" || intent?.state !== "pending") return;
    const now = deps.clock.now();
    cancelInTx(tx, intent.id, { now, error: reason });
    tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: dispatchId }, rev: cur.rev, set: { state: "unknown", updated_at: now } });
    recordDispatchEvent(tx, deps, cur, cur.rev + 1, { action: "dispatch.unknown", result: reason, confidence: "reconciled" });
    ask(tx, readDispatch(tx, dispatchId)!);
  });
  return written.ok ? { ok: true, value: true } : storageRefusal(written);
}

/** Своего треда чтение не назвало: повтор снимается, если есть подделка либо увиденный прежде тред пропал. */
function blockUnseenRetry(deps: ReconcileDeps, dispatchId: string, found: Candidates): DispatchResult<true> {
  if (!found.forged.length && !found.lost?.length) return { ok: true, value: true };
  const forged = found.forged.map((s) => s.id);
  const seen = roundCandidates(deps.nodeId, found);
  return forged.length > 0
    ? blockPendingRetry(deps, dispatchId, "forged_thread_blocks_retry", (tx, row) => askForged(tx, deps, row, forged, seen))
    : blockPendingRetry(deps, dispatchId, "seen_thread_unaccounted", (tx, row) => askUnknownOutcome(tx, deps, row, attemptFacts(tx, row.attempt_id).sideEffecting, lostThreads(seen), seen));
}

/** D821: свой тред виден, но не подтверждён. Вопрос называет, чем именно; конфликт привязки свой вопрос уже поставил. */
function blockUnconfirmedRetry(deps: ReconcileDeps, dispatchId: string, facts: AttemptFacts, found: Candidates, checked: DispatchResult<ReconcileResult>): DispatchResult<true> {
  const seen = roundCandidates(deps.nodeId, found);
  return blockPendingRetry(deps, dispatchId, "own_thread_unconfirmed", (tx, row) => {
    if (!checked.ok) return;
    if (checked.value.result === "host_mismatch") askHostMismatch(tx, deps, row, facts, found.owned, seen);
    else askForged(tx, deps, row, found.owned.map((s) => s.id), seen);
  });
}

// До ready повторно проверяем только уже разрешённые, ещё не выданные повторы.
// Отказ чтения по одной записи придерживает её повтор и старт не прерывает; общий отказ хоста прерывает: выдачи не будет (D815).
async function checkPendingRetries(deps: ReconcileDeps): Promise<DispatchResult<ReadonlySet<string>>> {
  const pending = deps.uow.read(rd => rd.all<{ dispatch_id: string }>(`SELECT d.dispatch_id FROM remote_dispatch d
    JOIN outbox o ON o.dedupe_key='dispatch:spawn:' || d.dispatch_id
    WHERE d.state='spawning' AND o.state='pending' AND o.attempts>0 ORDER BY d.dispatch_id`));
  const held = new Set<string>();
  for (const { dispatch_id } of pending) {
    const reads = watchReads(deps.threads);
    const checked = await confirmPendingRetry({ ...deps, threads: reads.port }, dispatch_id);
    if (checked.ok) {
      const cleared = reads.succeeded() ? noteReadSuccess(deps, dispatch_id) : checked;
      if (!cleared.ok) return cleared;
    } else if (checked.error.code === "host_read_failed") {
      const kept = await holdUnreadRetry(deps, dispatch_id, checked.error.reason, reads.failure());
      if (!kept.ok) return kept;
      held.add(dispatch_id);
    } else return checked;
  }
  return { ok: true, value: held };
}

/** Идентификатор, которого на хосте нет: ответ на такой запрос показывает, читается ли список вообще. */
const HOST_PROBE = "imperium-read-probe";

async function holdUnreadRetry(deps: ReconcileDeps, dispatchId: string, code: string | undefined, failure: ReadFailure | undefined): Promise<DispatchResult<true>> {
  const noted = noteReadFailure(deps, dispatchId, code, failure);
  if (!noted.ok) return noted;
  const probe = await deps.threads.listThreads({ originPluginId: deps.pluginId, threadIds: [HOST_PROBE], includeHidden: true });
  if (!probe.ok) return refusal("host_read_failed", probe.error.code);
  const held = deps.uow.run(tx => holdSpawnRetry(tx, deps, dispatchId));
  return held.ok ? { ok: true, value: true } : storageRefusal(held);
}

function holdSpawnRetry(tx: Tx, deps: ReconcileDeps, dispatchId: string): void {
  const cur = readDispatch(tx, dispatchId);
  const intent = tx.get<{ id: string; state: string }>("SELECT id, state FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${dispatchId}`]);
  if (cur?.state !== "spawning" || intent?.state !== "pending") return;
  holdInTx(tx, intent.id, { now: deps.clock.now(), error: "retry_unconfirmed" });
  // Вызова не было: право на единственный повтор возвращается.
  metaDelete(tx, `dispatch_retried:${dispatchId}`);
  settleWithoutThread(tx, deps, dispatchId, "unknown", "retry_unconfirmed", "reconciled");
}

async function confirmPendingRetry(deps: ReconcileDeps, dispatch_id: string): Promise<DispatchResult<true>> {
  const done = { ok: true, value: true } as const;
  const row = deps.uow.read(rd => readDispatch(rd, dispatch_id));
  if (row?.state !== "spawning") return done;
  const { requiresNewAttempt } = deps;
  if (requiresNewAttempt && deps.uow.read(rd => requiresNewAttempt(rd, row.attempt_id))) {
    const held = deps.uow.run(tx => holdSpawnRetry(tx, deps, dispatch_id));
    return held.ok ? done : storageRefusal(held);
  }
  const project = deps.uow.read(rd => intentOf(rd, dispatch_id)).projectId;
  if (!project) return refusal("intent_not_found");
  const found = await searchCandidates(deps, row, project);
  if (!found.ok) return found;
  if (!found.value.owned.length) return blockUnseenRetry(deps, dispatch_id, found.value);
  const facts = deps.uow.read(rd => attemptFacts(rd, row.attempt_id));
  const checked = await reconcileCandidates(deps, row, facts, project, found.value.owned, found.value.forged, roundCandidates(deps.nodeId, found.value));
  if (!checked.ok && checked.error.code !== "creation_order_unknown") return checked;
  if (deps.uow.read(rd => readDispatch(rd, dispatch_id)?.thread_id)) return done;
  return blockUnconfirmedRetry(deps, dispatch_id, facts, found.value, checked);
}

/**
 * Шаг сверки старта (ADR-0003 §3 п.4, Р2-4а): СНАЧАЛА `recoverSpawningDispatches` (запись `spawning` при уже решённом намерении — в `unknown`/`rejected`),
 * ЗАТЕМ поиск тредов для каждой `unknown`, затем страж дубликатов для привязанных. Сбой хоста по одной записи не прерывает остальные.
 */
export async function reconcileOnStart(deps: ReconcileDeps): Promise<DispatchResult<StartupReconcileValue>> {
  const recovered = recoverSpawningDispatches(deps);
  if (!recovered.ok) return recovered;
  const pending = await checkPendingRetries(deps);
  if (!pending.ok) return pending;
  const startupRows = (state: "unknown" | "bound") => deps.uow.read(rd => {
    const rows = rd.all<{ dispatch_id: string }>(`SELECT dispatch_id FROM remote_dispatch WHERE state = '${state}' ORDER BY dispatch_id`);
    const { requiresNewAttempt } = deps;
    return requiresNewAttempt ? rows.filter(({ dispatch_id }) => {
      const row = readDispatch(rd, dispatch_id);
      return row === undefined || !requiresNewAttempt(rd, row.attempt_id);
    }) : rows;
  });
  const unknown = startupRows("unknown");
  const results: StartupReconcileValue["results"][number][] = [];
  // Придержанная в этом старте запись уже посчитана: второй раз за проход не читается.
  for (const u of unknown.filter((x) => !pending.value.has(x.dispatch_id))) {
    const r = await reconcile(deps, u.dispatch_id);
    results.push(r.ok ? { dispatchId: u.dispatch_id, result: r.value.result } : { dispatchId: u.dispatch_id, error: r.error.code });
  }
  const boundRows = startupRows("bound");
  const guarded: { dispatchId: string; fenced: number }[] = [];
  for (const b of boundRows) {
    const checked = await reconcile(deps, b.dispatch_id);
    if (!checked.ok) results.push({ dispatchId: b.dispatch_id, error: checked.error.code });
    const g = await guardDuplicates(deps, b.dispatch_id);
    if (g.ok) guarded.push({ dispatchId: b.dispatch_id, fenced: g.value.fenced.length });
    else results.push({ dispatchId: b.dispatch_id, error: g.error.code });
  }
  return { ok: true, value: { recovered: recovered.value, results, guarded } };
}

/** Для `StartupDeps.reconcile.attempts`: сбой самого восстановления — исключение (шаг `reconcile` старта упадёт), сбои хоста по записям — в результатах. */
export const createAttemptsReconciler = (deps: ReconcileDeps) => async (): Promise<void> => {
  const r = await reconcileOnStart(deps);
  if (!r.ok) throw new Error(`reconcile_on_start_failed: ${r.error.code}`);
};
