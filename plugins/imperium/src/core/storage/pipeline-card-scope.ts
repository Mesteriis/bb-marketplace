import { z } from "zod";
import { cleanerOf } from "./sanitizer.ts";
import { putMeta } from "./meta.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const grantsKey = (runId: string) => `pipeline:scope-grants:${runId}`;
const stateKey = (taskId: string) => `pipeline:card-scope:${taskId}`;

export interface ScopeState {
  readonly round: number;
  readonly basis: string;
  readonly fingerprint: string | null;
  readonly note: string | null;
  readonly protected: readonly string[];
  readonly grantable: boolean;
}

function decode(value: string | undefined): ScopeState | undefined {
  if (value === undefined) return undefined;
  try { return JSON.parse(value) as ScopeState; } catch { return undefined; }
}

export function readScopeState(reader: SqlReader, taskId: string): ScopeState | undefined {
  return decode(reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [stateKey(taskId)])?.value);
}

export function scopeNotes(reader: SqlReader, cards: readonly { task_id: string; round: number }[]): ReadonlyMap<string, string> {
  const keys = new Map(cards.map(({ task_id, round }) => [stateKey(task_id), { task_id, round }]));
  if (!keys.size) return new Map();
  const rows = reader.all<{ key: string; value: string }>(
    "SELECT key, value FROM meta WHERE key IN (SELECT value FROM json_each(?))", [JSON.stringify([...keys.keys()])],
  );
  return new Map(rows.flatMap(({ key, value }) => {
    const state = decode(value);
    const card = keys.get(key);
    return card && state?.round === card.round && state.note ? [[card.task_id, state.note] as const] : [];
  }));
}

export function saveScopeState(tx: Tx, taskId: string, state: ScopeState, now: number): void {
  putMeta(tx, stateKey(taskId), JSON.stringify(state), { now, createdBy: "pipeline" });
}

export function checkedScope(reader: SqlReader, taskId: string, basis: string): ScopeState | undefined {
  const state = readScopeState(reader, taskId);
  return state?.basis === basis ? state : undefined;
}

export function scopeNote(reader: SqlReader, taskId: string, round: number): string | undefined {
  const state = readScopeState(reader, taskId);
  return state?.round === round ? state.note ?? undefined : undefined;
}

export function scopeGrants(reader: SqlReader, runId: string): readonly string[] {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [grantsKey(runId)]);
  return row === undefined ? [] : JSON.parse(row.value) as string[];
}

const PathList = z.array(z.string()).min(1);

export function requestedScopePaths(params: Readonly<Record<string, unknown>>, head: string): readonly string[] | undefined {
  const { protectedHead, protectedPaths } = params;
  if (protectedHead !== head || typeof protectedPaths !== "string") return undefined;
  try { return PathList.safeParse(JSON.parse(protectedPaths)).data; } catch { return undefined; }
}

export function grantScopePaths(tx: Tx, runId: string, paths: readonly string[], now: number): readonly string[] {
  cleanerOf(tx)?.guard(paths);
  const all = [...new Set([...scopeGrants(tx, runId), ...paths])].sort();
  putMeta(tx, grantsKey(runId), JSON.stringify(all), { now, createdBy: "pipeline" });
  return all;
}
