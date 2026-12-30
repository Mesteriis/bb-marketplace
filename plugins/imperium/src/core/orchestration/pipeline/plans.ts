import { type Inventory } from "../../domain/introduction.ts";
import { parseIntroductionPlan, skippedStages } from "./introduction.ts";
// К6 (T1575, design.md §5): разобранные планы стадий `plan`. Разбор закрепляется за кругом карточки плана, поэтому после
// перезагрузки и после приёмки шаг разворачивает тот же план, что прошёл проверки.
import type { RustCorePort } from "../../domain/dependencies.ts";
import { isSuccess } from "../../domain/vocab.ts";
import { isChangeWork } from "../../domain/pipeline-change.ts";
import type { CardFacts } from "./advance.ts";
import { parsePlan, type PlanContext, type PlanParse } from "./plan-file.ts";
import { isResearch, researchPlan } from "./research.ts";
import type { PipelineRun, PipelineVersion, Stage, WorkStage } from "./types.ts";

/** Что прочитано из файла стадии. */
export type StageFile = { readonly kind: "text"; readonly text: string } | { readonly kind: "missing" | "unreadable" };
type ReadContext = Omit<PlanContext, "core"> & { readonly researchRun?: string; readonly inventory?: Inventory };
type FanoutContext = ReadContext & { readonly fanout: WorkStage };

/** Сданная карточка стадии `plan`, чей файл на этом круге ещё не читали. */
export interface UnreadPlan {
  readonly card: CardFacts;
  /** Путь файла от корня рабочей копии. */
  readonly path: string;
  readonly context: FanoutContext;
}

const planCard = (stage: Stage, cards: readonly CardFacts[]): CardFacts | undefined =>
  cards.filter((one) => one.kind === "work" && !isChangeWork(one) && one.stage_key === stage.key && one.phase !== "cancelled" && one.phase !== "archived")
    .sort((left, right) => right.round - left.round)[0];

/** Закреплённые планы по ключам стадий; нет ключа — план этого круга ещё не читали. */
export function pinnedPlans(version: PipelineVersion, cards: readonly CardFacts[],
  revised?: (card: CardFacts) => PlanParse | undefined): Readonly<Record<string, PlanParse>> {
  return Object.fromEntries(version.stages.filter((stage) => stage.kind === "plan").flatMap((stage) => {
    const card = planCard(stage, cards);
    return card === undefined || card.plan_round !== card.round ? [] : [[stage.key, revised?.(card) ?? card.plan as PlanParse]];
  }));
}

/** Для чтения прогноза: история разбора сама по себе не подтверждает приёмку. */
export function currentPlanEstimateRound(card: Pick<CardFacts, "phase" | "plan" | "plan_round" | "round">): number | undefined {
  const plan = card.plan as PlanParse | null;
  return isSuccess(card.phase) && card.plan_round === card.round && plan?.ok ? card.round : undefined;
}

/** Сколько карточек и каким ролям план вправе дать: предел заявки за вычетом прочих видимых и «Итога». */
export function planContext(run: PipelineRun, version: PipelineVersion, stage: WorkStage, cards: readonly Pick<CardFacts, "kind" | "phase" | "stage_key" | "plan_key">[]): FanoutContext {
  const into = version.stages.slice(version.stages.indexOf(stage) + 1).find((one): one is WorkStage => one.kind === "fanout")!;
  const others = cards.filter((card) => !isChangeWork(card) && card.kind !== "verify" && card.kind !== "summary" && card.phase !== "cancelled" && card.phase !== "archived" && card.stage_key !== into.key);
  const research = stage.kind === "plan" && isResearch(version);
  return { maxCards: run.limits!.cards - others.length - 1, roles: into.roles.map((entry) => entry.role), fanout: into, verifyCount: into.verify.length,
    ...(research ? { researchRun: run.campaign_id } : {}) };
}

export function introductionPlanRoom(version: PipelineVersion, options: Parameters<typeof skippedStages>[1]): number {
  const skipped = skippedStages(version, options);
  const stages = version.stages.filter(stage => !skipped.has(stage.key));
  const fanouts = stages.filter(stage => stage.kind === "fanout").length;
  const singles = stages.filter(stage => stage.kind !== "fanout" && stage.kind !== "owner" && stage.key !== "ex-merge").length;
  const whole = stages.filter(stage => stage.key === "ex-review" || stage.key === "ex-recheck").length;
  return Math.floor((version.limits.cards - singles - whole) / Math.max(1, fanouts));
}

export function unreadPlans(run: PipelineRun, version: PipelineVersion, cards: readonly CardFacts[]): readonly UnreadPlan[] {
  return version.stages.flatMap((stage) => {
    if (stage.kind !== "plan") return [];
    const card = planCard(stage, cards);
    // О спрошенной в этом круге карточке решает владелец.
    if (card === undefined || card.phase !== "review" || card.turnActive || card.plan_round === card.round || card.asked_round === card.round) return [];
    return [{ card, path: stage.produces!.replaceAll("{run}", run.campaign_id), context: planContext(run, version, stage, cards) }];
  });
}

/** `undefined` — ядро графа не ответило: разбор повторит следующий проход. */
export function readPlan(file: StageFile, core: RustCorePort, context: ReadContext): PlanParse | undefined {
  if (context.inventory !== undefined) return parseIntroductionPlan(file, context.inventory, context.maxCards);
  const plan: PlanParse = file.kind === "text" ? parsePlan(file.text, { core, ...context }) : { ok: false, code: file.kind };
  if (!plan.ok) return plan.code === "core_unavailable" ? undefined : plan;
  return context.researchRun === undefined ? plan : researchPlan(plan.cards, context.researchRun);
}
