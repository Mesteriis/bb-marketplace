// P3D-03f (D803, D815): сверка, которая не может прочитать хост по записи запуска. Три прохода подряд с одним кодом отказа —
// вопрос владельцу, событие и строка диагностики. Неизвестный пуск карточки имеет срок по часам. Удавшееся чтение закрывает вопрос.
import type { ThreadReadPort } from "../../ports/threads.ts";
import { metaDelete, metaGet, metaSet } from "./meta-marks.ts";
import { patchCard, readCard } from "../pipeline/store.ts";
import { raiseQuestion, readDispatch, recordDispatchEvent, storageRefusal, supersedeQuestion, type DispatchDeps, type DispatchResult, type DispatchRow } from "./registry.ts";

/** Порог — число карточки, не настройка. */
const STUCK_AFTER = 3;
export const SPAWN_READ_LIMIT_MS = 600_000;

export function isPipelineAttempt(reader: Parameters<typeof readDispatch>[0], attemptId: string): boolean {
  return reader.get(`SELECT 1 FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id WHERE a.id = ?`, [attemptId]) !== undefined;
}

export interface ReadFailure {
  /** Причина порта, а без неё — код; текст хоста сюда не попадает. */
  readonly code: string;
  readonly scope?: "retry";
  /** Тред, чтение которого отказало; у чтения списка его нет. */
  readonly threadId?: string;
}

export interface FailureDeps extends DispatchDeps {
  /** Строка диагностики в журнал хоста. */
  readonly diagnose?: (line: string) => void;
}

type Reads = Pick<ThreadReadPort, "listThreads" | "getThread" | "listThreadEvents">;
type Answer = { readonly ok: true } | { readonly ok: false; readonly error: { readonly code: string; readonly reason?: string } };

/** Порт чтения одного прохода по записи: запоминает первый отказ. Ответ «тред не найден» — не отказ чтения. */
export function watchReads(threads: Reads) {
  let reads = 0;
  let failure: ReadFailure | undefined;
  const see = <T extends Answer>(answer: T, threadId?: string): T => {
    reads += 1;
    if (!answer.ok && answer.error.reason !== "thread_not_found") {
      failure ??= { code: answer.error.reason ?? answer.error.code, ...(threadId === undefined ? {} : { threadId }) };
    }
    return answer;
  };
  const port: Reads = {
    getThread: async (request) => see(await threads.getThread(request), request.threadId),
    listThreads: async (filter) => see(await threads.listThreads(filter)),
    listThreadEvents: async (request) => see(await threads.listThreadEvents(request), request.threadId),
  };
  return { port, failure: () => failure, succeeded: () => reads > 0 && failure === undefined };
}

const counterKey = (dispatchId: string): string => `dispatch_read_fail:${dispatchId}`;
const questionKey = (dispatchId: string): string => `dispatch.reconcile_stuck:${dispatchId}`;
type Counter = ReadFailure & { count: number; since?: number };

/** Очередной отказ: счёт растёт до порога и дальше не пишется; на пороге — вопрос. */
export function countReadFailure(deps: FailureDeps, dispatchId: string, failure: ReadFailure): DispatchResult<true> {
  const written = deps.uow.run((tx) => {
    const row = readDispatch(tx, dispatchId);
    if (row === undefined) return false;
    const stored = metaGet(tx, counterKey(dispatchId));
    const prior = stored === undefined ? undefined : (JSON.parse(stored) as Counter);
    const now = deps.clock.now();
    const currentFailure = prior?.scope === "retry" && failure.scope !== "retry" ? prior : failure;
    const timed = isPipelineAttempt(tx, row.attempt_id) && (row.state === "unknown" || pendingRetry(tx, row));
    const since = prior?.since ?? now;
    const count = prior?.code === currentFailure.code ? Math.min(prior.count + 1, STUCK_AFTER) : 1;
    if (count !== prior?.count || prior.code !== currentFailure.code || prior.scope !== currentFailure.scope || (timed && prior.since === undefined)) {
      metaSet(tx, counterKey(dispatchId), JSON.stringify({ ...currentFailure, count, ...(timed ? { since } : {}) }), now, deps.createdBy);
    }
    if (timed && currentAttempt(tx, row)) {
      metaDelete(tx, `dispatch_first_miss:${dispatchId}`);
      metaDelete(tx, `dispatch_card_absence:${dispatchId}`);
    }
    const overdue = timed ? now >= since + SPAWN_READ_LIMIT_MS && currentAttempt(tx, row) : count === STUCK_AFTER && prior?.count !== count;
    return overdue && askStuck(tx, deps, row, currentFailure);
  });
  if (!written.ok) return storageRefusal(written);
  if (written.value) {
    const thread = failure.threadId === undefined ? "" : ` thread=${failure.threadId}`;
    deps.diagnose?.(`dispatch.reconcile_stuck dispatch=${dispatchId}${thread} code=${failure.code}`);
  }
  return { ok: true, value: true };
}

/** Срок вопроса по карточке наступает и в промежутке между запросами списка. */
export function reportUnreadSpawn(deps: FailureDeps, dispatchId: string): DispatchResult<true> {
  const written = deps.uow.run((tx) => {
    const row = readDispatch(tx, dispatchId);
    const stored = metaGet(tx, counterKey(dispatchId));
    if (row === undefined || stored === undefined || !currentAttempt(tx, row) || (row.state !== "unknown" && !pendingRetry(tx, row))) return false;
    const { code, threadId, since } = JSON.parse(stored) as Counter;
    if (since === undefined || deps.clock.now() < since + SPAWN_READ_LIMIT_MS) return false;
    return askStuck(tx, deps, row, threadId === undefined ? { code } : { code, threadId });
  });
  if (!written.ok) return storageRefusal(written);
  if (written.value) deps.diagnose?.(`dispatch.reconcile_stuck dispatch=${dispatchId}`);
  return { ok: true, value: true };
}

/** Пока подготовленный повтор ждёт сверки, карточка всё ещё зависит от чтения прежнего запуска. */
export const RETRY_AWAITS_READ = `EXISTS (SELECT 1 FROM execution_attempt retry JOIN meta link ON link.key = 'dispatch_retry_from:' || retry.id
  WHERE retry.id = t.current_attempt_id AND retry.execution_state = 'dispatching' AND retry.thread_id IS NULL AND link.value = d.dispatch_id)`;

const pendingRetry = (reader: Parameters<typeof readDispatch>[0], row: DispatchRow): boolean => reader.get(`
  SELECT 1 FROM remote_dispatch d JOIN execution_attempt a ON a.id = d.attempt_id JOIN task t ON t.id = a.task_id
  WHERE d.dispatch_id = ? AND ${RETRY_AWAITS_READ}`, [row.dispatch_id]) !== undefined;

function waitingTask(reader: Parameters<typeof readDispatch>[0], row: DispatchRow) {
  return reader.get<{ id: string }>(`SELECT t.id FROM remote_dispatch d JOIN execution_attempt a ON a.id = d.attempt_id JOIN task t ON t.id = a.task_id
    WHERE d.dispatch_id = ? AND (a.id = t.current_attempt_id OR ${RETRY_AWAITS_READ})`, [row.dispatch_id]);
}

const currentAttempt = (reader: Parameters<typeof readDispatch>[0], row: DispatchRow): boolean => waitingTask(reader, row) !== undefined;

/** `true` — вопрос поставлен (или открыт заново) этим вызовом: уже открытый не повторяется. */
function askStuck(tx: Parameters<typeof readDispatch>[0] & Parameters<typeof raiseQuestion>[0], deps: DispatchDeps, row: DispatchRow, { code, threadId }: ReadFailure): boolean {
  const key = questionKey(row.dispatch_id);
  if (tx.get("SELECT 1 FROM question WHERE id = ? AND status = 'open'", [`question:${key}`])) return false;
  const task = tx.get<{ task_id: string }>("SELECT task_id FROM execution_attempt WHERE id = ?", [row.attempt_id]);
  if (task === undefined) return false;
  const failure = threadId === undefined ? { code } : { code, threadId };
  raiseQuestion(tx, deps, { key, taskId: task.task_id, code: "dispatch.reconcile_stuck", text: "orchestration.reconcile_stuck", detail: { dispatchId: row.dispatch_id, ...failure } });
  recordDispatchEvent(tx, deps, row, row.rev, {
    action: "dispatch.reconcile_stuck", result: "reconcile_stuck", confidence: "reconciled", payload: failure,
    ...(failure.threadId === undefined ? {} : { threads: [{ nodeId: deps.nodeId, threadId: failure.threadId }] }),
  });
  return true;
}

/** Чтение по записи удалось: счёт сбрасывается, открытый вопрос закрывается системно. */
export function noteReadSuccess(deps: DispatchDeps, dispatchId: string, scope?: "retry"): DispatchResult<true> {
  if (deps.uow.read((rd) => metaGet(rd, counterKey(dispatchId))) === undefined) return { ok: true, value: true };
  const written = deps.uow.run((tx) => {
    const row = readDispatch(tx, dispatchId);
    if (row) finishReadRecovery(tx, deps, row, scope);
  });
  return written.ok ? { ok: true, value: true } : storageRefusal(written);
}

export function finishReadRecovery(tx: Parameters<typeof metaDelete>[0], deps: Pick<DispatchDeps, "clock" | "nodeId" | "newId" | "createdBy">, row: DispatchRow, scope?: "retry"): void {
  const stored = metaGet(tx, counterKey(row.dispatch_id));
  if (stored === undefined || ((JSON.parse(stored) as Counter).scope === "retry" && scope !== "retry")) return;
  metaDelete(tx, counterKey(row.dispatch_id));
  supersedeQuestion(tx, deps, row, `question:${questionKey(row.dispatch_id)}`, "host_read_recovered");
  const task = waitingTask(tx, row);
  if (task === undefined) return;
  const card = readCard(tx, task.id);
  const shown = card?.subject_task_id ? readCard(tx, card.subject_task_id) : card;
  const wait = shown?.wait_params;
  if (shown?.wait_reason === "thread_failed" && wait?.launch_issue === "unreadable" && (wait.task ?? shown.task_id) === task.id) {
    patchCard(tx, shown.task_id, { asked_round: null, wait_reason: null, wait_params: null, wait_since: null },
      { actor: deps.createdBy, now: deps.clock.now() });
  }
}
