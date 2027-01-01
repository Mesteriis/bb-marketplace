import { SCHEME_PIPELINE } from "../../domain/project-scheme.ts";
import { activeRequestBinding } from "../../storage/pipeline-introduction.ts";
import { INTRODUCTION_BINDING_LOST, INTRODUCTION_PIPELINE, isIntroduction } from "../../domain/introduction.ts";
import { retireDamagedChoices } from "../../storage/change-alternatives.ts";
import { pendingChangeRevision, hasOpenProposal, damagedChange } from "../../storage/applied-pipeline-change.ts";
// К8 (T1575, contract.md «Команды»): заявка — кампания с записью прогона. Создание, отдача в работу, пауза, продолжение,
// остановка. Пуски держит состояние заявки: шаг конвейера вне `running` ничего не пускает.
// Записи прогона — за портом `ports/pipeline-runs.ts`.
import { isReviewIdea } from "../../storage/review-ideas.ts";
import { recordSchemeConflictIdeas } from "../scheme-conflict-ideas.ts";
import { wasReplacedOffer } from "../../storage/pipeline-whole-check.ts";
import { requirementsVersion } from "../../storage/pipeline-requirements.ts";
import { z } from "zod";
import { readBasis } from "../subject.ts";
import type { ModelCatalog } from "../../ports/roster.ts";
import type { RoleBody } from "../view/pipeline-facts.ts";
import type { PipelineRunsPort, RunAuthor, RunState, RunStamp } from "../../ports/pipeline-runs.ts";
import type { StopRules } from "../../ports/stop.ts";
import { OperationError, operationError } from "../errors.ts";
import type { Settled } from "./pipeline-accept.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { OperationContext, OperationHandler, OperationOutcome } from "../registry.ts";
import { campaignCreate, contractCaller, passed, type CampaignCreateDeps } from "./campaign.ts";
import { reject, rejectTemporary } from "./codes.ts";
import { actionOf } from "./operation-actions.ts";
import { CONTROL_STAGE_ERRORS, returnToStage } from "./pipeline-control.ts";
import type { OperationDef } from "./register.ts";
import { proveScope, type TargetContext } from "./scope.ts";
import { chooseProject, type ChoiceObservation } from "./pipeline-choice.ts";
import { ideaOperations } from "./pipeline-idea.ts";
import { parsePayload, readCampaign } from "./shared.ts";
import { commandStop } from "./stop.ts";
import { bindIdeasProject } from "../projects/project-ops.ts";
import { ideasPipelines, isIdeasProject, pinnedIdeasPipeline } from "../projects/ideas.ts";
import { refusalParams, type RepoFacts, type RepoRefusal } from "../projects/repo-facts.ts";
import type { CloseCommandCriteria, TaskOperationDeps } from "./task.ts";

export interface PipelineRunDeps extends CampaignCreateDeps {
  readonly runs: PipelineRunsPort<Tx>;
  readonly choice?: ((commandId: string) => ChoiceObservation | undefined) | undefined;
  readonly ideasFacts?: ((commandId: string) => RepoFacts | undefined) | undefined;
  /** Публикует недостающие профили версии заявки (стык 12); `null` — все есть, пара — профиль сделать нельзя. */
  readonly profiles: (ctx: OperationContext, campaignId: string, resume?: boolean) => { readonly role: string; readonly model: { readonly model_id: string } } | null;
  /** Автор из git владельца, прочитанный до команды; `undefined` — не прочитан. */
  readonly author: (commandId: string) => { readonly value: RunAuthor } | RepoRefusal | undefined;
  /** Исход слияния, начатого для этой команды «влить»; `undefined` — слияния не было. */
  readonly observed?: ((commandId: string) => Settled | undefined) | undefined;
  readonly rules: StopRules<Tx>;
  readonly modelRetry?: {
    catalog(): ModelCatalog | undefined;
    profile(ctx: OperationContext, pair: RoleBody, hostId: string): string | undefined;
    requeue(tx: Tx, taskId: string, assignmentId: string, now: number): boolean;
  } | undefined;
  /** Правка идеи в бэклоге: переписывает всё, что читает название и текст заявки. */
  readonly reword: (tx: Tx, campaignId: string, input: { readonly title: string; readonly goal: string }, by: RunStamp & { readonly newId: () => string }) => void;
  /** Команды карточки нового круга — обязательными критериями её задачи. */
  readonly commandCriteria: CloseCommandCriteria;
  /** Ответ владельца о живой либо сорвавшейся работе карточки (К11): новый пуск и замечание в тред. */
  readonly supervision: {
    relaunch(tx: Tx, taskId: string, now: number, replacement?: string): boolean;
    tell(tx: Tx, taskId: string, text: string, now: number): void;
  };
  readonly authorize: NonNullable<TaskOperationDeps["authorize"]>;
}

export const MAX_TITLE = 200;
export const MAX_TEXT = 16_000;
const filled = z.string().refine((value) => value.trim() !== "");
export const RUN_CREATE_PAYLOAD = z.strictObject({
  pipeline_id: filled, title: filled.refine((value) => [...value].length <= MAX_TITLE), text: filled, start: z.boolean(),
});

export const stamp = (ctx: OperationContext): RunStamp => ({ actor: ctx.actor.id, now: ctx.now });

function ordinaryPipeline(ctx: OperationContext, id: string): void {
  if (id === INTRODUCTION_PIPELINE || id === SCHEME_PIPELINE) reject("pipeline_not_found");
  const row = ctx.tx.get<{ body_json: string }>(
    "SELECT v.body_json FROM pipeline p JOIN pipeline_version v ON v.pipeline_id = p.id AND v.version = p.head_version WHERE p.id = ?", [id],
  );
  if (row !== undefined && isIntroduction(JSON.parse(row.body_json))) reject("pipeline_not_found");
}

export function livePipeline(ctx: OperationContext, deps: PipelineRunDeps, id: string): void {
  ordinaryPipeline(ctx, id);
  const state = deps.runs.pipelineState(ctx.tx, id) ?? reject("pipeline_not_found");
  if (state === "archived") reject("pipeline_archived");
}

/** Контракт кампании заявки: пуск требует принятой ревизии, а цель и требование — это текст заявки. */
export const campaignBody = (title: string, text: string) => ({
  title, goal: text, basis: "Заявка в конвейер",
  contract: {
    purpose: text, scenarios: [title], configurations: [], delivery: "Ветка заявки", authority: "Владелец", exclusions: [],
    acceptance: ["Владелец принимает итог заявки"],
  },
  requirement: { code: "R-1", text },
});

/** Проверяем актуальную модель при выборе конвейера и закреплённую при продолжении. */
export function requireIdeasPipeline(ctx: OperationContext, id: string, supportsChoice: () => boolean): void {
  const { project_id } = readCampaign(ctx.tx, id)!;
  if (project_id !== null && isIdeasProject(ctx.tx, project_id) && !supportsChoice()) reject("project_not_bound");
}

/** Пускать можно только открытую кампанию привязанного к этому узлу проекта. */
function requireRunnable(ctx: OperationContext, deps: PipelineRunDeps, id: string): void {
  const campaign = readCampaign(ctx.tx, id)!;
  if (campaign.state === "completed") reject("campaign_completed");
  if (campaign.state !== "active") reject("campaign_state_invalid", { state: campaign.state });
  const bound = activeRequestBinding(ctx.tx, id, campaign.project_id, deps.nodeId);
  if (bound === undefined) reject("project_not_bound");
}

/** Стык 12: пустить можно лишь то, чему есть кем работать. Отказ откатывает всю команду. */
function requireProfiles(ctx: OperationContext, deps: PipelineRunDeps, id: string, resume = false): void {
  const pair = deps.profiles(ctx, id, resume);
  if (pair !== null) reject("profile_unavailable", { role: pair.role, model: pair.model.model_id });
}

/** Основание принятия контракта идеи из чата: писал агент, владелец видел текст и отдал его в работу. */
const IDEA_BASIS = "идея из чата, текст показан при запуске";

/** Идея из чата приходит с черновиком контракта: его принимает владелец тем, что отдаёт её в работу. */
function acceptIdea(ctx: OperationContext, deps: PipelineRunDeps, id: string): void {
  const draft = ctx.tx.get<{ id: string; rev: number }>(
    `SELECT p.id, c.rev FROM campaign c JOIN product_contract_revision p ON p.campaign_id = c.id AND p.status = 'draft'
      WHERE c.id = ? AND c.contract_rev_id IS NULL`, [id]);
  if (draft === undefined) return;
  passed(deps.contract.accept(
    ctx.tx, contractCaller(ctx, deps.nodeId, id, draft.rev), { decisionId: ctx.newId(), planRevisionId: ctx.newId() },
    { draft_id: draft.id, basis: isReviewIdea(ctx.tx, id) ? "находка ревью" : IDEA_BASIS },
  ));
}

/** Из бэклога в работу: версия и автор закрепляются здесь и больше не меняются. */
function launch(ctx: OperationContext, deps: PipelineRunDeps, id: string, pipelineId: string, observed = deps.author(ctx.envelope.command_id)): void {
  ordinaryPipeline(ctx, pipelineId);
  requireRunnable(ctx, deps, id);
  requireIdeasPipeline(ctx, id, () => ideasPipelines(ctx.tx).includes(pipelineId));
  acceptIdea(ctx, deps, id);
  const author = observed ?? rejectTemporary("repo_facts_unavailable");
  if ("refused" in author) rejectTemporary("repo_facts_unavailable", refusalParams(author));
  // Отказ хранилища — только у архивного конвейера.
  if (!deps.runs.start(ctx.tx, id, stamp(ctx), author.value)) livePipeline(ctx, deps, pipelineId);
  requireProfiles(ctx, deps, id);
}

function creationScope(ctx: OperationContext, deps: PipelineRunDeps, pipeline: string) {
  const { scope } = ctx.envelope;
  if (!ideasPipelines(ctx.tx).includes(pipeline)) {
    if (scope.project !== undefined && isIdeasProject(ctx.tx, scope.project)) reject("project_not_bound");
    return scope;
  }
  if (Object.keys(scope).length !== 0) reject("scope_mismatch");
  if (ctx.envelope.expected_rev !== undefined) reject("invalid_payload", { field: "expected_rev" });
  if (ctx.facts?.ownerProof === undefined) throw new OperationError(operationError("permission_denied", { reason: "approval_required" }));
  const facts = deps.ideasFacts?.(ctx.envelope.command_id) ?? rejectTemporary("repo_facts_unavailable");
  return { project: bindIdeasProject(ctx, deps.nodeId, facts) };
}

type CreateBody = z.output<typeof RUN_CREATE_PAYLOAD>;

function createInProject(ctx: OperationContext, deps: PipelineRunDeps, body: CreateBody, scope: OperationContext["envelope"]["scope"], author?: RunAuthor) {
  const made = campaignCreate(deps)({ ...ctx, envelope: { ...ctx.envelope, scope, payload: campaignBody(body.title, body.text) } });
  const id = made.entityRefs[0]!.id;
  deps.runs.create(ctx.tx, { campaign_id: id, pipeline_id: body.pipeline_id, branch: `imperium/${id}` }, stamp(ctx));
  if (body.start) launch(ctx, deps, id, body.pipeline_id, author === undefined ? undefined : { value: author });
  return { ...made, newRev: deps.runs.run(ctx.tx, id)!.rev, payload: { ...(made.payload as object), run_id: id, pipeline_id: body.pipeline_id, started: body.start } };
}

const create = (deps: PipelineRunDeps): OperationHandler => (ctx) => {
  const body = parsePayload(RUN_CREATE_PAYLOAD, ctx);
  livePipeline(ctx, deps, body.pipeline_id);
  if ([...body.text].length > MAX_TEXT) reject("text_too_large", { max: MAX_TEXT });
  return createInProject(ctx, deps, body, creationScope(ctx, deps, body.pipeline_id));
};

function createDevelopment(ctx: OperationContext, deps: PipelineRunDeps, project: string, { name, text, author }: NonNullable<ChoiceObservation["product"]>): string {
  const { expected_rev: _expected, ...envelope } = ctx.envelope;
  const child = { ...ctx, envelope };
  livePipeline(ctx, deps, "development");
  if ([...text].length > MAX_TEXT) reject("text_too_large", { max: MAX_TEXT });
  return createInProject(child, deps, { pipeline_id: "development", title: name, text, start: true }, { project }, author).entityRefs[0]!.id;
}

type Run = NonNullable<ReturnType<PipelineRunsPort<Tx>["run"]>>;

/** Столько знаков пояснения принимает «Отдать в работу». */
const MAX_PROMPT = 8000;
const NO_PAYLOAD = z.strictObject({});
export const RUN_PAUSE_PAYLOAD = z.strictObject({ finish_started: z.boolean().optional() });
export const RUN_START_PAYLOAD = z.strictObject({ prompt: z.string().refine((value) => [...value].length <= MAX_PROMPT).optional() });
export const RUN_RESUME_PAYLOAD = z.strictObject({ note: z.string().refine((value) => [...value].length <= 4000).optional() });

type ControlBody = z.output<typeof RUN_START_PAYLOAD> & z.output<typeof RUN_RESUME_PAYLOAD> & z.output<typeof RUN_PAUSE_PAYLOAD>;

interface Control {
  readonly from: readonly RunState[];
  readonly payload?: z.ZodType<ControlBody>;
  readonly stop?: true;
  readonly act: (ctx: OperationContext, deps: PipelineRunDeps, id: string, run: Run, body: ControlBody) => void;
}

/** Пояснение владельца — той же транзакцией, что и пуск; из одних пробелов — как отсутствие. */
function explain(ctx: OperationContext, deps: PipelineRunDeps, id: string, prompt: string | undefined): void {
  if (prompt !== undefined && prompt.trim() !== "") deps.runs.explain(ctx.tx, id, prompt, stamp(ctx));
}

const CONTROLS = {
  start: {
    from: ["backlog"], payload: RUN_START_PAYLOAD,
    act: (ctx, deps, id, run, { prompt }) => {
      if (damagedChange(ctx.tx, id)) reject("run_state_conflict", { state: run.state });
      explain(ctx, deps, id, prompt);
      launch(ctx, deps, id, run.pipeline_id);
    },
  },
  pause: {
    from: ["running", "waiting_owner"], payload: RUN_PAUSE_PAYLOAD,
    act: (ctx, deps, id, run, { finish_started }) => {
      if (!finish_started) return deps.runs.pause(ctx.tx, id, stamp(ctx));
      if (run.state !== "running" || damagedChange(ctx.tx, id)) reject("run_state_conflict", { state: run.state });
      if (!run.finish_started) deps.runs.finishStarted(ctx.tx, id, stamp(ctx));
    },
  },
  resume: {
    from: ["paused", "waiting_owner", "running"], payload: RUN_RESUME_PAYLOAD,
    act: (ctx, deps, id, run, { note }) => {
      if (damagedChange(ctx.tx, id)) reject("run_state_conflict", { state: run.state });
      if (run.state === "running" && !run.finish_started && run.wait_reason !== "run_stalled") reject("run_state_conflict", { state: run.state });
      const survey = deps.runs.waitsForSurvey(ctx.tx, id);
      if (survey ? !note?.trim() : note !== undefined) reject("invalid_payload", { field: "note" });
      const to = deps.runs.resume(ctx.tx, id, stamp(ctx), note);
      if (to === "refused") reject("run_state_conflict", { state: run.state });
      if (to !== "running" || run.state === "running") return;
      requireRunnable(ctx, deps, id);
      requireIdeasPipeline(ctx, id, () => pinnedIdeasPipeline(ctx.tx, id));
      requireProfiles(ctx, deps, id, true);
    },
  },
  stop: {
    from: ["backlog", "running", "paused", "waiting_owner"], stop: true,
    // Ветка и рабочие копии остаются.
    act: (ctx, deps, id) => {
      stopProductQuestions(ctx, deps.nodeId, id);
      if (damagedChange(ctx.tx, id)) retireDamagedChoices(ctx.tx, id, {
        now: ctx.now, actor: { ...ctx.actor }, originNodeId: deps.nodeId, correlationId: ctx.envelope.correlation_id, newId: ctx.newId,
      });
      for (const attempt of deps.runs.stop(ctx.tx, id, stamp(ctx))) deps.rules.requestStop(ctx.tx, attempt, commandStop(ctx));
    },
  },
} satisfies Readonly<Record<string, Control>>;

function readTarget<S extends z.ZodType>(ctx: TargetContext, deps: Pick<PipelineRunDeps, "runs">, schema: S) {
  const { campaign } = proveScope(ctx, { kind: "campaign" });
  const payload = parsePayload(schema, ctx);
  const run = deps.runs.run(ctx.tx, campaign) ?? reject("campaign_not_found");
  return { id: campaign, run, payload };
}

/** Ревизия команды — ревизия записи прогона (`Run.rev`). */
export function loadRun<S extends z.ZodType>(ctx: TargetContext, deps: Pick<PipelineRunDeps, "runs">, schema: S) {
  const target = readTarget(ctx, deps, schema);
  ctx.checkRev(target.run.rev);
  return target;
}

/** `shown_head` — вершина ветки заявки, которую видел владелец; без неё итог не вливается. */
export const RUN_ACCEPT_PAYLOAD = z.strictObject({ merge: z.boolean(), shown_head: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/).optional() });

function refuseOldOffer(ctx: TargetContext, found: { id: string; run: { result_head: string | null; wait_reason: string | null } },
  shown: string | undefined): void {
  if (found.run.wait_reason === "result_ready") {
    if (shown !== undefined && shown !== found.run.result_head) reject("result_shown_changed");
  } else if (wasReplacedOffer(ctx.tx, found.id, ctx.envelope.expected_rev, shown)) {
    reject("result_shown_changed");
  }
}

/** Принять можно только заявку, ждущую решения по итогу; читает и допуск до окна системы. */
export function acceptRunTarget(ctx: TargetContext, deps: Pick<PipelineRunDeps, "runs">) {
  const found = readTarget(ctx, deps, RUN_ACCEPT_PAYLOAD);
  const { shown_head } = found.payload;
  const { state, wait_reason, rev } = found.run;
  const marked = requirementsVersion(ctx.tx, found.id) === 1;
  refuseOldOffer(ctx, found, shown_head);
  ctx.checkRev(rev);
  if (damagedChange(ctx.tx, found.id)) reject("run_not_ready", { state });
  if (deps.runs.requiresProjectChoice(ctx.tx, found.id)) reject("choice_required");
  if (hasOpenProposal(ctx.tx, found.id) || pendingChangeRevision(ctx.tx, found.id) !== undefined) reject("run_not_ready", { state });
  if (state !== "waiting_owner" || wait_reason !== "result_ready") reject("run_not_ready", { state });
  if (found.run.wait_params?.resultVerification === "pending") rejectTemporary("result_unverified");
  if (marked && (ctx.envelope.expected_rev === undefined || shown_head === undefined)) reject("result_shown_changed");
  if (!deps.runs.wholeOfferReady(ctx.tx, found.id)) reject(marked ? "result_shown_changed" : "run_not_ready", { state });
  return found;
}

/** Чем закрывается заявка; отказ слияния — отказ команды, а не «ok» в журнале. */
function decided(merge: boolean, seen: Settled | undefined, marked: boolean): "merged" | "branch_kept" {
  if (seen !== undefined && "refused" in seen) throw new OperationError(seen.refused);
  if (!merge && !marked) return "branch_kept";
  if (seen === undefined) return rejectTemporary("repo_facts_unavailable");
  return seen.accepted.result;
}

/** Состоявшееся слияние записывается, что бы ни случилось с заявкой, пока оно шло: ревизию владелец видел до него. */
function mergedTarget(ctx: TargetContext, deps: PipelineRunDeps) {
  const target = readTarget(ctx, deps, RUN_ACCEPT_PAYLOAD);
  ctx.checkRev(ctx.envelope.expected_rev ?? target.run.rev);
  if (deps.runs.requiresProjectChoice(ctx.tx, target.id)) reject("choice_required");
  return target;
}

/**
 * Принятие итога — решение владельца. «Ветку оставить» закрывает заявку сразу; «влить» исполняется после слияния,
 * которое транспорт делает только для прошедшей допуск и подтверждение команды: сюда приходит его исход.
 */
const accept = (deps: PipelineRunDeps): OperationHandler => (ctx) => {
  const seen = deps.observed?.(ctx.envelope.command_id);
  const merged = seen !== undefined && "accepted" in seen && seen.accepted.result === "merged";
  const { id, payload, run } = merged ? mergedTarget(ctx, deps) : acceptRunTarget(ctx, deps);
  if (!payload.merge && run.merging_head != null) return rejectTemporary("merge_pending");
  const marked = requirementsVersion(ctx.tx, id) === 1;
  const conflicts = deps.runs.finish(ctx.tx, id, decided(payload.merge, seen, marked), stamp(ctx), undefined, marked ? ctx.envelope.command_id : undefined);
  recordSchemeConflictIdeas(ctx.tx, { nodeId: deps.nodeId, runs: deps.runs, contract: deps.contract, newId: ctx.newId }, id, conflicts, ctx.now);
  const after = deps.runs.run(ctx.tx, id)!;
  return { entityRefs: [{ type: "pipeline_run", id, rev: after.rev }], newRev: after.rev, payload: { merge: payload.merge, to: after.state } };
};

function canChangeFinishMode({ actor, tx }: OperationContext): boolean {
  if (actor.kind !== "user") return false;
  const thread = actor.thread_ref;
  return actor.via !== "cli" || thread === undefined || readBasis(tx, thread.nodeId, thread.localId).kind === "none";
}

const control = (deps: PipelineRunDeps, { from, act, payload, stop }: Control): OperationHandler => (ctx): OperationOutcome => {
  const { id, run, payload: body } = readTarget(ctx, deps, payload ?? NO_PAYLOAD);
  if (!stop && run.wait_reason === INTRODUCTION_BINDING_LOST) reject("introduction_binding_lost");
  ctx.checkRev(run.rev);
  if ((run.finish_started || body.finish_started) && !canChangeFinishMode(ctx)) reject("owner_required");
  if (!from.includes(run.state)) reject("run_state_conflict", { state: run.state });
  act(ctx, deps, id, run, body);
  const after = deps.runs.run(ctx.tx, id)!;
  return { entityRefs: [{ type: "pipeline_run", id, rev: after.rev }], newRev: after.rev, payload: { from: run.state, to: after.state, ...(body.finish_started ? { finish_started: true } : {}) } };
};

const CONTROL_ERRORS = ["owner_required", "invalid_payload", "scope_required", "scope_mismatch", "campaign_not_found", "run_state_conflict", INTRODUCTION_BINDING_LOST] as const;

const ACCEPT_ERRORS = [
  "invalid_payload", "scope_required", "scope_mismatch", "campaign_not_found", "run_not_ready", "choice_required", "repo_facts_unavailable",
  "merge_dirty", "merge_busy", "merge_pending", "merge_conflict", "merge_filter_required", "merge_incomplete", "merge_failed",
  "result_shown_changed", "result_unverified", "request_branch_missing", "host_unavailable",
] as const;

/** Отказы пуска: состояние кампании и привязка, автор, профили и операции их публикации. */
const LAUNCH_ERRORS = [
  "campaign_completed", "campaign_state_invalid", "project_not_bound", "profile_unavailable", "repo_facts_unavailable", "catalog_unavailable", "executor_not_attested",
  "model_unavailable", "role_not_found", "host_unknown", "host_required", "rights_outside_template", "profile_not_found", "profile_archived",
  "revision_not_draft", "revision_mismatch", "validation_failed", "grant_expand_required", "grant_mismatch", "department_change_denied",
  "source_required",
] as const;

export function createPipelineRunOperations(deps: PipelineRunDeps): OperationDef[] {
  const defs: OperationDef[] = [
    {
      name: "pipeline.run.create", handler: create(deps),
      errors: [
        "invalid_payload", "scope_required", "scope_mismatch", "pipeline_not_found", "pipeline_archived", "text_too_large",
        "campaign_not_found", "campaign_paused", "owner_required", "draft_exists", "permission_denied",
        "node_not_bindable", "repo_facts_stale", "repo_identity_unavailable", "project_anchor_invalid", "project_not_found",
        "base_commit_unavailable", "repo_mismatch",
        "change_request_required", "immutable_revision", "requirement_conflict", "history_invalid", ...LAUNCH_ERRORS,
      ],
    },
    { name: "pipeline.run.start", handler: control(deps, CONTROLS.start), errors: [...CONTROL_ERRORS, ...LAUNCH_ERRORS, "pipeline_archived", "pipeline_not_found"] },
    { name: "pipeline.run.pause", handler: control(deps, CONTROLS.pause), errors: CONTROL_ERRORS },
    { name: "pipeline.run.resume", handler: control(deps, CONTROLS.resume), errors: [...CONTROL_ERRORS, ...LAUNCH_ERRORS] },
    { name: "pipeline.run.stop", handler: control(deps, CONTROLS.stop), errors: CONTROL_ERRORS },
    { name: "pipeline.run.accept", handler: accept(deps), errors: ACCEPT_ERRORS },
    {
      name: "pipeline.run.choose", handler: chooseProject(deps, (ctx, project, product) => createDevelopment(ctx, deps, project, product)),
      errors: [...ACCEPT_ERRORS, "choice_not_expected", "note_required", "handoff_failed", "source_invalid", "text_too_large",
        "pipeline_not_found", "pipeline_archived", "permission_denied", "node_not_bindable", "repo_identity_unavailable",
        "project_anchor_invalid", "project_not_found", "repo_facts_stale", "repo_mismatch", "base_commit_unavailable", "project_name_invalid",
        "campaign_paused", "owner_required", "draft_exists", "change_request_required", "immutable_revision", "requirement_conflict", "history_invalid",
        ...LAUNCH_ERRORS],
    },
    { name: "pipeline.run.return", handler: returnToStage(deps, "return"), errors: CONTROL_STAGE_ERRORS },
    { name: "pipeline.run.repeat", handler: returnToStage(deps, "repeat"), errors: CONTROL_STAGE_ERRORS },
    ...ideaOperations(deps),
  ];
  return defs.map((def) => ({
    ...def,
    handler(ctx) {
      const scoped: TargetContext = {
        ...ctx,
        allowsTarget: (scope) => deps.authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, actionOf(def.name)).allowed === true,
      };
      return def.handler(scoped);
    },
  }));
}
import { stopProductQuestions } from "./requirement-choice.ts";
