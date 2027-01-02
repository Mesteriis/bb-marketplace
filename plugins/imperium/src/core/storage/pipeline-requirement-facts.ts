import { commandCheckReport } from "../domain/check-digest.ts";
import { changedRequirementTimes } from "./applied-pipeline-change.ts";
import { headBoundSteps } from "../domain/pipeline-checks.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { matchesPlanOrigin } from "../domain/pipeline-requirements.ts";
import { qualityCheckOutcome } from "./pipeline-quality.ts";
import { coveredRequirementPlan, readJson } from "./pipeline-requirement-plan.ts";
import { readPlanWorkOrigin } from "./pipeline-requirement-snapshot.ts";
import { readRequirementVerdict } from "./pipeline-requirement-verdict.ts";
import type { SqlReader } from "./sql-port.ts";

export type Plan = NonNullable<ReturnType<typeof coveredRequirementPlan>>;
export type Step = NonNullable<Plan["stages"][number]["verify"]>[number];
export interface Work {
  readonly taskId: string;
  readonly stage: string;
  readonly kind: string;
  readonly key: string | null;
  readonly subject: string | null;
  readonly round: number;
  readonly step: number | null;
  readonly head: string | null;
  readonly merge: string | null;
  readonly verdict: string | null;
  readonly verdictAt: number | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly waiting: string | null;
  readonly phase: string;
  readonly attempt: string | null;
  readonly node: string | null;
  readonly thread: string | null;
}

const CARDS = `SELECT c.task_id AS taskId,c.stage_key AS stage,c.kind,c.plan_key AS key,c.subject_task_id AS subject,
  c.round,c.step,c.head_commit AS head,c.merge_json AS merge,c.verdict,c.verdict_at AS verdictAt,c.wait_reason AS waiting,t.phase,
  a.id AS attempt,a.thread_node_id AS node,a.thread_id AS thread,a.provider_id AS provider,a.model
  FROM pipeline_card c JOIN task t ON t.id = c.task_id LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id
  WHERE c.campaign_id = ? AND c.kind <> 'summary' AND NOT (c.kind = 'verify' AND c.step IS -2) AND COALESCE(c.plan_key,'') NOT LIKE 'change:%' ORDER BY c.round DESC,c.no DESC,c.task_id`;

interface Check {
  readonly taskId: string;
  readonly step: number;
  readonly round: number;
  readonly head: string;
  readonly outcome: "pass" | "fail" | null;
  readonly checkRunId: string | null;
}
const CHECKS = `SELECT k.task_id AS taskId,k.step,k.round,k.commit_sha AS head,k.outcome,k.run_id AS checkRunId,k.report_json AS report
  FROM pipeline_card c JOIN pipeline_check k ON k.task_id = c.task_id AND k.round = c.round
  WHERE c.campaign_id = ? AND NOT (c.kind = 'verify' AND c.step IS -2) ORDER BY k.task_id,k.round,k.step`;

export type RequirementData = NonNullable<ReturnType<typeof readRequirementData>>;
const live = (card: Work) => card.phase !== "archived" && card.phase !== "cancelled";

function chooseWorks(reader: SqlReader, plan: Plan, cards: readonly Work[]) {
  const members = cards.filter((card) => card.stage === plan.origin.fanoutKey && card.kind === "work"
    && matchesPlanOrigin(readPlanWorkOrigin(reader, card.taskId), plan.origin, card.key));
  return new Map(plan.positions.map(({ key }) => {
    const choices = members.filter((card) => card.key === key);
    return [key, choices.find(live) ?? choices.find(({ phase }) => phase === "cancelled")];
  }));
}

export function readRequirementData(reader: SqlReader, runId: string) {
  const plan = coveredRequirementPlan(reader, runId);
  if (!plan) return undefined;
  const cards = reader.all<Work>(CARDS, [runId]);
  const found = reader.all<Check & { readonly report: string | null }>(CHECKS, [runId]);
  // Отчёт качества в основу не входит: снимки, предложенные прежней версией, остаются действительными.
  const checks: Check[] = found.map(({ report: _report, ...check }) => check);
  const qualityPassed = new Set(found.flatMap(({ report, ...check }, index) => {
    const outcome = qualityCheckOutcome(check.outcome, report);
    return outcome === "pass" || outcome === "unmeasured" ? [checks[index]!] : [];
  }));
  const commandsCompleted = new Set(found.flatMap(({ report, outcome }, index) =>
    outcome === "pass" || (outcome === "fail" && commandCheckReport(report)?.preexisting) ? [checks[index]!] : []));
  const works = chooseWorks(reader, plan, cards);
  const verdicts = new Map(cards.filter((card) => card.kind === "verify" && live(card))
    .map((card) => [card.taskId, readRequirementVerdict(reader, card.taskId) ?? null]));
  const changedAt = changedRequirementTimes(reader, runId);
  const basis = sha256Hex(canonicalJson([plan.origin, plan.revision, plan.items, plan.positions, [...changedAt], cards, checks, [...verdicts]]));
  return { runId, plan, cards, checks, qualityPassed, commandsCompleted, works, verdicts, changedAt, basis };
}

export const requirementBasis = (reader: SqlReader, runId: string): string | undefined => readRequirementData(reader, runId)?.basis;

const mergeOutcome = (card: Work) => {
  const mark = readJson(card.merge) as { round: number; outcome: string } | undefined | null;
  return mark?.round === card.round ? mark.outcome : undefined;
};

export function acceptanceGroup(data: RequirementData, card: Work): Work[] {
  if (mergeOutcome(card) !== "conflict") return [card];
  const choices = data.cards.filter((one) => one.kind === "conflict" && one.subject === card.taskId && one.round >= card.round);
  const fix = choices.find(live) ?? choices.find(({ phase }) => phase === "cancelled");
  return fix ? [card, fix] : [card];
}

export function reviewsOf(data: RequirementData, card: Work): Work[] {
  const latest = new Map<number, Work>();
  for (const review of data.cards) {
    if (review.kind !== "verify" || review.subject !== card.taskId || review.round !== card.round || !live(review) || review.step === null) continue;
    if (!latest.has(review.step)) latest.set(review.step, review);
  }
  return [...latest.values()];
}

export const stepsOf = (data: RequirementData, card: Work): readonly Step[] =>
  data.plan.stages.find(({ key }) => key === card.stage)?.verify ?? [];

function passedSteps(data: RequirementData, card: Work, steps: readonly Step[]): boolean {
  const headBound = new Set(headBoundSteps(steps));
  const reviews = reviewsOf(data, card);
  return steps.every(({ kind }, index) => {
    if (kind === "agent") return reviews.some((review) => review.step === index && review.phase === "accepted" && review.verdict === "pass");
    return data.checks.some((check) => check.taskId === card.taskId && check.step === index && (kind === "quality" ? data.qualityPassed.has(check) : data.commandsCompleted.has(check))
      && (!headBound.has(index) || check.head === card.head));
  });
}

export function acceptedWork(data: RequirementData, group: readonly Work[]): boolean {
  return group.every((card, index) => {
    if (card.phase !== "accepted" || card.head === null || !passedSteps(data, card, stepsOf(data, card))) return false;
    const outcome = mergeOutcome(card);
    return outcome === "merged" || (index === 0 && outcome === "conflict" && group.length === 2);
  });
}
