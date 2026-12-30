import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { metaDelete, metaGet, metaSet } from "../dispatch/meta-marks.ts";

const prefix = (kind: "card" | "run", id: string) => `pipeline:check-starts:${kind}:${id}:`;
const BOOT = "pipeline:check-boot";
type Started = [head: string, count: number, campaign?: string, boot?: string, commandKey?: string];
export const cardCheckStarts = (taskId: string, round: number, step: number) => `${prefix("card", taskId)}${round}:${step}`;
export const wholeCheckStarts = (runId: string) => prefix("run", runId);

function started(reader: SqlReader, key: string): Started | undefined {
  const saved = metaGet(reader, key);
  return saved === undefined ? undefined : JSON.parse(saved) as Started;
}

const bootOf = (reader: SqlReader) => metaGet(reader, BOOT) ?? "local";
const starts = (reader: SqlReader, key: string, head: string) => {
  const saved = started(reader, key);
  return saved?.[0] === head ? saved[1] : 0;
};

export const interruptedTooOften = (reader: SqlReader, key: string, head: string) => starts(reader, key, head) >= 3;
export const activeCheckStart = (reader: SqlReader, key: string): boolean => started(reader, key)?.[3] === bootOf(reader);

export function recordCheckBoot(tx: Tx, boot: string, now: number): void {
  metaSet(tx, BOOT, boot, now, "pipeline");
}

export function recordCheckStart(tx: Tx, key: string, head: string, now: number, campaign: string, commandKey?: string): void {
  metaSet(tx, key, JSON.stringify([head, starts(tx, key, head) + 1, campaign, bootOf(tx), commandKey]), now, "pipeline");
}

/** При штатном окончании или отмене текущий пуск не засчитывается как обрыв. */
export function finishCheckStart(tx: Tx, key: string, now: number, cancelled = false): void {
  const saved = started(tx, key);
  if (!saved || saved[3] !== bootOf(tx)) return;
  const [head, count, , , commandKey] = saved;
  if (cancelled && commandKey) metaDelete(tx, commandKey);
  if (count === 1) metaDelete(tx, key);
  else metaSet(tx, key, JSON.stringify([head, count - 1]), now, "pipeline");
}

export function cancelCheckStarts(tx: Tx, now: number, campaign?: string, boot = bootOf(tx)): void {
  if (boot !== bootOf(tx)) return;
  const rows = tx.all<{ key: string }>(`SELECT key FROM meta WHERE key GLOB 'pipeline:check-starts:*'
    AND json_extract(value, '$[3]') = ? AND (? IS NULL OR json_extract(value, '$[2]') = ?)`, [boot, campaign ?? null, campaign ?? null]);
  for (const { key } of rows) finishCheckStart(tx, key, now, true);
}

export function clearCheckStarts(tx: Tx, runId: string, taskId?: string): void {
  if (taskId === undefined) return metaDelete(tx, wholeCheckStarts(runId));
  const path = prefix("card", taskId);
  tx.run("DELETE FROM meta WHERE substr(key,1,length(?)) = ?", [path, path]);
}
