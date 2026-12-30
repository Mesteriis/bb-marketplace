// T1552: перед новым пуском прежние треды задачи читаются ещё раз. Подтверждённый остановленным тред мог ожить — владелец
// написал в него или BB отдал сообщение из очереди; второго рядом с работающим не пускают, а оживший останавливают.
import type { PreviousBlock } from "../../ports/launch.ts";
import type { ThreadReadPort, ThreadSnapshot } from "../../ports/threads.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { enqueue } from "../../storage/outbox.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { StopDeps } from "./request-stop.ts";
import type { SeatObservation } from "../../domain/attempt-seat.ts";

export interface EarlierThread {
  readonly attemptId: string;
  readonly threadId: string;
  /** 1 — последнюю выданную этому треду остановку ожившего BB отверг. */
  readonly refused: number;
}

/** Треды прежних попыток задачи на этом узле: чужие узлы свои читают сами. */
export const earlierThreads = (reader: SqlReader, taskId: string, nodeId: string): readonly EarlierThread[] =>
  reader.all<EarlierThread>(
    `SELECT a.id AS attemptId, a.thread_id AS threadId, coalesce((SELECT o.state = 'failed' FROM outbox o
       WHERE instr(o.dedupe_key, 'attempt.revived:' || a.id || ':') = 1 AND o.state IN ('done', 'failed') ORDER BY o.rowid DESC LIMIT 1), 0) AS refused
     FROM execution_attempt a WHERE a.task_id = ? AND a.thread_node_id = ? AND a.thread_id IS NOT NULL ORDER BY a.attempt_no`,
    [taskId, nodeId],
  );

export interface EarlierSeen {
  /** Что мешает пуску и какой тред; нет поля — не мешает ничего. */
  readonly blocked?: PreviousBlock;
  /** Ожившие: им остановка ещё не идёт. */
  readonly revive: readonly EarlierThread[];
}

/** Ход закончен. Любой другой статус, и неизвестный тоже, — тред ещё может работать, в архиве или нет. */
export const turnOver = (status: string): boolean => status === "idle" || status === "error";

type Seen = "quiet" | "stopping" | "alive" | "background" | "unread";
export type PreviousSeat = SeatObservation | "background" | "stopping";
const WORKING_SEATS: ReadonlySet<PreviousSeat> = new Set(["busy", "background", "stopping"]);

type Threads = Pick<ThreadReadPort, "getThread" | "listThreads">;
type ReadSeat = (thread: ThreadSnapshot) => Promise<PreviousSeat>;

/**
 * Строка архивного треда по списку: она читается и тогда, когда сам тред BB не отдаёт (T1560). Нет строки — тред не в
 * архиве либо неизвестно: без метаданных треда BB не отдаёт и список.
 */
export async function archivedRow(threads: Pick<ThreadReadPort, "listThreads">, threadId: string): Promise<ThreadSnapshot | undefined> {
  const listed = await threads.listThreads({ threadIds: [threadId], archived: true, includeHidden: true });
  return listed.ok ? listed.value.find((thread) => thread.id === threadId) : undefined;
}

/**
 * Архив ход сразу не останавливает: BB даёт ему ещё полминуты и только потом просит остановку сам. Поэтому архивный тред
 * с незаконченным ходом — останавливающийся: своей остановки ему не ставят и пуск не открывают.
 */
async function seenOf(thread: ThreadSnapshot, readSeat: ReadSeat): Promise<Seen> {
  const { status, archivedAt, deletedAt } = thread;
  if (deletedAt !== null) return "quiet";
  const stopping = archivedAt !== null || status === "stopping";
  if (!turnOver(status)) return stopping ? "stopping" : "alive";
  const seat = await readSeat(thread);
  if (seat === "unknown") return "unread";
  if (!WORKING_SEATS.has(seat)) return "quiet";
  if (stopping || seat === "stopping") return "stopping";
  return seat === "background" ? "background" : "alive";
}

async function look(threads: Threads, threadId: string, readSeat: ReadSeat): Promise<Seen> {
  const got = await threads.getThread({ threadId });
  if (got.ok) return seenOf(got.value, readSeat);
  if (got.error.reason === "thread_not_found") return "quiet";
  const row = await archivedRow(threads, threadId);
  return row === undefined ? "unread" : seenOf(row, readSeat);
}

interface Looked {
  readonly thread: EarlierThread;
  readonly is: Seen;
}

/** Первое, что мешает: отказ в остановке, затем работающий тред, затем непрочитанный. */
function blockOf(seen: readonly Looked[]): PreviousBlock | undefined {
  const working = seen.filter((one) => one.is !== "quiet" && one.is !== "unread");
  const refused = working.find((one) => one.thread.refused === 1);
  if (refused !== undefined) return { state: "refused", thread: refused.thread.threadId };
  if (working[0] !== undefined) {
    const { is, thread } = working[0];
    return { state: "alive", thread: thread.threadId, ...(is === "stopping" || is === "background" ? { activity: is } : {}) };
  }
  const unread = seen.find((one) => one.is === "unread");
  return unread === undefined ? undefined : { state: "unread", thread: unread.thread.threadId };
}

export async function readEarlier(threads: Threads, earlier: readonly EarlierThread[], readSeat: ReadSeat): Promise<EarlierSeen> {
  const seen = await Promise.all(earlier.map(async (thread) => ({ thread, is: await look(threads, thread.threadId, readSeat) })));
  const revive = seen.filter((one) => one.is === "alive" || one.is === "background").map((one) => one.thread);
  const blocked = blockOf(seen);
  return blocked === undefined ? { revive } : { blocked, revive };
}

/** Остановка ожившему треду — обычным намерением; пока прежнее не выдано, второго нет. */
export function stopAgain(tx: Tx, deps: StopDeps, { attemptId, threadId }: Pick<EarlierThread, "attemptId" | "threadId">, dispatched?: string): void {
  const prefix = `attempt.revived:${attemptId}:`;
  const key = dispatched === undefined ? null : `${prefix}dispatched:${dispatched}`;
  // Новый ход мог начаться до получения ответа на выданную остановку; она уже не может остановить новый ход.
  const waiting = tx.get(`SELECT 1 FROM outbox WHERE dedupe_key = ? OR (kind = 'thread.stop'
    AND (state = 'pending' OR (state = 'inflight' AND ? IS NULL))
    AND json_extract(CASE WHEN json_valid(payload_json) THEN payload_json END, '$.threadId') = ?)`, [key, key, threadId]);
  if (waiting !== undefined) return;
  const id = deps.newId();
  enqueue(tx, {
    id, kind: "thread.stop", effectClass: "idempotent", payload: { threadId }, correlationId: id, targetNodeId: deps.nodeId,
    createdAt: deps.clock.now(), createdBy: "orchestration", dedupeKey: key ?? prefix + id,
    origin: { kind: "internal", nodeId: deps.nodeId, step: "revived_thread" },
  });
}

/** При поздней доставке собственного сообщения останавливаем только тред, которому уже выдали остановку. */
export function stopRevivedByDispatch(tx: Tx, deps: StopDeps, threadId: string, dispatched: string): void {
  const prior = tx.get<{ attemptId: string }>(`SELECT id AS attemptId FROM execution_attempt
    WHERE thread_node_id = ? AND thread_id = ? AND execution_state IN ('stop_requested', 'stopped', 'failed_infra', 'superseded')
    AND EXISTS (SELECT 1 FROM outbox WHERE kind = 'thread.stop' AND state IN ('inflight', 'done')
      AND json_extract(CASE WHEN json_valid(payload_json) THEN payload_json END, '$.threadId') = ?)`, [deps.nodeId, threadId, threadId]);
  if (prior !== undefined) stopAgain(tx, deps, { ...prior, threadId }, dispatched);
}
