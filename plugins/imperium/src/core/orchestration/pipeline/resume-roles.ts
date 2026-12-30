import { isIntroduction, skippedStages } from "../../domain/introduction.ts";
import { readIntroductionOptions } from "../../storage/pipeline-introduction.ts";
import { introductionCards } from "./introduction.ts";
import { isResearch } from "../../domain/pipeline-research.ts";
import { isSuccess } from "../../domain/vocab.ts";
import { appliedChanges } from "../../storage/applied-pipeline-change.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { CardFacts } from "./advance.ts";
import { readCardFacts } from "./facts.ts";
import type { PlanParse } from "./plan-file.ts";
import { pinnedPlans } from "./plans.ts";
import { readRunPairs } from "./roles.ts";
import { readRun, readVersion } from "./store.ts";
import type { PipelineVersion, StageRole, WorkStage } from "./types.ts";

const roleOf = (stage: WorkStage, role: string | null | undefined): StageRole =>
  stage.roles.find((entry) => entry.role === role) ?? stage.roles[0]!;

const withAssignment = (pair: StageRole, card: CardFacts | undefined): StageRole =>
  card?.assignedModel === undefined ? pair : { role: pair.role, model: card.assignedModel };

const live = (card: CardFacts): boolean => card.phase !== "cancelled" && card.phase !== "archived";

function verificationOf(stage: WorkStage, work: CardFacts | undefined, cards: readonly CardFacts[]): StageRole[] {
  return stage.verify.flatMap((step, index) => {
    if (step.kind !== "agent") return [];
    const check = work === undefined ? undefined : cards.find((card) =>
      card.kind === "verify" && card.subject_task_id === work.task_id && card.step === index && card.round === work.round);
    return check !== undefined && isSuccess(check.phase) ? [] : [withAssignment(step, check)];
  });
}

function notCreated(stage: WorkStage, work: readonly CardFacts[], plan: PlanParse | undefined): StageRole[] {
  if (stage.kind !== "fanout") return work.some((card) => card.kind === "work") ? [] : [roleOf(stage, null)];
  if (plan?.ok !== true) return [...stage.roles];
  const known = new Set(work.map((card) => card.plan_key));
  return plan.cards.filter((card) => !known.has(card.key)).map((card) => roleOf(stage, card.role));
}

function remains(card: CardFacts, work: readonly CardFacts[]): boolean {
  if (isSuccess(card.phase)) return false;
  const waitingForConflict = card.kind === "work" && card.merge?.round === card.round && card.merge.outcome === "conflict";
  return !waitingForConflict || !work.some((fix) => fix.kind === "conflict" && fix.subject_task_id === card.task_id && fix.round >= card.round);
}

function forStage(stage: WorkStage, cards: readonly CardFacts[], plan: PlanParse | undefined): StageRole[] {
  const work = cards.filter((card) => card.stage_key === stage.key && (card.kind === "work" || card.kind === "conflict"));
  const newRoles = notCreated(stage, work, plan);
  const existing = work.filter((card) => remains(card, work)).flatMap((card) => [
    withAssignment(roleOf(stage, card.role), card), ...verificationOf(stage, card, cards),
  ]);
  return [...existing, ...newRoles, ...(newRoles.length === 0 ? [] : verificationOf(stage, undefined, cards))];
}

function remaining(version: PipelineVersion, stageKey: string | null, cards: readonly CardFacts[], plans: ReturnType<typeof pinnedPlans>,
  options: ReturnType<typeof readIntroductionOptions>): StageRole[] {
  const first = Math.max(0, version.stages.findIndex((stage) => stage.key === stageKey));
  let plan: PlanParse | undefined;
  const skipped = options === undefined ? undefined : skippedStages(version, options);
  return version.stages.flatMap((stage, index) => {
    if (stage.kind === "plan") plan = plans[stage.key];
    if (index < first || stage.kind === "owner" || skipped?.has(stage.key)) return [];
    const source = stage.source === undefined ? plan : plans[stage.source];
    const expanded = options && source?.ok ? { ...source, cards: introductionCards(stage.key, source.cards) } : source;
    return forStage(stage, cards, expanded);
  });
}

/** После паузы сверяются назначенные модели и те, которые ещё потребуются незакрытым стадиям. */
export function readProfilePairs(reader: SqlReader, campaignId: string, resume: boolean): StageRole[] {
  if (!resume) return readRunPairs(reader, campaignId);
  const run = readRun(reader, campaignId);
  if (run?.version == null) return [];
  const version = readVersion(reader, run.pipeline_id, run.version);
  if (version === undefined) return [];
  const cards = readCardFacts(reader, campaignId, new Set()).filter(live);
  const changes = appliedChanges(reader, campaignId);
  if (changes.damaged) return [];
  const plans = pinnedPlans(version, cards, card => {
    const plan = changes.planFor({ taskId: card.task_id, round: card.round, head: card.head_commit });
    return plan ? { ok: true, cards: plan.plan } : undefined;
  });
  return remaining(version, run.stage_key, cards, plans, readIntroductionOptions(reader, campaignId));
}

/** Запасная пара относится только к подходящей стадии исполнения. Модели действующих назначений важнее роли из плана. */
export function readSpecialistModels(reader: SqlReader, campaignId: string): StageRole["model"][] {
  const run = readRun(reader, campaignId);
  if (run?.version == null) return [];
  const version = readVersion(reader, run.pipeline_id, run.version);
  if (version === undefined || isResearch(version) || isIntroduction(version)) return [];
  const cards = readCardFacts(reader, campaignId, new Set()).filter(live);
  return version.stages.flatMap((stage) => stage.kind === "fanout"
    ? specialistModels(stage, cards.filter((card) => card.stage_key === stage.key)) : []);
}

function specialistModels(stage: WorkStage, cards: readonly CardFacts[]): StageRole["model"][] {
  const assigned = cards.filter((card) => card.kind === "work" || card.kind === "conflict")
    .map((card) => withAssignment(roleOf(stage, card.role), card));
  return [...stage.roles, ...assigned].map(({ model }) => model).filter((model) => independentSpecialist(stage, model));
}

export function independentSpecialist(stage: WorkStage, model: StageRole["model"]): boolean {
  const agents = stage.verify.filter((item) => item.kind === "agent");
  return agents.length > 0 && agents.every((agent) =>
    agent.model.provider_id !== model.provider_id || agent.model.model_id !== model.model_id);
}
