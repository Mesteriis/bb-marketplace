export { parseIntroductionPlan, introductionPlanFormat } from "./introduction-layout.ts";
export { skippedStages } from "../../domain/introduction.ts";
import { openCampaign } from "../../storage/open-campaign.ts";
import { encodeUuidV7 } from "../../domain/ids.ts";
import { INTRODUCTION_BINDING_LOST, INTRODUCTION_PIPELINE, IntroductionStartError, isIntroduction, type IntroductionOptions, type IntroductionRecordInput, type Inventory } from "../../domain/introduction.ts";
import { PLAN_LIMITS, type PlanCard, type PlanParse } from "../../domain/pipeline-plan.ts";
import { inRun } from "../../ports/stage-brief.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { saveIntroductionReport } from "../../storage/introduction-reports.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { introductionBindingId, readIntroductionOptions, saveIntroduction } from "../../storage/pipeline-introduction.ts";
import { cancelProjectMapRefresh, readRefreshWork } from "../../storage/project-map-refresh.ts";
export { readIntroductionInventory, readIntroductionOptions } from "../../storage/pipeline-introduction.ts";
import { checkDefinition } from "./definition.ts";
import { EXISTING_PROJECT_TITLE } from "./builtin-existing-project.ts";
import { withdrawWork } from "./requeue.ts";
import { stopPipelineRun } from "./stop-run.ts";
import { inventoryDocuments } from "./introduction-materials.ts";
import { createRun, patchCard, patchRun, readCard, readPipeline, readRun, readVersion, setRunState, startRun, type Stamp } from "./store.ts";
import type { PipelineCard, WorkStage } from "./types.ts";

export type { IntroductionOptions } from "../../domain/introduction.ts";

interface StartInput {
  readonly projectId: string;
  /** Снимок, который команда уже прочитала из Git, может передаваться вместе с галочками. */
  readonly options: IntroductionOptions & { readonly inventory?: Inventory };
  readonly now: number;
  readonly by: string;
}

function newRunId(tx: Tx, { projectId, now, by }: StartInput): string {
  for (let index = 0; ; index++) {
    const hash = sha256Hex(canonicalJson([INTRODUCTION_PIPELINE, projectId, by, now, index]));
    const bytes = Uint8Array.from({ length: 10 }, (_, at) => Number.parseInt(hash.slice(at * 2, at * 2 + 2), 16));
    const id = encodeUuidV7(now, bytes);
    if (!id.ok) throw new Error(id.error.message);
    if (tx.get("SELECT 1 FROM campaign WHERE id = ?", [id.value]) === undefined) return id.value;
  }
}

/** Вызывается в той же транзакции, что привязка и пожелания владельца. */
export function startIntroduction(tx: Tx, input: StartInput, prepareProfiles: (runId: string) => void): string {
  const { projectId, options, now, by } = input;
  const { inventory } = options;
  if (!options.map && !options.review) throw new IntroductionStartError("introduction_unavailable");
  if (inventory?.commit !== options.commit) throw new IntroductionStartError("introduction_unavailable");
  if (!options.refresh && inventoryDocuments(inventory) === undefined) throw new IntroductionStartError("inventory_too_large");
  const project = tx.get<{ name: string }>("SELECT name FROM project WHERE id = ?", [projectId]);
  const pipeline = readPipeline(tx, INTRODUCTION_PIPELINE);
  const version = pipeline?.state === "active" ? readVersion(tx, pipeline.id, pipeline.head_version) : undefined;
  if (project === undefined || version === undefined || !isIntroduction(version) ||
      !checkDefinition({ stages: version.stages, limits: version.limits }, undefined, INTRODUCTION_PIPELINE).ok) {
    throw new IntroductionStartError("introduction_unavailable");
  }

  const id = newRunId(tx, input);
  const title = [...`${options.refresh ? "Обновление карты" : EXISTING_PROJECT_TITLE}: ${project.name}`].slice(0, PLAN_LIMITS.title).join("");
  openCampaign(tx, { id, project: projectId, title, goal: title, now, by });
  const stamp = { actor: by, now };
  createRun(tx, { campaign_id: id, pipeline_id: INTRODUCTION_PIPELINE, branch: `imperium/${id}` }, stamp);
  saveIntroduction(tx, id, options, now, by);
  if (!startRun(tx, id, stamp)) throw new IntroductionStartError("introduction_unavailable");
  prepareProfiles(id);
  return id;
}

export function holdLostIntroduction(tx: Tx, runId: string, by: Stamp): readonly string[] {
  const run = readRun(tx, runId);
  if (run?.pipeline_id !== INTRODUCTION_PIPELINE || run.state === "stopped" || run.state === "done") return [];
  if (readIntroductionOptions(tx, runId)?.refresh) {
    const attempts = stopPipelineRun(tx, runId, by);
    const project = tx.get<{ id: string | null }>("SELECT project_id AS id FROM campaign WHERE id=?", [runId])?.id;
    if (project != null) cancelProjectMapRefresh(tx, project);
    patchRun(tx, runId, { wait_reason: INTRODUCTION_BINDING_LOST, wait_params: {}, wait_since: by.now }, by);
    return attempts;
  }
  if (run.wait_reason === INTRODUCTION_BINDING_LOST) return [];
  if (run.state !== "waiting_owner" && !setRunState(tx, runId, "waiting_owner", by)) return [];
  patchRun(tx, runId, { wait_reason: INTRODUCTION_BINDING_LOST, wait_params: {}, wait_since: by.now }, by);
  return [];
}

/** Снятие и возврат той же пары могут уместиться между двумя тактами. */
export function loseIntroductionsOnUnbind(tx: Tx, bindingId: string, projectId: string, by: Stamp): void {
  const runs = tx.all<{ id: string }>(`SELECT r.campaign_id AS id FROM pipeline_run r JOIN campaign c ON c.id=r.campaign_id
    WHERE c.project_id=? AND r.pipeline_id=? AND r.state IN ('running','paused','waiting_owner')`, [projectId, INTRODUCTION_PIPELINE]);
  for (const { id } of runs) if (introductionBindingId(tx, id) === bindingId) holdLostIntroduction(tx, id, by);
}

export const partReport = (stageKey: string, partKey: string): string => `docs/imperium/{run}/${stageKey}-${partKey}.json`;

/** Принятая разметка последнего живого круга. */
export function activeIntroductionPlan(reader: SqlReader, runId: string): { round: number; plan: Extract<PlanParse, { ok: true }> } | undefined {
  const refresh = readRefreshWork(reader, runId);
  if (refresh !== undefined) {
    const picked = new Set(refresh.selected);
    const cards: PlanCard[] = [];
    for (const { key, title, paths } of refresh.parts) {
      if (!picked.has(key)) continue;
      const previous = cards.at(-1);
      cards.push({ key, title, paths, what: "", role: null, label: null, after: previous === undefined ? [] : [previous.key], commands: [] });
    }
    return { round: 1, plan: { ok: true, cards } };
  }
  const found = reader.get<{ round: number; plan_round: number | null; phase: string; plan_json: string | null }>(
    `SELECT c.round,c.plan_round,c.plan_json,t.phase FROM pipeline_card c JOIN task t ON t.id = c.task_id
     WHERE c.campaign_id = ? AND c.stage_key = 'ex-split' AND c.kind = 'work' AND t.phase NOT IN ('cancelled','archived')
     ORDER BY c.round DESC LIMIT 1`, [runId],
  );
  if (found?.phase !== "accepted" || found.plan_round !== found.round || found.plan_json === null) return undefined;
  const plan = JSON.parse(found.plan_json) as PlanParse;
  return plan.ok ? { round: found.round, plan } : undefined;
}

/** Отказ сведения относится только к действующей разметке. Задача закрывается тем же путём, что снятая проверка. */
export function abandonReviewMerge(tx: Tx, deps: { now(): number; newId(): string }, card: PipelineCard): void {
  const runId = card.campaign_id;
  if (card.stage_key !== "ex-merge" || readCard(tx, card.task_id)?.round !== card.round || readRun(tx, runId)?.state !== "running") return;
  const task = tx.get<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [card.task_id]);
  if (task === undefined || ["accepted", "archived", "cancelled"].includes(task.phase)) return;
  const planRound = activeIntroductionPlan(tx, runId)?.round;
  if (planRound === undefined || !withdrawWork(tx, deps, card.task_id)) return;
  if (card.wait_reason !== null) {
    patchCard(tx, card.task_id, { wait_reason: null, wait_params: null, wait_since: null }, { actor: "pipeline", now: deps.now() });
  }
  saveIntroductionReport(tx, { taskId: card.task_id, cardRound: card.round, planRound, report: { abandoned: true }, masked: 0 });
}

export const inIntroductionRound = (path: string, round: number): string =>
  round <= 1 ? path : path.replace(/\.json$/, `.${round}.json`);

export function introductionOutput(stage: WorkStage, card: Pick<PipelineCard, "plan_key">, runId: string, round: number): string | undefined {
  const path = stage.produces ?? (stage.kind === "fanout" && card.plan_key !== null ? partReport(stage.key, card.plan_key) : undefined);
  return path === undefined ? undefined : inRun(stage.kind === "plan" ? path : inIntroductionRound(path, round), runId);
}

const WHOLE: PlanCard = {
  key: "whole", title: "Проект целиком", what: "", role: null, label: null, after: [], commands: [],
};

export const introductionCards = (stageKey: string, cards: readonly PlanCard[]): readonly PlanCard[] =>
  stageKey === "ex-review" || stageKey === "ex-recheck" ? [...cards, WHOLE] : cards;

/** Запись результата выполняется в транзакции закрытия. Остановка прерывает запись до её начала. */
export type IntroductionRecord = (tx: Tx, input: IntroductionRecordInput) => void;
