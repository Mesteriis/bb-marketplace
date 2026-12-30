import { SEAT_ATTEMPT_STATES, type SeatObservation } from "../domain/attempt-seat.ts";
import { launchPhase, UNSENT_LAUNCH_STATE } from "../domain/pipeline-launch.ts";
import { TASK_PHASES } from "../domain/vocab.ts";
import { activeTrial } from "./profile-trials.ts";
import type { SqlReader } from "./sql-port.ts";

export const SEAT_PREFIX = "pipeline:seat:";
export const SEAT_QUEUE_PREFIX = "pipeline:seat-queue:";

export type PipelineSeat = "author" | "review";
export type SeatTurn = readonly [at: number, order: number];
export type SeatTurns = Partial<Record<PipelineSeat, SeatTurn>>;

/** Последние выданные пуски, включая разбор изменения. Попытка без отправки очередь заявки не меняет. */
export function lastSeatTurns(reader: SqlReader, runIds: readonly string[], asOf = Number.MAX_SAFE_INTEGER) {
  const rows = reader.all<{ runId: string; seat: PipelineSeat; at: number; ordinal: number }>(`
    WITH launches AS (
      SELECT c.campaign_id AS runId, CASE c.kind WHEN 'verify' THEN 'review' ELSE 'author' END AS seat,
        COALESCE(d.created_at, a.created_at) AS at, COALESCE(d.rowid, a.rowid) AS ordinal
      FROM json_each(?) j JOIN pipeline_card c ON c.campaign_id = j.value
      JOIN execution_attempt a ON a.task_id = c.task_id
      LEFT JOIN remote_dispatch d ON d.attempt_id = a.id AND d.side = 'executor'
      WHERE (d.dispatch_id IS NOT NULL OR a.thread_id IS NOT NULL) AND COALESCE(d.created_at, a.created_at) <= ?
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY runId, seat ORDER BY at DESC, ordinal DESC) AS position FROM launches
    ) SELECT runId, seat, at, ordinal FROM ranked WHERE position = 1`, [JSON.stringify(runIds), asOf]);
  const result = new Map<string, SeatTurns>();
  for (const { runId, seat, at, ordinal } of rows) {
    result.set(runId, { ...result.get(runId), [seat]: [at, ordinal] });
  }
  return result;
}

/** Сохранённое освобождение места для попытки под псевдонимом a в SQL. */
export const SEAT_READ = "(SELECT CASE m.value WHEN 'failed:' || a.thread_id THEN 'failed' WHEN 'gone:' || a.thread_id THEN 'gone' END " +
  `FROM meta m WHERE m.key = '${SEAT_PREFIX}' || a.id)`;

/**
 * Чьё место: исполнителя либо проверяющей работы конвейера. Отдельные задачи — всегда исполнители и считаются по попыткам.
 * У карточек заявки (T1575) сданная и ждущая проверки работа и вынесшая вердикт проверка места не занимают, как и
 * попытка без отправленного пуска, в том числе снятая ещё в очереди: то же правило у шага конвейера.
 */
export const SEAT_MATCH = {
  author: "(c.task_id IS NULL OR (c.kind <> 'verify' AND EXISTS (SELECT 1 FROM task t WHERE t.id = a.task_id AND t.phase <> 'review')))",
  review: "(c.kind = 'verify' AND c.verdict IS NULL)",
} as const;

const phasesForLaunch = (reviewer: boolean) => TASK_PHASES.filter(phase => launchPhase(phase, reviewer)).map(phase => `'${phase}'`).join(", ");

/** Срез правила шага для карточки из сохранённой очереди. Псевдонимы t (задача), c (карточка), a (попытка). */
export const LAUNCH_PHASE_READY = `(CASE WHEN c.kind = 'verify' THEN t.phase IN (${phasesForLaunch(true)})
  ELSE t.phase IN (${phasesForLaunch(false)}) END)`;
export const LAUNCH_SENT = "(a.thread_id IS NOT NULL OR EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id AND d.side = 'executor'))";
export const LAUNCH_ATTEMPT_READY = `(a.id IS NULL OR (a.execution_state = '${UNSENT_LAUNCH_STATE}' AND NOT ${LAUNCH_SENT}))`;

const STATES = SEAT_ATTEMPT_STATES.map((state) => `'${state}'`).join(", ");
/** Общий фильтр занятых мест. Предполагает псевдонимы a (попытка) и c (карточка). */
export const OCCUPIES_SEAT = `a.execution_state IN (${STATES}) AND coalesce(${SEAT_READ}, '') = ''
  AND (c.task_id IS NULL OR ${LAUNCH_SENT})`;

/** Попытки, удерживающие место по общему правилу пуска и надзора. */
export function seatHolders(reader: SqlReader, exceptId: string, seat: PipelineSeat, outside?: string) {
  return reader.all<{ attempt: typeof SEAT_ATTEMPT_STATES[number]; observed: SeatObservation | null; thread: string | null;
    attemptId: string; taskId: string; runId: string | null; plan_key: string | null }>(
    `SELECT a.execution_state AS attempt, a.thread_id AS thread, ${SEAT_READ} AS observed,
       a.id AS attemptId, a.task_id AS taskId, c.campaign_id AS runId, c.plan_key
       FROM execution_attempt a LEFT JOIN pipeline_card c ON c.task_id = a.task_id ` +
      `WHERE ${OCCUPIES_SEAT} AND a.id <> ? AND ${SEAT_MATCH[seat]} ` +
      "AND (? IS NULL OR c.campaign_id IS NOT ?)",
    [exceptId, outside ?? null, outside ?? null],
  );
}

/** Занятые места: по этому счёту отказывает пуск, счёт исполнителей видит и шапка (`view.team`). */
export function occupiedPlaces(reader: SqlReader, exceptId = "", seat: PipelineSeat = "author", outside?: string): number {
  return seatHolders(reader, exceptId, seat, outside).length + (seat === "author" && activeTrial(reader) !== undefined ? 1 : 0);
}
