import { CARD_RETIRED_AT, RETIRED_CARD } from "../../storage/uncertain-card-launch.ts";
// P3D-01e: что драйверу сверки и фильтру событий нужно прочитать из базы. Только чтение.
import { ATTEMPT_TRANSITIONS } from "../../domain/attempt-machine.ts";
import type { ImperiumMetadata } from "../../ports/threads.ts";
import { readMeta } from "../../storage/meta.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { metaGet } from "./meta-marks.ts";
import { intentOf, metadataMismatch, readDispatch } from "./registry.ts";
import { RETRY_AWAITS_READ, SPAWN_READ_LIMIT_MS } from "./read-failures.ts";
import { CARD_DECISION_LIMIT_MS, CARD_SEEK_FAST_FOR_MS, CARD_SEEK_FAST_MS, CARD_SEEK_FOR_MS, CARD_SEEK_SLOW_MS } from "./card-launch.ts";

export interface DueSpawn {
  readonly dispatchId: string;
  readonly settleAt?: number;
  readonly reportAt?: number;
  readonly reportOnly?: true;
  readonly projectId?: string;
  readonly cadenceMs?: number;
  readonly expiresAt?: number;
}
export interface DueWork {
  readonly unknown: readonly DueSpawn[];
  readonly bound: readonly string[];
  readonly sendUnknown: readonly string[];
}

/** Очередь прохода драйвера P3D-03c; `settleAt` — конец окна первого промаха. */
export function readDue(reader: SqlReader, settleMs: number, now: number): DueWork {
  const of = (state: string) => reader.all<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch WHERE state = ? ORDER BY dispatch_id", [state]).map((r) => r.dispatch_id);
  return {
    unknown: reader.all<{ dispatchId: string; startedAt: number; reportAt: number | null; projectId: string | null; retiredAt: number | null; state: string }>(`
      SELECT d.dispatch_id AS dispatchId, d.updated_at AS startedAt, d.state, CASE WHEN (a.id = t.current_attempt_id OR ${RETRY_AWAITS_READ}) AND m.key IS NOT NULL AND q.id IS NULL
        THEN json_extract(m.value, '$.since') + ? END AS reportAt,
        CASE WHEN a.id IS NOT NULL THEN json_extract(o.payload_json, '$.projectId') END AS projectId,
        CASE WHEN a.id IS NOT NULL AND ${RETIRED_CARD} THEN ${CARD_RETIRED_AT} END AS retiredAt
      FROM remote_dispatch d
      LEFT JOIN execution_attempt a ON a.id = d.attempt_id AND EXISTS (SELECT 1 FROM pipeline_card c WHERE c.task_id = a.task_id)
      LEFT JOIN task t ON t.id = a.task_id
      LEFT JOIN pipeline_run r ON r.campaign_id = t.campaign_id
      LEFT JOIN outbox o ON o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id
      LEFT JOIN meta m ON m.key = 'dispatch_read_fail:' || d.dispatch_id
      LEFT JOIN question q ON q.id = 'question:dispatch.reconcile_stuck:' || d.dispatch_id AND q.status = 'open'
      WHERE d.state = 'unknown' OR (m.key IS NOT NULL AND q.id IS NULL AND ${RETRY_AWAITS_READ}) ORDER BY d.dispatch_id`, [SPAWN_READ_LIMIT_MS]).map(({ dispatchId, startedAt, reportAt, projectId, retiredAt, state }) => {
      if (state !== "unknown") return { dispatchId, reportOnly: true as const, ...(reportAt === null ? {} : { reportAt }) };
      const missed = metaGet(reader, `dispatch_first_miss:${dispatchId}`);
      const deadline = projectId !== null && metaGet(reader, `dispatch_card_list:${dispatchId}`) !== undefined ? startedAt + CARD_DECISION_LIMIT_MS : Infinity;
      // Для закрытой попытки окно подтверждения отсутствия не задерживает поиск позднего треда.
      return { dispatchId, ...(missed === undefined || retiredAt !== null ? {} : { settleAt: Math.min(Number(missed) + settleMs, deadline) }),
        ...(reportAt === null ? {} : { reportAt }),
        ...(projectId === null ? {} : { projectId, cadenceMs: retiredAt !== null && now - retiredAt >= CARD_SEEK_FAST_FOR_MS ? CARD_SEEK_SLOW_MS : CARD_SEEK_FAST_MS }),
        ...(retiredAt === null ? {} : { expiresAt: retiredAt + CARD_SEEK_FOR_MS }) };
    }),
    bound: of("bound"),
    sendUnknown: reader.all<{ id: string }>("SELECT id FROM outbox WHERE kind = 'thread.send' AND state = 'unknown' ORDER BY id").map((r) => r.id),
  };
}

const TERMINAL = Object.entries(ATTEMPT_TRANSITIONS).filter(([, to]) => to.length === 0).map(([state]) => state);

/** Тред Империума: известен как тред попытки этого узла. */
export function isAttemptThread(reader: SqlReader, nodeId: string, threadId: string): boolean {
  return reader.get("SELECT 1 AS x FROM execution_attempt WHERE thread_node_id = ? AND thread_id = ? LIMIT 1", [nodeId, threadId]) !== undefined;
}

export function hasActiveAttempt(reader: SqlReader, nodeId: string, threadId: string): boolean {
  return reader.get(
    `SELECT 1 AS x FROM execution_attempt WHERE thread_node_id = ? AND thread_id = ? AND execution_state NOT IN (${TERMINAL.map(() => "?").join(",")}) LIMIT 1`,
    [nodeId, threadId, ...TERMINAL],
  ) !== undefined;
}

/**
 * T1526: тред может быть тредом запуска, привязка которого ещё не записана: метаданные называют такой запуск, а сам тред
 * не числится ни за одной попыткой. Метаданные пишет кто угодно, в том числе агент своего треда, поэтому они только выбирают
 * запуск. Права этот признак не даёт: по нему выбираются список инструментов и текст отказа.
 */
export function isPendingLaunch(reader: SqlReader, metadata: ImperiumMetadata, thread: { readonly id: string; readonly projectId: string; readonly providerId: string | null }): boolean {
  if (metadata.state !== "dispatch") return false;
  const node = readMeta(reader);
  if (!node.ok || node.value === null || isAttemptThread(reader, node.value.nodeId, thread.id)) return false;
  const row = readDispatch(reader, metadata.value.dispatchId);
  if (row === undefined || (row.state !== "spawning" && row.state !== "unknown") || metadataMismatch(metadata, row) !== null) return false;
  const intent = intentOf(reader, row.dispatch_id);
  return intent.projectId === thread.projectId && intent.providerId === thread.providerId;
}

/** Привязанные записи попыток, чья остановка ещё не подтверждена (T1552). */
export function readStopping(reader: SqlReader, nodeId: string): readonly string[] {
  return reader.all<{ id: string }>(`SELECT d.dispatch_id AS id FROM remote_dispatch d JOIN execution_attempt a ON a.id = d.attempt_id
    WHERE d.state = 'bound' AND d.thread_node_id = ? AND a.thread_id = d.thread_id AND (a.execution_state = 'stop_requested'
      OR (a.execution_state = 'lost' AND EXISTS (SELECT 1 FROM event e WHERE e.action = 'stop.requested'
        AND json_extract(e.payload_json, '$.attempt_id') = a.id)))`, [nodeId]).map((row) => row.id);
}
