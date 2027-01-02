import { effectiveRequirements, changeRevisionFile } from "../../storage/applied-pipeline-change.ts";
import { coveredRequirementPlan } from "../../storage/pipeline-requirement-plan.ts";
import { readPlanWorkOrigin } from "../../storage/pipeline-requirement-snapshot.ts";
import { readRequirementsEdition, requirementsVersion } from "../../storage/pipeline-requirements.ts";
import type { ReadTestRequirements } from "../../ports/test-requirements.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { requirementsRoute } from "./requirements.ts";
import { matchesPlanOrigin, type RequirementsRevision } from "../../domain/pipeline-requirements.ts";
import { readCard, readRun, readVersion } from "./store.ts";
import type { PipelineCard, PipelineVersion } from "./types.ts";

export function activeRequirementsRoute(reader: SqlReader, runId: string, version: PipelineVersion) {
  return requirementsVersion(reader, runId) === 1 ? requirementsRoute(version) : undefined;
}

export function requirementsEditionOf(reader: SqlReader, card: Pick<PipelineCard, "task_id" | "campaign_id" | "round" | "head_commit">) {
  return card.head_commit === null ? undefined : readRequirementsEdition(reader, card.campaign_id, {
    taskId: card.task_id, round: card.round, head: card.head_commit,
  });
}

function routeOf(reader: SqlReader, runId: string) {
  const run = readRun(reader, runId);
  const version = run?.version == null ? undefined : readVersion(reader, run.pipeline_id, run.version);
  return version && activeRequirementsRoute(reader, runId, version);
}

function acceptedWork(reader: SqlReader, runId: string, stage: string) {
  const row = reader.get<{ taskId: string; round: number; head: string | null; phase: string }>(
    `SELECT c.task_id AS taskId,c.round,c.head_commit AS head,t.phase FROM pipeline_card c JOIN task t ON t.id = c.task_id
      WHERE c.campaign_id = ? AND c.stage_key = ? AND c.kind = 'work' AND COALESCE(c.plan_key,'') NOT LIKE 'change:%'
      AND t.phase NOT IN ('cancelled','archived') AND NOT EXISTS (SELECT 1 FROM meta m WHERE m.key = 'pipeline:change-preparation:' || c.task_id)
      ORDER BY c.round DESC,c.no DESC LIMIT 1`, [runId, stage],
  );
  return row?.phase === "accepted" && row.head !== null ? { ...row, head: row.head } : undefined;
}

/** Принятая редакция в отмеченной заявке. */
export function readAcceptedRequirements(reader: SqlReader, runId: string) {
  const route = routeOf(reader, runId);
  const source = route && acceptedWork(reader, runId, route.analyst.key);
  const edition = source && readRequirementsEdition(reader, runId, source);
  if (!edition?.result.ok) return undefined;
  const items = effectiveRequirements(reader, runId, edition.result.items);
  if (!items) return undefined;
  const revision = items.some(item => item.level !== undefined) ? { ...edition.revision, hasLevels: true as const } : edition.revision;
  return { revision, items };
}

export function sameRequirements(a: RequirementsRevision | undefined, b: RequirementsRevision | undefined): boolean {
  return !!a && !!b && a.taskId === b.taskId && a.round === b.round && a.head === b.head && a.path === b.path && a.fileHash === b.fileHash;
}

/** Покрытие текущей работы по принятому плану, закреплённому на той же редакции требований. */
export function readAcceptedPlanCoverage(reader: SqlReader, runId: string, taskId: string) {
  const plan = coveredRequirementPlan(reader, runId);
  const work = readCard(reader, taskId);
  if (!plan || work?.campaign_id !== runId || work.stage_key !== plan.origin.fanoutKey || work.kind !== "work") return undefined;
  if (!matchesPlanOrigin(readPlanWorkOrigin(reader, taskId), plan.origin, work.plan_key)) return undefined;
  const covers = plan.positions.find((card) => card.key === work.plan_key)?.covers;
  if (!covers) return undefined;
  const related = plan.positions.filter(({ key }) => key !== work.plan_key).flatMap(({ key, covers: shared }) =>
    shared.filter((id) => covers.includes(id)).map((id) => ({ id, key })));
  const { planTaskId, planRound, planHead } = plan.origin;
  const levels = plan.items.flatMap(({ id, level }) => level && covers.includes(id) ? [{ id, level }] : []);
  return { requirements: plan.revision, covers, related, ...(levels.length ? { levels } : {}), planTaskId, planRound, planHead };
}

/** Только принятые и влитые предшественники вошли в основание по зависимости плана. */
function mergedPredecessors(reader: SqlReader, taskId: string): ReadonlySet<string> {
  const rows = reader.all<{ key: string; task: string }>(
    `WITH RECURSIVE own AS (SELECT task_id, campaign_id, stage_key FROM pipeline_card WHERE task_id = ?),
     needed(id) AS (
       SELECT task_id FROM own
       UNION SELECT c.task_id FROM needed n JOIN task_dependency d ON d.task_id = n.id
         JOIN pipeline_card c ON c.task_id = d.depends_on_task_id JOIN own
         ON c.campaign_id = own.campaign_id AND c.stage_key = own.stage_key WHERE c.kind = 'work'
     )
     SELECT c.plan_key AS key, c.task_id AS task FROM needed n JOIN pipeline_card c ON c.task_id = n.id JOIN task t ON t.id = c.task_id
     WHERE c.task_id <> ? AND c.plan_key IS NOT NULL AND t.phase = 'accepted'
       AND CASE WHEN json_valid(c.merge_json) THEN
         json_extract(c.merge_json, '$.outcome') = 'merged' AND json_extract(c.merge_json, '$.round') = c.round
       END`, [taskId, taskId],
  );
  const own = readPlanWorkOrigin(reader, taskId);
  return new Set(own ? rows.filter(({ task, key }) => matchesPlanOrigin(readPlanWorkOrigin(reader, task), own, key)).map(({ key }) => key) : []);
}

/** Порт T2, который узнаёт номера по связи работы с принятым планом и редакцией аналитика. */
export const readTesterRequirements: ReadTestRequirements<SqlReader> = (reader, taskId) => {
  const row = reader.get<{ runId: string }>("SELECT campaign_id AS runId FROM pipeline_card WHERE task_id = ?", [taskId]);
  const coverage = row && readAcceptedPlanCoverage(reader, row.runId, taskId);
  if (!coverage) return undefined;
  const { requirements, covers, related, levels, planTaskId, planRound, planHead } = coverage;
  const merged = related.length === 0 ? undefined : mergedPredecessors(reader, taskId);
  return {
    plan: { taskId: planTaskId, round: planRound, head: planHead }, path: changeRevisionFile(reader, row.runId)?.path ?? requirements.path, covers,
    related: related.map(({ id, key }) => ({ id, key, included: merged?.has(key) === true })),
    ...(levels?.length ? { levels } : {}),
  };
};
