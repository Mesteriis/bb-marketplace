// Заморозка новых назначений (P3D-05) и её сторож перед созданием треда (P3D-05b): намерение, поставленное до заморозки,
// после неё не уходит. Что писать о запуске, решает `withdraw.ts`: хост мог уже вызываться.
import type { FreezeScope } from "../../ports/stop.ts";
import { putMeta } from "../../storage/meta.ts";
import { frozenLaunchScope, HAS_LAUNCH_FREEZE } from "../../storage/frozen-launch.ts";
import { mainIntentPrefix } from "../../storage/main-thread-intents.ts";
import { cancelInTx, readQueue } from "../../storage/outbox.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { StopDeps } from "./request-stop.ts";
import { launchOf, unsent, withdraw } from "./withdraw.ts";

export type { FreezeScope };
export { holdFrozenSpawn } from "../../storage/frozen-launch.ts";

export const freezeKey = (scope: FreezeScope): string => `freeze_new:${scope.kind}:${scope.id}`;

export function freezeNew(tx: Tx, scope: FreezeScope, now: number) {
  putMeta(tx, freezeKey(scope), "1", { now, createdBy: "orchestration" });
  return { outcome: "confirmed" } as const;
}

/** Заморожена кампания или проект задачи либо целевой узел. */
export const isFrozen = (reader: SqlReader, taskId: string, nodeId: string): boolean =>
  reader.get(`SELECT 1 FROM task t WHERE ${frozenLaunchScope("t.campaign_id", "t.project_id", "?")}
    AND t.id=? LIMIT 1`, [nodeId, taskId]) !== undefined;

/** После проверки области, в той же единице работы, что и запись назначения. */
export function assign<T>(reader: SqlReader, taskId: string, nodeId: string, submit: () => T) {
  return isFrozen(reader, taskId, nodeId) ? { status: "rejected", code: "frozen" } as const : submit();
}

type Queued = ReturnType<typeof readQueue>["pending"][number];

const anyFreeze = (reader: SqlReader): boolean => reader.get(`SELECT 1 WHERE ${HAS_LAUNCH_FREEZE}`) !== undefined;

/** Запуск строки очереди и его область. `undefined` — область не определяется: тело, ключ и реестр не сходятся. */
function areaOf(tx: SqlReader, row: Queued) {
  const dispatchId = (row.payload as { metadata?: { dispatchId?: unknown } } | null)?.metadata?.dispatchId;
  if (typeof dispatchId !== "string" || row.dedupeKey !== `dispatch:spawn:${dispatchId}`) return;
  const launch = launchOf(tx, dispatchId);
  const area = launch && tx.get<{ task_id: string; node_id: string }>("SELECT task_id, node_id FROM execution_attempt WHERE id = ?", [launch.cur.attempt_id]);
  return area && { launch, area };
}

/** У главного треда нет задачи: область подтверждает заявка и ключ её намерения. */
function mainFrozen(reader: SqlReader, row: Queued): boolean | undefined {
  const metadata = (row.payload as { metadata?: { kind?: unknown; runId?: unknown } } | null)?.metadata;
  if (metadata?.kind !== "main" || typeof metadata.runId !== "string") return undefined;
  if (row.dedupeKey !== `${mainIntentPrefix(metadata.runId)}${row.id}`) return undefined;
  const found = reader.get<{ frozen: number }>(
    `SELECT ${frozenLaunchScope("c.id", "c.project_id", "(SELECT value FROM meta WHERE key = 'node_id')")} AS frozen
     FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id WHERE r.campaign_id = ?`, [metadata.runId],
  );
  return found === undefined ? undefined : found.frozen === 1;
}

/** Уже выданный прежде запуск остаётся предметом сверки. Первый вызов дождётся снятия заморозки. */
function refuseSpawn(tx: Tx, deps: StopDeps, row: Queued): void {
  if (mainFrozen(tx, row) !== undefined) return;
  const found = areaOf(tx, row);
  if (!found) return void cancelInTx(tx, row.id, { now: deps.clock.now(), error: "frozen_scope_unknown" });
  if (!unsent(found.launch) && isFrozen(tx, found.area.task_id, found.area.node_id)) withdraw(tx, deps, found.launch, "frozen");
}

/** Перед выдачей: ждущие запуски замороженных областей не выдаются; область не определяется — тоже, пока есть заморозка. */
export function refuseFrozenSpawns(tx: Tx, deps: StopDeps): void {
  if (!anyFreeze(tx)) return;
  for (const row of readQueue(tx).pending) if (row.kind === "thread.spawn") refuseSpawn(tx, deps, row);
}
