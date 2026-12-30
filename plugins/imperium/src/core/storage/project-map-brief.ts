import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

type CardBrief = {
  readonly round: number; readonly text: string | null; readonly blocks?: readonly string[];
  readonly checkedBinding?: string;
};
type Check = { readonly status: "pending" | "checked" | "unchecked"; readonly until: number; readonly commit: string; readonly bindingId: string | null; readonly sourceKey: string | null };

const briefKey = (taskId: string) => `pipeline:map-brief:${taskId}`;
const checkKey = (runId: string) => `pipeline:map-check:${runId}`;
export const MAP_CHECK_MS = 8_000;

function saved<T>(reader: SqlReader, key: string): T | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [key]);
  return row === undefined ? undefined : JSON.parse(row.value) as T;
}

function put(tx: Tx, key: string, document: unknown, now: number): void {
  tx.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,'pipeline')
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`, [key, JSON.stringify(document), now, now]);
}

/** Читает признаки одним запросом, включая случай без карты и без прежней справки. */
export function mapBriefSource(reader: SqlReader, projectId: string, taskId: string, round: number) {
  const row = reader.get<{ snapshot: string | null; hasMap: number }>(`SELECT
    (SELECT value FROM meta WHERE key=?) AS snapshot,
    EXISTS (SELECT 1 FROM project_map WHERE project_id=?) AS hasMap`, [briefKey(taskId), projectId]);
  const pinned = row?.snapshot == null ? undefined : JSON.parse(row.snapshot) as CardBrief;
  return { hasMap: row?.hasMap === 1, pinned: pinned?.round === round ? pinned : undefined };
}

export function saveCardMapBrief(tx: Tx, taskId: string, value: CardBrief, now: number): void {
  put(tx, briefKey(taskId), value, now);
}

export const projectMapCheck = (reader: SqlReader, runId: string): Check | undefined => saved(reader, checkKey(runId));

export function waitForProjectMapCheck(tx: Tx, runId: string, now: number): void {
  const map = tx.get<{ commit: string; bindingId: string | null; sourceKey: string | null }>(`SELECT m.commit_sha AS "commit",m.binding_id AS bindingId,m.source_key AS sourceKey
    FROM campaign c JOIN project_map m ON m.project_id=c.project_id WHERE c.id=?`, [runId]);
  if (map === undefined) return;
  put(tx, checkKey(runId), { status: "pending", until: now + MAP_CHECK_MS, ...map } satisfies Check, now);
}

export function finishProjectMapCheck(tx: Tx, runId: string, checked: boolean, now: number): boolean {
  const previous = projectMapCheck(tx, runId);
  if (previous?.status !== "pending") return false;
  put(tx, checkKey(runId), { ...previous, status: checked ? "checked" : "unchecked" } satisfies Check, now);
  return true;
}
