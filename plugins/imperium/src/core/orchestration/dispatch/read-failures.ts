// P3D-03f (D803, D815): сверка, которая не может прочитать хост по записи запуска. Три прохода подряд с одним кодом отказа —
// вопрос владельцу, событие и строка диагностики; первый удавшийся проход сбрасывает счёт и закрывает вопрос.
import type { ThreadReadPort } from "../../ports/threads.ts";
import { metaDelete, metaGet, metaSet } from "./meta-marks.ts";
import { raiseQuestion, readDispatch, recordDispatchEvent, storageRefusal, supersedeQuestion, type DispatchDeps, type DispatchResult, type DispatchRow } from "./registry.ts";

/** Порог — число карточки, не настройка. */
const STUCK_AFTER = 3;

export interface ReadFailure {
  /** Причина порта, а без неё — код; текст хоста сюда не попадает. */
  readonly code: string;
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

/** Очередной отказ: счёт растёт до порога и дальше не пишется; на пороге — вопрос. */
export function countReadFailure(deps: FailureDeps, dispatchId: string, failure: ReadFailure): DispatchResult<true> {
  const written = deps.uow.run((tx) => {
    const row = readDispatch(tx, dispatchId);
    if (row === undefined) return false;
    const stored = metaGet(tx, counterKey(dispatchId));
    const prior = stored === undefined ? undefined : (JSON.parse(stored) as { code: string; count: number });
    const count = prior?.code === failure.code ? prior.count + 1 : 1;
    if (count > STUCK_AFTER) return false;
    metaSet(tx, counterKey(dispatchId), JSON.stringify({ code: failure.code, count }), deps.clock.now(), deps.createdBy);
    return count === STUCK_AFTER && askStuck(tx, deps, row, failure);
  });
  if (!written.ok) return storageRefusal(written);
  if (written.value) {
    const thread = failure.threadId === undefined ? "" : ` thread=${failure.threadId}`;
    deps.diagnose?.(`dispatch.reconcile_stuck dispatch=${dispatchId}${thread} code=${failure.code}`);
  }
  return { ok: true, value: true };
}

/** `true` — вопрос поставлен (или открыт заново) этим вызовом: уже открытый не повторяется. */
function askStuck(tx: Parameters<typeof readDispatch>[0] & Parameters<typeof raiseQuestion>[0], deps: DispatchDeps, row: DispatchRow, failure: ReadFailure): boolean {
  const key = questionKey(row.dispatch_id);
  if (tx.get("SELECT 1 FROM question WHERE id = ? AND status = 'open'", [`question:${key}`])) return false;
  const task = tx.get<{ task_id: string }>("SELECT task_id FROM execution_attempt WHERE id = ?", [row.attempt_id]);
  if (task === undefined) return false;
  raiseQuestion(tx, deps, { key, taskId: task.task_id, code: "dispatch.reconcile_stuck", text: "orchestration.reconcile_stuck", detail: { dispatchId: row.dispatch_id, ...failure } });
  recordDispatchEvent(tx, deps, row, row.rev, {
    action: "dispatch.reconcile_stuck", result: "reconcile_stuck", confidence: "reconciled", payload: failure,
    ...(failure.threadId === undefined ? {} : { threads: [{ nodeId: deps.nodeId, threadId: failure.threadId }] }),
  });
  return true;
}

/** Чтение по записи удалось: счёт сбрасывается, открытый вопрос закрывается системно. */
export function noteReadSuccess(deps: DispatchDeps, dispatchId: string): DispatchResult<true> {
  if (deps.uow.read((rd) => metaGet(rd, counterKey(dispatchId))) === undefined) return { ok: true, value: true };
  const written = deps.uow.run((tx) => {
    metaDelete(tx, counterKey(dispatchId));
    const row = readDispatch(tx, dispatchId);
    if (row !== undefined) supersedeQuestion(tx, deps, row, `question:${questionKey(dispatchId)}`, "host_read_recovered");
  });
  return written.ok ? { ok: true, value: true } : storageRefusal(written);
}
