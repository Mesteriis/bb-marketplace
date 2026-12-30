import { openCampaign } from "../../storage/open-campaign.ts";
export { openCampaign } from "../../storage/open-campaign.ts";
// Операции кампаний: create (P5-09), pause, resume, finish (P3B-04). После `finish` новых назначений нет (R13-11): это проверяет
// `task.assign`. Переходы контракта P5-03 создание получает портом от композиции: `application` не импортирует `planning`.
import { z } from "zod";
import { pauseManualWatch } from "../../storage/reminders.ts";
import type { EntityRef } from "../../storage/hash-chain.ts";
import type { EventActor } from "../../storage/journal.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { reject } from "./codes.ts";
import { campaignPauseFact, checkSameThread, pauseBy, type PauseBy, type PauseDeps } from "./pause.ts";
import { resumeMembers } from "./scope.ts";
import { recompute, saveAvailability } from "./recompute.ts";
import { isClosed, readTask, loadCampaign, parsePayload, pauseOrigin, type CampaignRow, type TaskRow } from "./shared.ts";

// ── create ─────────────────────────────────────────────────────────────────────────────────────

const filled = z.string().refine((value) => value.trim() !== "");
const MAX_TITLE = 200;

/** Тело команды: `contract` — вход черновика P5-03 без `change_request_id` (у первой ревизии запроса на изменение нет). */
export const CAMPAIGN_CREATE_PAYLOAD = z.strictObject({
  title: filled.refine((value) => [...value].length <= MAX_TITLE),
  goal: filled,
  basis: filled,
  contract: z.strictObject({
    purpose: filled, scenarios: z.array(filled).min(1), configurations: z.array(filled), delivery: filled, authority: filled,
    exclusions: z.array(filled), acceptance: z.array(filled).min(1),
  }),
  requirement: z.strictObject({ code: filled, text: filled }),
});

/** Отказы переходов P5-03: команда отдаёт их код без изменения. */
export type ContractRefusal =
  | "invalid_payload" | "campaign_not_found" | "scope_mismatch" | "campaign_completed" | "campaign_state_invalid" | "campaign_paused"
  | "owner_required" | "draft_exists" | "change_request_required" | "immutable_revision" | "requirement_conflict" | "history_invalid";

type Step<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: ContractRefusal };

export interface ContractCaller {
  readonly campaignId: string;
  readonly expectedRev: number;
  readonly now: number;
  readonly actor: EventActor;
  readonly event: {
    readonly id: string;
    readonly originNodeId: string;
    readonly correlationId: string;
    readonly causationId?: string;
    readonly commandId?: string;
  };
}

/** Переходы черновика, требования и принятия над транзакцией команды. */
export interface ContractTransitions {
  readonly draft: (tx: Tx, caller: ContractCaller, ids: { readonly id: string }, input: unknown) => Step<{ readonly revNo: number; readonly campaignRev: number }>;
  readonly addRequirement: (tx: Tx, caller: ContractCaller, ids: { readonly id: string }, input: unknown) => Step<{ readonly campaignRev: number }>;
  readonly accept: (
    tx: Tx, caller: ContractCaller, ids: { readonly decisionId: string; readonly planRevisionId: string }, input: unknown,
  ) => Step<{ readonly campaignRev: number }>;
}

export interface CampaignCreateDeps {
  /** Свой узел: кампания создаётся только в проекте с действующей привязкой на нём. */
  readonly nodeId: string;
  readonly contract: ContractTransitions;
}

/** Отказ любого перехода бросается: вся единица команды откатывается. */
export function passed<T>(step: Step<T>): T {
  return step.ok ? step.value : reject(step.code);
}

/** Проект — только из области команды; задачи и кампании у создания нет. */
function scopedProject(ctx: OperationContext): string {
  const { project, task, campaign } = ctx.envelope.scope;
  if (project === undefined) return reject("scope_required");
  if (task !== undefined || campaign !== undefined) return reject("scope_mismatch");
  return project;
}

function requireBoundProject(ctx: OperationContext, project: string, nodeId: string): void {
  if (ctx.tx.get("SELECT 1 AS x FROM project WHERE id = ?", [project]) === undefined) reject("scope_mismatch");
  const bound = ctx.tx.get("SELECT 1 AS x FROM project_binding WHERE project_id = ? AND node_id = ? AND state = 'active'", [project, nodeId]);
  if (bound === undefined) reject("project_not_bound");
}

/** Что переход контракта берёт из команды: автор строк и события — её субъект. */
export const contractCaller = (ctx: OperationContext, nodeId: string, campaignId: string, expectedRev: number): ContractCaller => ({
  campaignId, expectedRev, now: ctx.now, actor: { kind: ctx.actor.kind, id: ctx.actor.id },
  event: {
    id: ctx.newId(), originNodeId: nodeId, correlationId: ctx.envelope.correlation_id, commandId: ctx.envelope.command_id,
    ...(ctx.envelope.causation_id === undefined ? {} : { causationId: ctx.envelope.causation_id }),
  },
});

/** Первая принятая ревизия заявки, которую открыла эта команда. */
export function acceptInitialCampaignContract(ctx: OperationContext, { nodeId, contract }: CampaignCreateDeps, id: string,
  body: Pick<z.output<typeof CAMPAIGN_CREATE_PAYLOAD>, "contract" | "requirement" | "basis">): {
  readonly entityRefs: readonly EntityRef[]; readonly campaignRev: number;
} {
  const revisionId = ctx.newId();
  const requirementId = ctx.newId();
  const caller = (expectedRev: number) => contractCaller(ctx, nodeId, id, expectedRev);
  const drafted = passed(contract.draft(ctx.tx, caller(1), { id: revisionId }, body.contract));
  const added = passed(contract.addRequirement(ctx.tx, caller(drafted.campaignRev), { id: requirementId }, { draft_id: revisionId, ...body.requirement }));
  const accepted = passed(contract.accept(
    ctx.tx, caller(added.campaignRev), { decisionId: ctx.newId(), planRevisionId: ctx.newId() }, { draft_id: revisionId, basis: body.basis },
  ));
  return { campaignRev: accepted.campaignRev, entityRefs: [
    { type: "campaign", id, rev: accepted.campaignRev },
    { type: "product_contract_revision", id: revisionId, rev: drafted.revNo },
    { type: "requirement", id: requirementId, rev: 1 },
  ] };
}

export function campaignCreate({ nodeId, contract }: CampaignCreateDeps): OperationHandler {
  return (ctx) => {
    if (ctx.envelope.expected_rev !== undefined) reject("invalid_payload", { field: "expected_rev" });
    const body = parsePayload(CAMPAIGN_CREATE_PAYLOAD, ctx);
    const project = scopedProject(ctx);
    requireBoundProject(ctx, project, nodeId);

    const id = ctx.newId();
    openCampaign(ctx.tx, { id, project, title: body.title, goal: body.goal, by: ctx.actor.id, now: ctx.now });
    const { entityRefs, campaignRev } = acceptInitialCampaignContract(ctx, { nodeId, contract }, id, body);
    return { entityRefs, newRev: campaignRev, payload: { project_id: project } };
  };
}

// ── pause, resume, finish ──────────────────────────────────────────────────────────────────────

function moveCampaign(ctx: OperationContext, campaign: CampaignRow, to: string, payload: Record<string, unknown>) {
  ctx.tx.updateByRev({ table: "campaign", key: { column: "id", value: campaign.id }, rev: campaign.rev, set: { state: to, updated_at: ctx.now } });
  return { entityRefs: [{ type: "campaign", id: campaign.id, rev: campaign.rev + 1 }], newRev: campaign.rev + 1, payload: { from: campaign.state, to, ...payload } };
}

const requireState = (campaign: CampaignRow, allowed: readonly string[]): void => {
  if (!allowed.includes(campaign.state)) reject("campaign_state_invalid", { state: campaign.state });
};

/** Владелец подписывает стоящую непроверенную паузу, как `pauseRule` у задачи (D322 б). Недоказанный источник не повышается. */
const signsStanding = (ctx: OperationContext, campaign: CampaignRow, by: PauseBy): boolean =>
  by === "owner_signed" && campaignPauseFact(ctx.tx, campaign.id)?.by === "unverified";

export function campaignPause(): OperationHandler {
  return (ctx) => {
    const campaign = loadCampaign(ctx);
    ctx.checkRev(campaign.rev);
    const by = pauseBy(ctx);
    if (!signsStanding(ctx, campaign, by)) requireState(campaign, ["active"]);
    pauseManualWatch(ctx.tx, "campaign", campaign.id, ctx.now);
    return moveCampaign(ctx, campaign, "paused", { pause_by: by, claimed_thread: ctx.actor.thread_ref ?? null });
  };
}

// T1176: запускать закрытую задачу нечего, пауза кампании её не затрагивает.
/** Задачи, доступность которых пересчитывает снятие паузы кампании. Область при этом доказывается по всем задачам. */
const affected = (task: TaskRow) => task.availability !== "paused" && !isClosed(task.phase);

export function campaignResume(deps: PauseDeps): OperationHandler {
  return (ctx) => {
    const members = resumeMembers(ctx);
    const campaign = loadCampaign(ctx);
    ctx.checkRev(campaign.rev);
    requireState(campaign, ["paused"]);
    checkSameThread(ctx, pauseOrigin(ctx.tx, "campaign", campaign.id));
    const load = deps.resumeFacts ?? reject("pause_origin_missing");
    const result = moveCampaign(ctx, campaign, "active", {});
    for (const id of members) {
      const task = readTask(ctx.tx, id) ?? reject("scope_mismatch");
      if (!affected(task)) continue;
      const next = recompute(ctx, task, load);
      if (next.block_reason !== task.block_reason) result.entityRefs.push(saveAvailability(ctx, task, next));
    }
    return result;
  };
}

export function campaignFinish(): OperationHandler {
  return (ctx) => {
    const campaign = loadCampaign(ctx);
    ctx.checkRev(campaign.rev);
    requireState(campaign, ["active", "paused"]);
    return moveCampaign(ctx, campaign, "completed", {});
  };
}
