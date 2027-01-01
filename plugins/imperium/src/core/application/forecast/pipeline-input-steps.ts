import type { PipelineEstimate, PipelineForecastGate, PipelineForecastStep } from "../../ports/pipeline-forecast.ts";
import type { StageBody } from "../view/pipeline-facts.ts";
import type { StepFact } from "./pipeline-facts.ts";
import type { CardForecastFacts, PlanPosition, RunForecastFacts } from "./pipeline-inputs.ts";
import { cardTimeLimit, exhaustedRemaining } from "./pipeline-seat-time.ts";
import type { ForecastReason } from "./pipeline-view.ts";

export type StepSpec = Pick<PipelineForecastStep, "key" | "role" | "needs"> & { readonly index?: number };

interface Work {
  readonly id: string;
  readonly stage: StageBody;
  readonly plan?: PlanPosition;
  readonly card?: CardForecastFacts;
}

const executing = new Set(["dispatching", "running", "awaiting_input", "stop_requested", "unknown", "lost"]);

export function pendingRework(stage: StageBody, card?: CardForecastFacts): boolean {
  return card?.phase === "review" && card.wait === null && card.returns < (stage.returns ?? 0)
    && card.steps.some(step => step.round === card.round && step.outcome === "fail");
}

function factOf(card: CardForecastFacts | undefined, spec: StepSpec): StepFact | undefined {
  if (card === undefined) return undefined;
  if (spec.role === "author") return card.steps.find(step => step.kind === "author" && step.attemptId === card.currentAttemptId);
  return card.steps.filter(step => step.round === card.round && step.step === spec.index).at(-1);
}

function estimateOf({ plan }: Work, spec: StepSpec): PipelineEstimate | null {
  if (!plan?.estimate) return null;
  const triple = spec.role === "author" ? plan.estimate.author
    : spec.role === "finish" ? plan.estimate.finish : plan.estimate.verify?.[spec.index!];
  if (!triple) return null;
  const [a, b, c] = triple;
  return { kind: "triangle", triangle_ms: [String(a * 1000), String(b * 1000), String(c * 1000)], hard: true };
}

function toGate(reason: ForecastReason, removable: boolean): PipelineForecastGate {
  return { code: reason.code, until_ms: reason.until === undefined ? null : String(reason.until),
    ...(removable ? { conditional: true } : {}) };
}

export function runGate(run: RunForecastFacts, blockers: ForecastReason[]): PipelineForecastGate | undefined {
  const wait = run.wait;
  if (run.readyAt !== null || run.state === "stopped" || run.state === "done") return undefined;
  if (wait?.reason === "result_ready" && run.changeWaitSince !== undefined) return undefined;
  if (!wait && run.state === "running") return undefined;
  const code = run.state === "backlog" ? "not_started" : run.state === "paused" ? "paused"
    : wait?.reason === "thread_failed" && run.resources.providerLimits.some(limit => limit.until === null)
      ? "provider_limit" : "waiting_owner";
  const since = wait?.since ?? run.pausedAt;
  const reason = { code, ...(since === null ? {} : { since }) };
  blockers.push(reason);
  return toGate(reason, code !== "not_started");
}

function providerOf(run: RunForecastFacts, node: Work, spec: StepSpec, fact: StepFact | undefined): string | undefined {
  const actual = fact ? run.routing?.work.get(fact.taskId)?.provider : undefined;
  if (actual != null) return actual;
  if (spec.role === "author") {
    const key = node.plan?.key ?? node.card?.planKey;
    const role = key == null ? undefined : run.routing?.roles.get(JSON.stringify([node.stage.key, key]));
    return node.card?.provider ?? (node.stage.roles?.find(item => item.role === role) ?? node.stage.roles?.[0])?.model.provider_id;
  }
  const check = spec.index === undefined ? undefined : node.stage.verify?.[spec.index];
  return check?.kind === "agent" ? check.model.provider_id : undefined;
}
function providerGate(run: RunForecastFacts, work: Work, spec: StepSpec, fact: StepFact | undefined): ForecastReason | undefined {
  const provider = providerOf(run, work, spec, fact);
  if (provider === undefined) return undefined;
  const limit = run.resources.providerLimits.find(entry => entry.provider === provider);
  if (limit === undefined && !run.resources.halted.includes(provider)) return undefined;
  return { code: "provider_limit", provider, ...(limit === undefined ? {} : { since: limit.since }),
    ...(limit?.until == null ? {} : { until: limit.until }) };
}

function localReason(run: RunForecastFacts, work: Work, spec: StepSpec, running: boolean, fact: StepFact | undefined): ForecastReason | undefined {
  const { card } = work;
  if (card?.wait?.productChoice && spec.role !== "author") return providerGate(run, work, spec, fact);
  if (card?.wait || card?.executionState === "awaiting_input" || (fact && run.routing?.work.get(fact.taskId)?.state === "awaiting_input")) {
    const since = card?.wait?.since;
    return { code: "waiting_owner", ...(since == null ? {} : { since }) };
  }
  if (fact?.outcome === "fail" && card?.phase === "review" && card.returns >= (work.stage.returns ?? 0)) {
    return { code: "returns_exceeded" };
  }
  if (card?.bbQueue && (spec.role === "author" || spec.role === "review" || spec.role === "test")) return { code: "bb_queue" };
  return running ? undefined : providerGate(run, work, spec, fact);
}

export interface StepAssumptions {
  readonly limits: Set<string>;
  readonly reserves: Map<string, PipelineEstimate>;
  readonly runningAttempts?: Set<string>;
  readonly occupied?: ReadonlySet<string>;
}

function point(total: number): PipelineEstimate {
  const ms = String(total);
  return { kind: "triangle", triangle_ms: [ms, ms, ms], hard: true };
}

function activeEstimate(estimate: PipelineEstimate | null, work: Work, fact: StepFact, assumptions: StepAssumptions): PipelineEstimate | null {
  const spent = fact.measuredMs;
  if (spent === null || (estimate !== null && Number(estimate.triangle_ms[2]) > spent)) return estimate;
  const limit = cardTimeLimit(work.stage.cardMinutes, spent);
  if (limit === undefined) return estimate;
  if (estimate === null) {
    assumptions.limits.add(work.id);
    return point(limit);
  }
  const [middle, reserve] = exhaustedRemaining(spent, limit - spent);
  assumptions.reserves.set(work.id, point(spent + reserve));
  return point(spent + middle);
}

export function estimatedStep(run: RunForecastFacts, work: Work, spec: StepSpec, blockers: ForecastReason[],
  assumptions: StepAssumptions): PipelineForecastStep | undefined {
  const continuation = spec.role === "author" && work.card?.wait?.productChoice;
  const fact = continuation ? undefined : factOf(work.card, spec);
  if (fact?.outcome === "pass" || fact?.outcome === "preexisting" || (!continuation && spec.role === "author" && work.card?.phase === "review")) return undefined;
  const { key, role, needs } = spec;
  const sharesSeat = needs.some(pool => pool === "authors" || pool === "reviewers");
  const active = fact?.startedAt != null && fact.endedAt === null && (sharesSeat && assumptions.occupied !== undefined
    ? fact.attemptId !== null && assumptions.occupied.has(fact.attemptId) : role !== "author" || executing.has(work.card?.executionState ?? ""));
  const reason = localReason(run, work, spec, active, fact);
  const running = active && (reason === undefined || reason.code === "waiting_owner");
  if (running && fact.attemptId !== null) assumptions.runningAttempts?.add(fact.attemptId);
  const estimate = fact?.outcome === "fail" ? null : estimateOf(work, spec);
  const step = { key, role, needs, state: running ? "running" as const : "ready" as const,
    spent_ms: running ? fact.measuredMs === null ? null : String(fact.measuredMs) : "0",
    estimate: running ? activeEstimate(estimate, work, fact, assumptions) : estimate };
  if (reason === undefined) return step;
  blockers.push({ ...reason, cardId: work.id, stageKey: work.stage.key, step: key });
  const conditional = reason.until === undefined && reason.code !== "bb_queue" && reason.code !== "returns_exceeded";
  return { ...step, gate: toGate(reason, conditional) };
}
