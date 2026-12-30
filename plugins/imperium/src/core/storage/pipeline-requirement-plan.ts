import { appliedChanges } from "./applied-pipeline-change.ts";
import { readJson } from "./json-read.ts";
export { readJson } from "./json-read.ts";
import { z } from "zod";
import { type RequirementsRevision } from "../domain/pipeline-requirements.ts";
import { readRequirementsEdition, requirementsVersion } from "./pipeline-requirements.ts";
import type { SqlReader } from "./sql-port.ts";

const Stage = z.object({
  key: z.string(), kind: z.string(), produces: z.string().optional(), roles: z.array(z.object({ role: z.string() })).optional(),
  verify: z.array(z.object({ kind: z.string(), role: z.string().optional() })).optional(),
});
const Body = z.object({ stages: z.array(Stage) });
const Pinned = z.object({
  ok: z.literal(true),
  requirementsRevision: z.object({ taskId: z.string(), round: z.int().positive(), head: z.string(), path: z.string(), fileHash: z.string() }),
  cards: z.array(z.object({ key: z.string(), covers: z.array(z.string()) })),
});


function pinnedRoute(reader: SqlReader, runId: string) {
  const body = reader.get<{ body_json: string }>(
    `SELECT v.body_json FROM pipeline_run r JOIN pipeline_version v ON (r.pipeline_id,r.version) = (v.pipeline_id,v.version)
      WHERE r.campaign_id = ?`, [runId],
  );
  const stages = Body.safeParse(readJson(body?.body_json)).data?.stages ?? [];
  const isAnalyst = (stage: z.output<typeof Stage>) => stage.kind === "agent" && stage.roles?.[0]?.role === "imperium-analyst"
    && /(?:^|\/)requirements\.md$/.test(stage.produces ?? "");
  const analyst = stages.findIndex(isAnalyst);
  if (analyst < 0) return undefined;
  const at = stages.findIndex((stage, index) => index > analyst && stage.kind === "plan" && stages[index + 1]?.kind === "fanout");
  if (at < 0) return undefined;
  return { plan: stages[at]!.key, fanout: stages[at + 1]!, analyst: stages.slice(analyst, at).reverse().find(isAnalyst)!.key, stages };
}

function accepted(reader: SqlReader, runId: string, stage: string) {
  const row = reader.get<{ taskId: string; round: number; head: string | null; phase: string; plan_round: number | null; plan_json: string | null }>(
    `SELECT c.task_id AS taskId,c.round,c.head_commit AS head,t.phase,c.plan_round,c.plan_json
      FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.campaign_id = ? AND c.stage_key = ? AND c.kind = 'work' AND c.plan_key IS NULL
        AND t.phase NOT IN ('cancelled','archived') AND NOT EXISTS (SELECT 1 FROM meta m WHERE m.key = 'pipeline:change-preparation:' || c.task_id) ORDER BY c.round DESC,c.no DESC LIMIT 1`, [runId, stage],
  );
  return row?.phase === "accepted" && row.head !== null ? { ...row, head: row.head } : undefined;
}

function acceptedEdition(reader: SqlReader, runId: string, analyst: string, revision: RequirementsRevision) {
  const current = accepted(reader, runId, analyst);
  if (!current || current.taskId !== revision.taskId || current.round !== revision.round || current.head !== revision.head) return undefined;
  const edition = readRequirementsEdition(reader, runId, revision);
  if (edition?.result.ok && edition.revision.fileHash === revision.fileHash && edition.revision.path === revision.path) return edition.result.items;
}

/** Одна связанная редакция. Пока принятый план не ссылается на принятого аналитика, выводов из него нет. */
export function coveredRequirementPlan(reader: SqlReader, runId: string) {
  if (requirementsVersion(reader, runId) !== 1) return undefined;
  const route = pinnedRoute(reader, runId);
  const row = route && accepted(reader, runId, route.plan);
  if (!route || !row || row.round !== row.plan_round) return undefined;
  const plan = Pinned.safeParse(readJson(row.plan_json)).data;
  if (!plan) return undefined;
  const original = acceptedEdition(reader, runId, route.analyst, plan.requirementsRevision);
  if (!original) return undefined;
  const state = appliedChanges(reader, runId);
  const applied = state.planFor(row);
  const items = state.requirementsFrom(original);
  if (applied === null || items === undefined) return undefined;
  return { items, revision: plan.requirementsRevision, positions: applied?.plan.map(card => ({
    ...card, covers: card.covers ?? [],
  })) ?? plan.cards, stages: route.stages,
    origin: { planTaskId: row.taskId, planRound: row.round, planHead: row.head, fanoutKey: route.fanout.key } };
}

/** Основание нового запроса: текущее принятое состояние, включая работу до появления плана. */
export function changePlanBasis(reader: SqlReader, runId: string) {
  const route = pinnedRoute(reader, runId);
  const analyst = route && accepted(reader, runId, route.analyst);
  const edition = analyst && readRequirementsEdition(reader, runId, analyst);
  const plan = route && accepted(reader, runId, route.plan);
  return {
    requirements: edition?.result.ok === true ? edition.revision : null,
    plan: plan ? { taskId: plan.taskId, round: plan.round, head: plan.head } : null,
  };
}
