import { MAIN_INTENT_PREFIX } from "./main-thread-intents.ts";
import type { OutboxRow } from "./outbox.ts";
import type { SqlReader } from "./sql-port.ts";

export const HAS_LAUNCH_FREEZE = "EXISTS (SELECT 1 FROM meta WHERE key >= 'freeze_new:' AND key < 'freeze_new;')";

/** Подставляются только выражения колонок SQL, без значений из строк. */
export const frozenLaunchScope = (campaign: string, project: string, node: string) =>
  `EXISTS (SELECT 1 FROM meta WHERE key IN ('freeze_new:campaign:' || ${campaign},
    'freeze_new:project:' || ${project}, 'freeze_new:node:' || ${node}))`;

const localNode = "(SELECT value FROM meta WHERE key = 'node_id')";
const payload = "CASE WHEN json_valid(o.payload_json) THEN o.payload_json ELSE '{}' END";
const runId = `json_extract(${payload}, '$.metadata.runId')`;
const dispatchId = `json_extract(${payload}, '$.metadata.dispatchId')`;

/** Предикат для строки outbox с псевдонимом o. Неопознанный пуск при заморозке тоже удерживается. */
export const FROZEN_SPAWN = `CASE WHEN o.kind <> 'thread.spawn' OR NOT ${HAS_LAUNCH_FREEZE} THEN 0
  ELSE coalesce(
    (SELECT ${frozenLaunchScope("c.id", "c.project_id", localNode)}
       FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
       WHERE r.campaign_id = ${runId} AND json_extract(${payload}, '$.metadata.kind') = 'main'
         AND typeof(${runId}) = 'text' AND o.dedupe_key = '${MAIN_INTENT_PREFIX}' || r.campaign_id || ':' || o.id),
    (SELECT EXISTS (SELECT 1 FROM task t WHERE t.id = a.task_id
         AND ${frozenLaunchScope("t.campaign_id", "t.project_id", "a.node_id")})
       FROM remote_dispatch d JOIN execution_attempt a ON a.id = d.attempt_id
       WHERE d.dispatch_id = ${dispatchId} AND typeof(${dispatchId}) = 'text'
         AND o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id),
    1)
  END`;

export function holdFrozenSpawn(reader: SqlReader, row: OutboxRow): boolean {
  if (row.kind !== "thread.spawn") return false;
  const found = reader.get<{ held: number }>(
    `SELECT ${FROZEN_SPAWN} AS held FROM (SELECT ? AS kind, ? AS id, ? AS dedupe_key, ? AS payload_json) o`,
    [row.kind, row.id, row.dedupeKey, JSON.stringify(row.payload ?? null)],
  );
  return found?.held === 1;
}
