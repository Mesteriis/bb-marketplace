import { DEFAULT_CHANGE_BUDGET, ScopePaths, withCurrentDefaultProtection, type ChangeBudget, type ScopeFile } from "../../domain/card-scope.ts";
import type { PlanParse } from "../../domain/pipeline-plan.ts";
import { assessScope, scopeFileLabel } from "../../domain/card-scope-assessment.ts";
import { appliedPlan } from "../../storage/applied-pipeline-change.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import { grantScopePaths, readScopeState, requestedScopePaths, saveScopeState, scopeGrants, type ScopeState } from "../../storage/pipeline-card-scope.ts";
import { readPlanWorkOrigin } from "../../storage/pipeline-requirement-snapshot.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { isResearch } from "./research.ts";
import { patchCard, readCard, readCards } from "./store.ts";
import type { RunStamp } from "../../ports/pipeline-runs.ts";
import type { PipelineCard, PipelineVersion, WorkStage } from "./types.ts";

export function workBudget(version: PipelineVersion, stage: WorkStage): ChangeBudget | undefined {
  if (stage.changeBudget) return withCurrentDefaultProtection(stage.changeBudget);
  return isResearch(version) ? undefined : DEFAULT_CHANGE_BUDGET;
}

function planPaths(reader: SqlReader, runId: string, key: string, plan: PipelineCard): readonly string[] | undefined {
  const applied = appliedPlan(reader, runId, { taskId: plan.task_id, round: plan.round, head: plan.head_commit });
  if (applied !== undefined) return ScopePaths.safeParse(applied?.plan.find((one) => one.key === key)?.paths).data;
  const parsed = plan.plan as PlanParse | null;
  return parsed?.ok ? ScopePaths.safeParse(parsed.cards.find((one) => one.key === key)?.paths).data : undefined;
}

export function expectedPaths(reader: SqlReader, card: PipelineCard, version: PipelineVersion): readonly string[] | undefined {
  const task = card.kind === "conflict" ? readCard(reader, card.subject_task_id ?? "") : card;
  if (!task || task.plan_key === null) return undefined;
  const origin = readPlanWorkOrigin(reader, task.task_id);
  if (origin) {
    const plan = readCard(reader, origin.planTaskId);
    return plan ? planPaths(reader, task.campaign_id, origin.planKey, plan) : undefined;
  }
  const stage = version.stages.findIndex(({ key }) => key === task.stage_key);
  const planStage = version.stages[stage - 1];
  if (planStage?.kind !== "plan") return undefined;
  const plan = readCards(reader, task.campaign_id).filter((row) => row.stage_key === planStage.key && row.plan_round === row.round)
    .sort((a, b) => b.round - a.round)[0];
  return plan ? planPaths(reader, task.campaign_id, task.plan_key, plan) : undefined;
}

const show = (items: readonly string[]) => items.map((path) => JSON.stringify(path)).join(", ");

export function scopePathsData(reader: SqlReader, card: PipelineCard, version: PipelineVersion, stage: WorkStage): string | undefined {
  if (!workBudget(version, stage) || card.kind === "verify") return undefined;
  const paths = expectedPaths(reader, card, version);
  return paths?.length ? `Ожидаемые места правок: ${show(paths)}.` : undefined;
}

export function scopeRules(card: PipelineCard, version: PipelineVersion, stage: WorkStage): string[] {
  const budget = workBudget(version, stage);
  if (!budget || card.kind === "verify") return [];
  return [
    `Замечание при превышении ${budget.maxFiles} файлов или ${budget.maxLines} строк без учёта строк тестов.`,
    ...(budget.protectedPaths.length ? [`Не правь без разрешения владельца защищённые пути: ${show(budget.protectedPaths)}. Настройки конвейера действуют для новых заявок.`] : []),
  ];
}

function noticeText(files: readonly ScopeFile[], result: ReturnType<typeof assessScope>, budget: ChangeBudget): string {
  const labels = files.map(scopeFileLabel);
  return [
    `Объём правки: ${result.files} файлов (предел ${budget.maxFiles}), ${result.lines} строк (предел ${budget.maxLines}), строк тестов ${result.testLines}.`,
    ...(result.outside.length ? [`Вне ожидаемых мест: ${result.outside.map((path) => JSON.stringify(path)).join(", ")}.`] : []),
    `Файлы сдачи: ${labels.map((path) => JSON.stringify(path)).join(", ")}.`,
  ].join("\n");
}

export function recordScope(tx: Tx, card: PipelineCard, basis: string, files: readonly ScopeFile[], budget: ChangeBudget,
  paths: readonly string[] | undefined, now: number): ScopeState {
  const result = assessScope(files, budget, paths, card.campaign_id, scopeGrants(tx, card.campaign_id));
  const over = result.over.files || result.over.lines;
  const previous = readScopeState(tx, card.task_id);
  const fingerprint = !over && !result.outside.length ? null : sha256Hex(JSON.stringify([result.over, result.outside,
    over ? files.map(({ path, previous }) => JSON.stringify([path, previous])).sort() : []]));
  const show = fingerprint !== null && (previous?.fingerprint !== fingerprint || (previous.round === card.round && previous.note !== null));
  const rendered = show ? noticeText(files, result, budget) : null;
  const clean = cleanerOf(tx);
  const blocked = displayProtected(tx, result.protected);
  const state: ScopeState = {
    basis, fingerprint, round: card.round, note: rendered === null ? null : clean?.text(rendered) ?? rendered,
    ...blocked,
  };
  saveScopeState(tx, card.task_id, state, now);
  return state;
}

export function displayProtected(reader: SqlReader, paths: readonly string[]) {
  const clean = cleanerOf(reader);
  const display = paths.map((path) => clean?.text(path) ?? path);
  const visible = display.every((path, i) => path === paths[i]);
  const protectedPaths = JSON.stringify(paths);
  const files = show(paths);
  const params = clean?.record({ protectedPaths, files });
  return { protected: display, grantable: visible && (params === undefined ||
    (params.protectedPaths === protectedPaths && params.files === files)) };
}

export function protectedWaitParams(head: string, blocked: Pick<ScopeState, "protected" | "grantable">) {
  return {
    files: show(blocked.protected),
    note: "Настройки конвейера действуют для новых заявок.",
    protectedHead: head,
    ...(blocked.grantable ? { protectedPaths: JSON.stringify(blocked.protected) } : {}),
  };
}

interface ProtectedWait {
  readonly task_id: string;
  readonly head_commit: string;
  readonly wait_params_json: string;
}

/** Допуск заявки сразу обновляет показанные вопросы и оставляет сданные коммиты для нового прохода Git. */
export function allowProtectedPaths(tx: Tx, campaign: string, paths: readonly string[], by: RunStamp): void {
  const allowed = new Set(grantScopePaths(tx, campaign, paths, by.now));
  const waits = tx.all<ProtectedWait>(`SELECT c.task_id, c.head_commit, c.wait_params_json
    FROM pipeline_card c JOIN task t ON t.id = c.task_id
    WHERE c.campaign_id = ? AND c.wait_reason = 'protected_paths' AND c.round = c.asked_round
      AND c.head_commit IS NOT NULL AND t.phase = 'review'`, [campaign]);
  for (const wait of waits) narrowProtectedWait(tx, wait, allowed, by);
}

function narrowProtectedWait(tx: Tx, wait: ProtectedWait, allowed: ReadonlySet<string>, by: RunStamp): void {
  const params = JSON.parse(wait.wait_params_json) as Record<string, unknown>;
  const paths = requestedScopePaths(params, wait.head_commit);
  if (!paths) return;
  const left = paths.filter((path) => !allowed.has(path));
  if (left.length === paths.length) return;
  patchCard(tx, wait.task_id, left.length === 0
    ? { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }
    : { wait_params: protectedWaitParams(wait.head_commit, displayProtected(tx, left)) }, by);
}
