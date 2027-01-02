import type { PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { isPendingLaunch } from "../../core/orchestration/dispatch/start-reads.ts";
import { readVersion } from "../../core/orchestration/pipeline/store.ts";
import { ImperiumMetadataFromHostSchema } from "../../core/ports/threads.ts";
import type { LiveBasis } from "../../core/ports/live.ts";
import { requirementBasis } from "../../core/storage/pipeline-requirement-facts.ts";
import { wholeCheckOf } from "../../core/storage/pipeline-whole-check.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { LiveActor, LiveGrant } from "./live-controller.ts";
import { SHA } from "./request-branch-git.ts";

export const LIVE_STEP = -2;
export const liveProvider = (id: string | null | undefined) => id === "claude-code" || id === "codex";

type Row = { attemptId: string; project: string; campaignId: string; round: number;
  pipeline: string; version: number; stage: string; base: string | null; pinned: string | null };
export type ReadLiveAttempt = (reader: SqlReader, attemptId: string) => LiveBasis | undefined;

function fromAttempt(reader: SqlReader, readAttempt: ReadLiveAttempt, node: string, project: string, match: string, args: string[]): LiveGrant | undefined {
  const row = reader.get<Row>(`SELECT a.id AS attemptId,t.project_id AS project,r.campaign_id AS campaignId,c.round,
      r.pipeline_id AS pipeline,r.version,c.stage_key AS stage,a.base_commit AS base,c.head_commit AS pinned
    FROM execution_attempt a JOIN task t ON t.id=a.task_id AND t.current_attempt_id=a.id AND t.current_assignment_id=a.assignment_id
    JOIN assignment s ON s.id=a.assignment_id AND s.task_id=t.id AND s.state IN ('accepted','active')
    JOIN pipeline_card c ON c.task_id=t.id AND c.campaign_id=t.campaign_id
    JOIN pipeline_run r ON r.campaign_id=c.campaign_id AND r.state='running'
    JOIN project_binding b ON b.project_id=t.project_id AND b.node_id=? AND b.bb_project_id=? AND b.state='active' AND b.ref_state='ok'
    WHERE c.kind='verify' AND c.step=? AND t.phase='work' AND t.availability='runnable'
      AND a.execution_state IN ('dispatching','running','awaiting_input') AND a.ref_state='ok' AND ${match}`,
  [node, project, LIVE_STEP, ...args]);
  if (!row) return undefined;
  const at = readAttempt(reader, row.attemptId);
  if (!at || at.attemptId !== row.attemptId || at.campaignId !== row.campaignId || at.round !== row.round) return undefined;
  const stage = readVersion(reader, row.pipeline, row.version)?.stages.find(stage => stage.key === row.stage);
  if (stage?.kind !== "owner") return undefined;
  const proof = wholeCheckOf(reader, row.campaignId);
  if (proof?.outcome !== "pass" || proof.candidateHead !== at.head || proof.basis !== at.basis || at.basis !== requirementBasis(reader, row.campaignId)) return undefined;
  const head = at.head;
  if (!SHA.test(head) || (row.base !== null && row.base !== head) || (row.pinned !== null && row.pinned !== head)) return undefined;
  return { ...at, project: row.project };
}

export function liveAccess(context: TransportsContext, readAttempt: ReadLiveAttempt | undefined, { threadId, projectId }: LiveActor): LiveGrant | undefined {
  if (!readAttempt || context.stopping()) return undefined;
  return context.storage.uow.read(reader => fromAttempt(reader, readAttempt, context.nodeId, projectId,
    "a.thread_node_id=? AND a.thread_id=?", [context.nodeId, threadId]));
}

/** Конфигурация видит метаданные запуска раньше записи треда. Вызов инструмента принимает только записанную попытку. */
export function liveOffered(context: TransportsContext, readAttempt: ReadLiveAttempt, seen: PluginAgentConfigurationContext): LiveGrant | undefined {
  if (context.stopping() || !liveProvider(seen.provider.id)) return undefined;
  const current = liveAccess(context, readAttempt, { threadId: seen.thread.id, projectId: seen.project.id });
  if (current) return current;
  const dispatch = ImperiumMetadataFromHostSchema.parse({ pluginMetadata: seen.pluginMetadata, providerId: seen.provider.id });
  if (dispatch.state !== "dispatch" || seen.origin.pluginId !== context.bb.pluginId) return undefined;
  return context.storage.uow.read(reader => isPendingLaunch(reader, dispatch,
    { id: seen.thread.id, projectId: seen.project.id, providerId: seen.provider.id })
    ? fromAttempt(reader, readAttempt, context.nodeId, seen.project.id, "a.id=? AND a.thread_id IS NULL", [dispatch.value.attemptId]) : undefined);
}
