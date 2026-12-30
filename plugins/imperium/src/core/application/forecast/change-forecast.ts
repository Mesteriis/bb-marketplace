import type { ChangeImpact } from "../../domain/pipeline-change-proposal.ts";
import type { SchedulePipeline } from "../../ports/pipeline-forecast.ts";
import type { CardForecastFacts, RunForecastFacts } from "./pipeline-inputs.ts";
import { forecastUnavailable } from "./pipeline-output.ts";
import { forecastScenario } from "./pipeline-service.ts";
import type { ForecastPosition } from "./pipeline-view.ts";

const done = (position: ForecastPosition): number | null =>
  position.status === "value" ? position.remainingMs : position.status === "actual" ? 0 : null;

function delta(before: ForecastPosition, after: ForecastPosition): number | null {
  const from = done(before);
  const to = done(after);
  return from === null || to === null ? null : to - from;
}

function repeatCheck(card: ChangeImpact["plan"][number], stageKey: string, asOf: number): CardForecastFacts {
  const key = `recheck:${card.key}`;
  return { cardId: key, rev: 0, round: 1, kind: "work", stageKey, planKey: key,
    label: null, no: null, createdAt: asOf, phase: "review", returns: 0, acceptedAt: null, wait: null,
    provider: null, model: null, executionState: null, currentAttemptId: null, bbQueue: false, steps: [] };
}

const altering = (row: ChangeImpact["positions"][number]): boolean => row.group === "rework" || row.group === "remove";

function variant(run: RunForecastFacts, impact: ChangeImpact, asOf: number): RunForecastFacts | undefined {
  const plan = run.plans.find(item => item.fanoutKey === run.stageKey) ?? run.plans.find(item => item.fanoutKey !== null);
  if (!plan?.fanoutKey) return undefined;
  const stage = plan.fanoutKey;
  const replaced = new Set(impact.positions.filter(altering).map(row => row.key));
  const retests = new Set(impact.positions.filter(row => row.effect === "retest").map(row => row.key));
  const removed = new Set(run.cards.filter(card => card.stageKey === stage && replaced.has(card.planKey ?? "")).map(card => card.cardId));
  const cards = run.cards.filter(card => !removed.has(card.cardId) && card.kind !== "summary");
  const liveKeys = new Set(cards.filter(card => card.stageKey === stage && hasRunningStep(card)).map(card => card.planKey));
  const rechecked = impact.plan.filter(card => retests.has(card.key));
  // Уже начатый совместимый шаг сохраняет свой вход. Новая проверка ждёт новую версию зависимостей.
  const scheduled = impact.plan.map(card => liveKeys.has(card.key) ? { ...card, after: [] } : card);
  const next = [...scheduled, ...rechecked.map(card => ({ ...card, key: `recheck:${card.key}`, after: [card.key, ...card.after] }))];
  const present = new Set(cards.map(card => card.cardId));
  const offered = run.wait?.reason === "result_ready";
  return { ...run, cards: [...cards, ...rechecked.map(card => repeatCheck(card, stage, asOf))],
    plans: run.plans.map(item => item === plan ? { ...item, cards: next } : item),
    links: run.links.filter(link => present.has(link.cardId) && present.has(link.after)),
    readyAt: null, readySource: null, endedAt: null, ownerWaitMs: null,
    ...(offered ? { wait: null, state: "running" as const } : {}),
  };
}

function hasRunningStep(card: CardForecastFacts) {
  return card.steps.some(step => step.startedAt !== null && step.endedAt === null && step.outcome === null);
}

function awaitingStop(run: RunForecastFacts, impact: ChangeImpact): boolean {
  const changing = new Set(impact.positions.filter(altering).map(row => row.fact?.taskId).filter(id => id !== undefined));
  return run.cards.some(card => changing.has(card.cardId) && hasRunningStep(card) && card.phase !== "accepted");
}

export async function compareChangeForecast(run: RunForecastFacts | undefined, impact: ChangeImpact, asOf: number, schedule: SchedulePipeline,
  peers: readonly RunForecastFacts[] = []) {
  const proposed = run && variant(run, impact, asOf);
  if (!run || !proposed) return { status: "unknown" as const, reason: "forecast_facts_unavailable", asOf };
  const before = await forecastScenario(run, asOf, schedule, peers);
  const after = awaitingStop(run, impact) ? forecastUnavailable("result_ready", "pool_release_unknown")
    : await forecastScenario(proposed, asOf, schedule, peers);
  return { status: "compared" as const, asOf, before, after, delta: { p50: delta(before.p50, after.p50), p90: delta(before.p90, after.p90) } };
}

export type ChangeForecast = Awaited<ReturnType<typeof compareChangeForecast>>;
