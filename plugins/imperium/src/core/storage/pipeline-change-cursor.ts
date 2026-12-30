import { z } from "zod";
import { putMeta } from "./meta.ts";
import { changeRunOpen } from "./pipeline-changes.ts";
import { readJson } from "./pipeline-requirement-plan.ts";
import { touchRun } from "./pipeline-seq.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const Cursor = z.object({
  threadId: z.string(), afterSeq: z.int().nonnegative().nullable(),
  through: z.int().nonnegative().nullable(), failed: z.boolean(),
  failures: z.int().min(0).optional(), retryAt: z.int().nonnegative().optional(),
  since: z.int().nonnegative().optional(), abandoned: z.literal(true).optional(),
});
export type ChangeCursor = z.output<typeof Cursor>;
const State = z.object({ cursors: z.array(Cursor) });
const keyOf = (runId: string) => `pipeline:change-intake:${runId}`;
const read = (reader: SqlReader, key: string) => reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;
const saved = (reader: SqlReader, runId: string) => State.safeParse(readJson(read(reader, keyOf(runId)))).data?.cursors ?? [];
const mainOf = (reader: SqlReader, runId: string) =>
  reader.get<{ main_thread: string | null }>("SELECT main_thread FROM pipeline_run WHERE campaign_id = ?", [runId])?.main_thread ?? null;

const plain = (threadId: string, afterSeq: number | null): ChangeCursor => ({ threadId, afterSeq, through: null, failed: false });
const save = (tx: Tx, runId: string, cursors: ChangeCursor[], now: number) =>
  putMeta(tx, keyOf(runId), JSON.stringify({ cursors }), { now, createdBy: "pipeline" });

/** Вызывается до смены main_thread в той же транзакции. Старую привязку дочитываем первой. */
export function changeThreadBinding(tx: Tx, runId: string, threadId: string | null, now: number): void {
  const previous = mainOf(tx, runId);
  if (previous === threadId) return;
  const cursors = saved(tx, runId).filter((one) => one.threadId !== previous && one.threadId !== threadId);
  const old = previous === null ? undefined : cursorFor(tx, runId, previous);
  if (old !== undefined) cursors.push({ ...old, through: now });
  if (threadId !== null) cursors.push(plain(threadId, 0));
  save(tx, runId, cursors, now);
}

export function changeCursors(reader: SqlReader, runId: string): ChangeCursor[] {
  if (!changeRunOpen(reader, runId)) return [];
  const main = mainOf(reader, runId);
  const cursors = saved(reader, runId);
  const retiring = cursors.filter((one) => one.through !== null && one.abandoned !== true).sort((a,b) => a.through! - b.through!);
  if (main === null) return retiring;
  return [...retiring, cursors.find((one) => one.threadId === main) ?? plain(main, null)];
}

export function cursorFor(reader: SqlReader, runId: string, threadId: string) {
  return changeCursors(reader, runId).find((cursor) => cursor.threadId === threadId);
}

export const intakeBindings = (reader: SqlReader) => reader.all<{ campaign_id: string; main_thread: string | null }>(
  `SELECT r.campaign_id, r.main_thread FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
    WHERE r.state IN ('running','paused','waiting_owner') AND c.state = 'active'
      AND (r.main_thread IS NOT NULL OR EXISTS (SELECT 1 FROM meta m WHERE m.key = 'pipeline:change-intake:' || r.campaign_id))`,
);

export function writeChangeCursor(tx: Tx, runId: string, cursor: ChangeCursor, now: number, done = false): void {
  const cursors = saved(tx, runId);
  const before = cursors.find((one) => one.threadId === cursor.threadId);
  if (!done && JSON.stringify(before) === JSON.stringify(cursor)) return;
  const others = cursors.filter((one) => one.threadId !== cursor.threadId);
  save(tx, runId, done ? others : [...others, cursor], now);
  if ((before?.failed ?? false) !== (!done && cursor.failed)) touchRun(tx, runId);
}

export function readChangeIntakeIssue(reader: SqlReader, runId: string) {
  const failed = saved(reader, runId).find((cursor) => cursor.failed);
  return failed ? { code: "thread_history_unavailable" as const, threadId: failed.threadId } : null;
}

const rootPrefix = (runId: string) => `pipeline:change-root:${JSON.stringify([runId]).slice(0, -1)}`;
const rootKey = (runId: string, threadId: string, requestId: string) =>
  `${rootPrefix(runId)},${JSON.stringify([threadId, requestId]).slice(1)}`;

export const changeRoot = (reader: SqlReader, runId: string, threadId: string, requestId: string) =>
  read(reader, rootKey(runId, threadId, requestId));

export function rememberChangeRoot(tx: Tx, runId: string, threadId: string, requestId: string, root: string, now: number): void {
  putMeta(tx, rootKey(runId, threadId, requestId), root, { now, createdBy: "pipeline" });
  const prefix = rootPrefix(runId);
  tx.run(`DELETE FROM meta WHERE key IN (SELECT key FROM meta WHERE key >= ? AND key < ?
    ORDER BY rowid DESC LIMIT -1 OFFSET 200)`, [`${prefix},`, `${prefix}-`]);
}
