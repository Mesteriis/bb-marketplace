// P3D-01e: что драйверу сверки и фильтру событий нужно прочитать из базы. Только чтение.
import { ATTEMPT_TRANSITIONS } from "../../domain/attempt-machine.ts";
import type { ImperiumMetadata } from "../../ports/threads.ts";
import { readMeta } from "../../storage/meta.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { metaGet } from "./meta-marks.ts";
import { intentOf, metadataMismatch, readDispatch } from "./registry.ts";

export interface DueWork {
  readonly unknown: readonly { readonly dispatchId: string; readonly settleAt?: number }[];
  readonly bound: readonly string[];
  readonly sendUnknown: readonly string[];
}

/** Очередь прохода драйвера P3D-03c; `settleAt` — конец окна первого промаха. */
export function readDue(reader: SqlReader, settleMs: number): DueWork {
  const of = (state: string) => reader.all<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch WHERE state = ? ORDER BY dispatch_id", [state]).map((r) => r.dispatch_id);
  return {
    unknown: of("unknown").map((dispatchId) => {
      const missed = metaGet(reader, `dispatch_first_miss:${dispatchId}`);
      return missed === undefined ? { dispatchId } : { dispatchId, settleAt: Number(missed) + settleMs };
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
