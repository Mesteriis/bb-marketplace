import { verificationOrder } from "../../domain/pipeline-checks.ts";
import type { EstimateTriple } from "../../domain/pipeline-plan-estimates.ts";
import type {
  PipelineEstimate, PipelineForecastCard, PipelineForecastGate, PipelineForecastInput, PipelineForecastPool, PipelineForecastStep,
} from "../../ports/pipeline-forecast.ts";
import type { StageBody } from "../view/pipeline-facts.ts";
import type { readPipelineForecastFacts } from "./pipeline-facts.ts";
import { estimatedStep, pendingRework, runGate, type StepAssumptions, type StepSpec } from "./pipeline-input-steps.ts";
import type { ForecastReason } from "./pipeline-view.ts";
import type { ForecastRouting } from "./pipeline-route-read.ts";

type RunFacts = ReturnType<typeof readPipelineForecastFacts>["runs"][number];
type PlanFacts = Omit<RunFacts["plans"][number], "cards"> & { readonly cards: readonly PlanPosition[] };
export type RunForecastFacts = Omit<RunFacts, "plans"> & { readonly plans: readonly PlanFacts[]; readonly routing?: ForecastRouting };
export type CardForecastFacts = RunForecastFacts["cards"][number];
export interface PlanPosition {
  readonly key: string;
  readonly after: readonly string[];
  readonly label?: string | null | undefined;
  readonly estimate?: { readonly author?: EstimateTriple | null | undefined;
    readonly verify?: readonly (EstimateTriple | null)[] | null | undefined;
    readonly finish?: EstimateTriple | null | undefined } | null | undefined;
}

const HORIZON_MS = "86400000";
// Полные пути всех карточек могут исчерпать предел числа элементов ответа ABI, даже если граф помещается.
const CARD_PATH_BUDGET = 12_000;
const CLOSED = new Set(["cancelled", "archived"]);
const instant = { kind: "triangle", triangle_ms: ["0", "0", "0"], hard: true } as const;

interface Node {
  readonly id: string;
  readonly stage: StageBody;
  readonly card?: CardForecastFacts;
  readonly plan?: PlanPosition;
  readonly after: readonly string[];
  readonly required: boolean;
  readonly barrier?: true;
  readonly barrierAt?: number | null;
  readonly approval?: true;
}

const acceptedAt = (card?: CardForecastFacts): number | null => card?.phase === "accepted" ? card.acceptedAt : null;

function barrierAt(nodes: readonly Node[]): number | null {
  let latest: number | null = null;
  for (const { card } of nodes) {
    const at = acceptedAt(card);
    if (at === null) return null;
    latest = Math.max(latest ?? at, at);
  }
  return latest;
}

const latest = (cards: readonly CardForecastFacts[]) =>
  cards.reduce<CardForecastFacts | undefined>((top, card) => top === undefined || card.round > top.round ? card : top, undefined);

function fanout(run: RunForecastFacts, stage: StageBody, cards: readonly CardForecastFacts[], after: readonly string[]): Node[] {
  const planned = run.plans.find(plan => plan.fanoutKey === stage.key);
  const byKey = new Map(planned?.cards.map(position => {
    const card = latest(cards.filter(entry => entry.kind === "work" && entry.planKey === position.key && !CLOSED.has(entry.phase)));
    return [position.key, { id: card?.cardId ?? `plan:${planned.planTaskId}:${position.key}`, card }] as const;
  }));
  const items: Node[] = planned?.cards.map(plan => {
    const { id, card } = byKey.get(plan.key)!;
    return { id, stage, plan, ...(card ? { card } : {}), required: true,
      after: [...after, ...plan.after.map(key => byKey.get(key)?.id ?? `missing:${key}`)] };
  }) ?? [{ id: `pending-plan:${stage.key}`, stage, required: true, after }];
  for (const card of cards) {
    if (items.some(item => item.id === card.cardId)) continue;
    const required = !CLOSED.has(card.phase) && (card.kind === "conflict" || card.planKey?.startsWith("note:") === true);
    items.push({ id: card.cardId, stage, card, required, after });
  }
  return items;
}

function singles(stage: StageBody, cards: readonly CardForecastFacts[], after: readonly string[]): Node[] {
  const active = latest(cards.filter(card => !CLOSED.has(card.phase) && (stage.kind === "owner" ? card.kind === "summary" : card.kind === "work")));
  const nodes: Node[] = cards.map(card => ({
    id: card.cardId, stage, card, after,
    required: card === active || (card.kind === "conflict" && !CLOSED.has(card.phase)),
  }));
  if (active === undefined) nodes.push({ id: `stage:${stage.key}`, stage, after, required: true });
  return nodes;
}

function graph(run: RunForecastFacts): Node[] {
  const nodes: Node[] = [];
  let after: string[] = [];
  const current = run.stages.findIndex(stage => stage.key === run.stageKey);
  const confirmed = run.stages.findIndex(stage => stage.key === run.routing?.confirmedStage);
  for (const [index, stage] of run.stages.entries()) {
    const cards = run.cards.filter(card => card.stageKey === stage.key);
    const group = stage.kind === "fanout" ? fanout(run, stage, cards, after) : singles(stage, cards, after);
    nodes.push(...group);
    const required = group.filter(node => node.required);
    // Врата между стадиями сохраняют их порядок без перемножения рёбер двух больших этапов.
    if (index + 1 >= run.stages.length) continue;
    const approval = "waitOwner" in stage && stage.waitOwner === true && index >= current && index > confirmed;
    if (required.length === 1 && !approval) {
      after = [required[0]!.id];
      continue;
    }
    const id = `after:${stage.key}`;
    nodes.push({ id, stage, after: required.map(node => node.id), required: true, barrier: true,
      ...(approval ? { approval: true } : { barrierAt: barrierAt(required) }) });
    after = [id];
  }
  return nodes;
}

function specialStep(role: "summary" | "finish", gate?: PipelineForecastGate): PipelineForecastStep {
  return { key: role, role, needs: [], state: "ready", spent_ms: "0", estimate: instant, ...(gate ? { gate } : {}) };
}

interface Assumptions extends StepAssumptions {
  readonly blockers: ForecastReason[];
}

function summaryStep(stage: StageBody, since: number | undefined, blockers: ForecastReason[]): PipelineForecastStep {
  if (since === undefined) return specialStep("summary");
  blockers.push({ code: "waiting_owner", since, stageKey: stage.key, step: "summary" });
  return specialStep("summary", { code: "waiting_owner", until_ms: null, conditional: true });
}

function benchmarkEstimate(ms: number, spent = 0): PipelineEstimate {
  const end = Math.max(ms, spent);
  return { kind: "triangle", triangle_ms: [String(spent), String(spent + Math.ceil((end - spent) / 2)), String(end)], hard: true };
}

function ownerSteps(node: Node, run: RunForecastFacts, assumptions: Assumptions): PipelineForecastStep[] {
  const summary = summaryStep(node.stage, run.changeWaitSince, assumptions.blockers);
  const performance = run.performance;
  if (!performance || performance.onEachCard || node.stage !== run.stages.filter(({ kind }) => kind === "owner").at(-1)) return [summary];
  const spent = run.performanceSpent ?? 0;
  return [{ key: "performance", role: "check", needs: [], state: run.performanceSpent === undefined ? "ready" : "running",
    spent_ms: String(spent), estimate: benchmarkEstimate(performance.budgetMs, spent) }, summary];
}

function forecastCheck(run: RunForecastFacts, kind: string | undefined, step: PipelineForecastStep) {
  const performance = run.performance;
  if (!performance?.onEachCard || kind !== "quality") return step;
  const estimate = benchmarkEstimate(performance.budgetMs, Number(step.spent_ms ?? 0));
  const prior = step.estimate;
  if (prior === null) return { ...step, estimate };
  const [min, likely, max] = prior.triangle_ms;
  const triangle = [min, String(Number(likely) + Math.ceil(performance.budgetMs / 2)), String(Number(max) + performance.budgetMs)] as const;
  return { ...step, estimate: { ...prior, triangle_ms: triangle } };
}

function stepsFor(node: Node, run: RunForecastFacts, assumptions: Assumptions): PipelineForecastStep[] {
  if (run.finishStarted && !node.card?.started) {
    assumptions.blockers.push({ code: "finish_started", ...(node.card ? { cardId: node.card.cardId } : {}), stageKey: node.stage.key });
    return [specialStep("finish", { code: "finish_started", until_ms: null })];
  }
  if (node.barrier) return [specialStep("finish", node.approval ? { code: "waiting_owner", until_ms: null, conditional: true } : undefined)];
  if (node.stage.kind === "owner") return ownerSteps(node, run, assumptions);
  const specs: StepSpec[] = [{ key: "author", role: "author", needs: ["authors", `stage:${node.stage.key}`] }];
  let agentChecks = 0;
  const verify = node.stage.verify ?? [];
  for (const index of verificationOrder(verify)) {
    const check = verify[index]!;
    const role = check.kind === "agent" ? (agentChecks++ === 0 ? "review" : "test") : "check";
    specs.push({ key: `verify:${index + 1}`, role, needs: role === "check" ? [] : ["reviewers"], index });
  }
  specs.push({ key: "finish", role: "finish", needs: ["merge"] });
  // Отказ уже известен. Между ним и записью нового круга старые шаги не продолжаются.
  const work = pendingRework(node.stage, node.card) ? { ...node, card: undefined } : node;
  return specs.flatMap(spec => {
    const step = estimatedStep(run, work, spec, assumptions.blockers, assumptions);
    const kind = spec.index === undefined ? undefined : node.stage.verify?.[spec.index]?.kind;
    return step === undefined ? [] : [forecastCheck(run, kind, step)];
  });
}

function coreCard(node: Node, order: number, run: RunForecastFacts, assumptions: Assumptions, actualLinks: ReadonlyMap<string, readonly string[]>): PipelineForecastCard {
  const { card } = node;
  const actual = node.barrierAt ?? acceptedAt(card);
  const cancelled = card !== undefined && CLOSED.has(card.phase);
  const after = [...new Set([...node.after, ...actualLinks.get(node.id) ?? []])];
  return { id: node.id, stage_key: node.stage.key, plan_order: order, created_ms: String(card?.createdAt ?? run.startedAt ?? 0),
    after, required: node.required, visible: card !== undefined,
    steps: actual === null && !cancelled ? stepsFor(node, run, assumptions) : [],
    ...(actual === null ? {} : { actual_ms: String(actual) }), ...(cancelled && actual === null ? { cancelled: true } : {}) };
}

function poolsOf(run: RunForecastFacts, simulated: ReadonlySet<string> = new Set(), reserve = false): PipelineForecastPool[] {
  const { caps, outsideRelease } = run.resources;
  const held = (pool: keyof typeof outsideRelease) => outsideRelease[pool].filter(({ attemptId }) => !simulated.has(attemptId ?? "")).map(({ at, exhausted }) => {
    const time = reserve ? exhausted?.reserveAt ?? at : at;
    return time === null ? null : String(time);
  });
  return [
    { id: "authors", capacity: caps.authors, held_until_ms: held("authors") },
    { id: "reviewers", capacity: caps.reviewers, held_until_ms: held("reviewers") },
    { id: "merge", capacity: 1, held_until_ms: [] },
    ...run.stages.filter(stage => stage.kind !== "owner").map(stage => ({
      id: `stage:${stage.key}`, capacity: stage.parallel ?? null, held_until_ms: [],
    })),
  ];
}

function reserveInput(run: RunForecastFacts, input: PipelineForecastInput, reserves: StepAssumptions["reserves"], simulated: ReadonlySet<string>) {
  const external = Object.values(run.resources.outsideRelease).some(seats => seats.some(seat => !simulated.has(seat.attemptId ?? "")
    && seat.exhausted?.reserveAt !== undefined && seat.exhausted.reserveAt !== seat.at));
  if (!external && reserves.size === 0) return undefined;
  const cards = input.cards.map(card => {
    const estimate = reserves.get(card.id);
    if (estimate === undefined) return card;
    return { ...card, steps: card.steps.map(step => step.state === "running" ? { ...step, estimate } : step) };
  });
  const held = external ? poolsOf(run, simulated, true).slice(0, 2) : [];
  return { ...input, cards, pools: [...held, ...input.pools.slice(held.length)] };
}

function explained(cards: readonly PipelineForecastCard[]): string[] {
  const linksPerPath = cards.reduce((sum, card) => sum + card.steps.length, 0);
  const maxPaths = Math.floor(CARD_PATH_BUDGET / Math.max(1, linksPerPath));
  return cards.filter(card => card.visible).slice(0, maxPaths).map(card => card.id);
}

function buildRun(run: RunForecastFacts, sharedSeats: boolean) {
  const blockers: ForecastReason[] = [];
  const limits = new Set<string>();
  const reserves: StepAssumptions["reserves"] = new Map();
  const runningAttempts = new Set<string>();
  const links = new Map<string, string[]>();
  for (const { cardId, after } of run.links) {
    const row = links.get(cardId);
    if (row === undefined) links.set(cardId, [after]);
    else row.push(after);
  }
  for (const card of run.cards) {
    if (card.kind !== "conflict" || CLOSED.has(card.phase)) continue;
    const subject = run.routing?.work.get(card.cardId)?.subject;
    if (subject != null) links.set(subject, [...links.get(subject) ?? [], card.cardId]);
  }
  const assumptions = { blockers, limits, reserves, runningAttempts,
    occupied: sharedSeats && run.resources.occupied !== undefined ? new Set(run.resources.occupied) : undefined };
  const cards = graph(run).map((node, i) => coreCard(node, i, run, assumptions, links));
  const gate = runGate(run, blockers);
  return { ...assumptions, cards, gate };
}

const shared = (id: string) => id === "authors" || id === "reviewers";

function peerStep(step: PipelineForecastStep, id: (local: string) => string): PipelineForecastStep {
  const { gate, ...rest } = step;
  return { ...rest, needs: step.needs.map(pool => shared(pool) ? pool : id(pool)),
    ...(gate === undefined ? {} : { gate: { code: gate.code, until_ms: gate.until_ms } }) };
}

function forPeer(peer: RunForecastFacts) {
  const { cards, reserves, runningAttempts } = buildRun(peer, true);
  const id = (local: string) => `peer:${peer.runId}:${local}`;
  return {
    cards: cards.map(card => ({ ...card, id: id(card.id), campaign: peer.runId, required: false, visible: false,
      after: card.after.map(id), steps: card.steps.map(step => peerStep(step, id)) })),
    pools: poolsOf(peer).filter(pool => !shared(pool.id)).map(pool => ({ ...pool, id: id(pool.id) })),
    reserves: [...reserves].map(([card, estimate]) => [id(card), estimate] as const),
    runningAttempts,
  };
}

function campaign(run: RunForecastFacts) {
  const { author, review } = run.resources.lastLaunch ?? {};
  const turn = ([at, order]: readonly [number, number]) => [String(at), order] as const;
  return { id: run.runId, started_ms: String(run.startedAt ?? 0),
    ...(author === undefined ? {} : { last_author: turn(author) }),
    ...(review === undefined ? {} : { last_review: turn(review) }) };
}

export function pipelineInputs(run: RunForecastFacts, asOf: number, details: boolean, peers: readonly RunForecastFacts[] = []) {
  const other = run.readyAt !== null || run.state === "stopped" ? [] : peers
    .filter(peer => peer.runId !== run.runId && peer.state === "running" && peer.wait === null && peer.readyAt === null);
  const competing = other.map(forPeer);
  const { cards, gate, blockers, limits, reserves } = buildRun(run, competing.length > 0);
  const simulated = new Set(competing.flatMap(peer => [...peer.runningAttempts]));
  const competingPools = competing.flatMap(peer => peer.pools);
  const ownCards = competing.length === 0 ? cards : cards.map(card => ({ ...card, campaign: run.runId }));
  const input: PipelineForecastInput = {
    v: 1, as_of_ms: String(asOf), horizon_ms: HORIZON_MS,
    cards: [...ownCards, ...competing.flatMap(peer => peer.cards)], pools: [...poolsOf(run, simulated), ...competingPools],
    ...(competing.length === 0 ? {} : { focus_campaign: run.runId, campaigns: [run, ...other].map(campaign) }),
    ...(gate === undefined ? {} : { gate }),
    ...(run.readyAt === null ? {} : { ready_actual_ms: String(run.readyAt) }),
    ...(run.state === "stopped" ? { stopped: true } : {}),
    ...(details ? { explain_cards: explained(cards) } : {}),
  };
  const reserve = reserveInput(run, input, new Map([...reserves, ...competing.flatMap(peer => peer.reserves)]), simulated);
  return { input, blockers, limits, exhausted: new Set(reserves.keys()), reserve };
}
