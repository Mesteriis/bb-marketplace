import { putMeta } from "./meta.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const pending = (campaign: string) => "pipeline:merge-until:" + campaign;
const observed = (campaign: string) => "pipeline:merge-observed:" + campaign;
const value = (reader: SqlReader, key: string) => reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;

export function mergeUntil(reader: SqlReader, campaign: string): number | undefined {
  const found = Number(value(reader, pending(campaign)));
  return Number.isSafeInteger(found) && found > 0 ? found : undefined;
}

export function rememberMergeDeadline(tx: Tx, campaign: string, until: number, now: number): void {
  putMeta(tx, pending(campaign), String(until), { now, createdBy: "pipeline" });
}

export function clearMergeDeadline(tx: Tx, campaign: string): void {
  tx.run("DELETE FROM meta WHERE key = ?", [pending(campaign)]);
}

export function noteMergeAfterDecision(tx: Tx, campaign: string, now: number): void {
  putMeta(tx, observed(campaign), "1", { now, createdBy: "pipeline" });
}

export const mergeAfterDecision = (reader: SqlReader, campaign: string): boolean => value(reader, observed(campaign)) === "1";
