import { z } from "zod";
import type { AbortSignalLike } from "../../ports/errors.ts";
import { PipelineForecastOutput, type PipelineForecastInput, type RustForecast, type SchedulePipeline } from "../../ports/pipeline-forecast.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import { readRoleNames } from "../view/pipeline-facts.ts";
import { estimateSlice, type EstimateSlice } from "./pipeline-estimates-read.ts";
import { readPipelineForecastFacts } from "./pipeline-facts.ts";
import { pendingRework } from "./pipeline-input-steps.ts";
import { pipelineInputs, type RunForecastFacts } from "./pipeline-inputs.ts";
import type { ForecastJournal } from "./pipeline-observations.ts";
import { forecastUnavailable, projectForecast, withPlanContext, withRunDeadline, type StepNames } from "./pipeline-output.ts";
import { readForecastRouting } from "./pipeline-route-read.ts";
import type { ForecastDetail, ForecastReason, ForecastRunView, PipelineForecastsView } from "./pipeline-view.ts";

const key = (value: unknown) => sha256Hex(canonicalJson(value));
const id = z.string().min(1).max(200);
export const PipelineForecastRequest = z.strictObject({ runIds: z.array(id).min(1).max(50), detailRunId: id.optional() })
  .refine(({ runIds, detailRunId }) => new Set(runIds).size === runIds.length && (detailRunId === undefined || runIds.includes(detailRunId)));
type Request = z.infer<typeof PipelineForecastRequest>;

interface ForecastServiceDeps {
  readonly uow: Pick<UnitOfWork, "read">;
  readonly now: () => number;
  readonly schedule: SchedulePipeline;
  readonly stopping?: () => boolean;
}

type Allowed = (reader: SqlReader, projectId: string) => boolean;
type Reply = { readonly ok: true; readonly value: PipelineForecastsView }
  | { readonly ok: false; readonly code: "invalid_input" | "forecast_stale" | "forecast_unavailable" };
const INVALID = { ok: false, code: "invalid_input" } as const;
const STALE = { ok: false, code: "forecast_stale" } as const;
const UNAVAILABLE = { ok: false, code: "forecast_unavailable" } as const;
const BROKEN = new Set(["limit_exceeded", "task_graph_corrupt", "invalid_input", "unsupported_version"]);
const CLOCK_REFRESH_MS = 60_000;

type History = ReturnType<typeof readPipelineForecastFacts>["history"];
type Details = Pick<ForecastDetail, "history" | "estimates">;
interface RunSlice {
  readonly run: RunForecastFacts;
  readonly detail?: Details;
}

interface Prepared extends RunSlice {
  readonly scopeKey: string;
  readonly input: PipelineForecastInput;
  readonly reserve?: PipelineForecastInput;
  readonly blockers: readonly ForecastReason[];
  readonly names: StepNames;
  readonly rework: ReadonlySet<string>;
  readonly cardLimits: ReadonlySet<string>;
  readonly exhausted: ReadonlySet<string>;
  readonly missingPlan: boolean;
}

interface Snapshot {
  readonly now: number;
  readonly seq: number;
  readonly runs: readonly RunSlice[];
  readonly peers: readonly RunForecastFacts[];
  readonly roles: ReadonlyMap<string, string>;
  readonly stamp: string;
  readonly factsKey: string;
  readonly journal: ForecastJournal;
  readonly estimates?: EstimateSlice;
}

function detailsFor(run: RunForecastFacts, history: History, versions: EstimateSlice): Details {
  return { estimates: versions.versions, history: history.filter(entry => entry.runId === run.runId).map(entry => ({
    cardId: entry.cardId, sampleCount: entry.samples.length, excluded: entry.excluded, unfinished: entry.unfinished,
  })) };
}

type Cursor = Pick<Snapshot, "journal" | "estimates">;
const cursorOf = (snapshot: Snapshot): Cursor | undefined => snapshot.journal.rows.length <= 20_000
  ? { journal: snapshot.journal, estimates: snapshot.estimates } : undefined;

const checkRoles = new Map([["imperium-reviewer", "ревью"], ["imperium-tester", "тестирования"]]);

function prepare({ run, detail }: RunSlice, now: number, roles: ReadonlyMap<string, string>, peers: readonly RunForecastFacts[]): Prepared {
  const { input, blockers, limits: cardLimits, exhausted, reserve } = pipelineInputs(run, now, detail !== undefined, peers);
  const scopeKey = key([run.runId, run.version, run.plans, run.cards.map(card => [card.cardId, card.rev, card.round]), run.links]);
  const names = new Map(run.stages.map(stage => [stage.key, (stage.verify ?? []).map(check =>
    check.kind === "agent" ? checkRoles.get(check.role) ?? roles.get(check.role) ?? check.role : check.kind === "quality" ? "качества" : "команд")]));
  const stages = new Map(run.stages.map(stage => [stage.key, stage]));
  const returned = new Set(run.cards.filter(card => {
    const stage = stages.get(card.stageKey);
    return card.returns > 0 || card.round > 1 || (stage !== undefined && pendingRework(stage, card));
  }).map(card => card.cardId));
  const rework = new Set(input.cards.filter(card => returned.has(card.id) &&
    card.steps.some(step => step.role === "author" && step.estimate !== null)).map(card => card.id));
  const missingPlan = run.stages.some(stage => stage.kind === "fanout" && !run.plans.some(plan => plan.fanoutKey === stage.key));
  return { run, scopeKey, input, blockers, names, rework, cardLimits, exhausted, missingPlan,
    ...(reserve ? { reserve } : {}), ...(detail ? { detail } : {}) };
}

function forecastFacts({ run, detail }: RunSlice) {
  const { ownerWaitMs: _ownerWaitMs, cards, routing, resources, ...stable } = run;
  const { outsideRelease, lastLaunch, ...settings } = resources;
  const turns = [lastLaunch?.author?.[0] ?? null, lastLaunch?.review?.[0] ?? null];
  const seats = [outsideRelease.authors, outsideRelease.reviewers].map(pool => pool.map(seat =>
    seat.exhausted === undefined ? seat : [seat.exhausted.workSince, seat.exhausted.limitAt]));
  const route = routing === undefined ? null : [routing.confirmedStage, routing.deadlineAt, [...routing.roles], [...routing.work]];
  const withoutLiveTime = cards.map(card => ({ ...card, steps: card.steps.map(step =>
    step.endedAt === null && step.measuredMs !== null ? { ...step, measuredMs: 0 } : step) }));
  return [stable, settings, turns, seats, withoutLiveTime, route, detail ?? null];
}

function scoped(reader: SqlReader, req: Request, allowed: Allowed, now: number, previous?: Cursor): Snapshot {
  const facts = readPipelineForecastFacts(reader, { runIds: req.runIds, asOfMs: now, allowed: project => allowed(reader, project),
    previous: previous?.journal, includePeers: true });
  const detail = facts.runs.find(run => run.runId === req.detailRunId);
  const estimates = detail === undefined ? undefined : estimateSlice(reader, detail.runId, facts.journal, previous?.estimates);
  const routing = readForecastRouting(reader, [...facts.runs, ...facts.peers]);
  const roles = facts.runs.length > 0 ? readRoleNames(reader) : new Map();
  const runs: RunSlice[] = facts.runs.map(run => ({ run: { ...run, routing: routing.get(run.runId) },
    ...(estimates?.runId === run.runId ? { detail: detailsFor(run, facts.history, estimates) } : {}) }));
  const peers = facts.peers.map(run => ({ ...run, routing: routing.get(run.runId) }));
  const all = [...runs, ...peers.map(run => ({ run }))];
  const requested = [...new Set(req.runIds)].sort();
  const factsKey = key([requested, runs.map(forecastFacts), peers.map(run => forecastFacts({ run })), [...roles]]);
  const stamp = key([factsKey, now, facts.seq, facts.journal.anchor, facts.journal.cut.origins,
    all.map(({ run }) => run.cards.map(card => card.steps.map(step => step.measuredMs)))]);
  return { now, seq: facts.seq, runs, peers, roles, stamp, factsKey, journal: facts.journal, ...(estimates ? { estimates } : {}) };
}

function replyOf(run: Prepared, ready: ForecastRunView["ready"], cardForecast: (id: string) => ForecastRunView["ready"]): ForecastRunView {
  const facts = run.run;
  const visible = new Set(facts.cards.filter(card => (!facts.finishStarted || card.started) && !["accepted", "cancelled", "archived"].includes(card.phase)).map(card => card.cardId));
  const queued = new Map<string, ForecastReason>();
  for (const id of facts.state === "running" ? facts.resources.seatQueue : []) {
    const cardId = visible.has(id) ? id : facts.routing?.work.get(id)?.subject;
    if (cardId != null && visible.has(cardId)) queued.set(cardId, { code: "seat_queue", cardId });
  }
  const withQueue = (forecast: ForecastRunView["ready"], seats: readonly ForecastReason[]) =>
    seats.length === 0 ? forecast : { ...forecast, blockers: [...forecast.blockers, ...seats] };
  return { runId: facts.runId, runRev: facts.runRev, version: facts.version, scopeKey: run.scopeKey,
    asOf: Number(run.input.as_of_ms), horizonMs: Number(run.input.horizon_ms), readySource: facts.readySource,
    ready: withQueue(ready, [...queued.values()]),
    cards: facts.cards.map(({ cardId, rev, round }) => {
      const seat = queued.get(cardId);
      return { cardId, rev, round, forecast: withQueue(cardForecast(cardId), seat ? [seat] : []) };
    }) };
}

function limited(input: PipelineForecastInput): boolean {
  return input.cards.length > 2_000 ||
    input.cards.reduce((n, card) => n + card.steps.length, 0) > 20_000 ||
    input.cards.reduce((n, card) => n + card.after.length, 0) > 20_000;
}

function coreCode(error: unknown): string {
  const code = error !== null && typeof error === "object" ? (error as { code?: string }).code : undefined;
  return code !== undefined && BROKEN.has(code) ? code : "forecast_unavailable";
}

function withWorkAssumptions(run: Prepared, raw: RustForecast, shown: ForecastRunView["ready"], cardId?: string): ForecastRunView["ready"] {
  const value = [shown.p50, shown.p90, shown.conditional?.p50, shown.conditional?.p90].some(pos => pos?.status === "value");
  if (!value) return shown;
  const outside = run.run.resources.outsideRelease;
  const path = [raw.p50, raw.p90].flatMap(pos => pos.status === "value" ? pos.path ?? [] : []);
  const onPath = path.flatMap(({ delay }) => delay?.pool_id === "authors" || delay?.pool_id === "reviewers"
    ? outside[delay.pool_id].filter(seat => seat.at === Number(delay.until_ms) || seat.exhausted?.reserveAt === Number(delay.until_ms)) : []);
  const includes = (ids: ReadonlySet<string>) => (cardId === undefined ? ids.size > 0 : ids.has(cardId))
    || path.some(({ card_id }) => ids.has(card_id));
  const assumptions = [...shown.assumptions];
  if (includes(run.cardLimits) || onPath.some(seat => seat.byLimit)) assumptions.push("card_time_limit");
  if (includes(run.exhausted) || onPath.some(seat => seat.exhausted)) assumptions.push("estimate_exceeded");
  return { ...shown, assumptions };
}

function withReserve(middle: RustForecast, reserve: RustForecast): RustForecast {
  const conditions = middle.conditional?.conditions ?? reserve.conditional?.conditions;
  const conditional = conditions ? { conditions, p50: middle.conditional?.p50 ?? middle.p50,
    p90: reserve.conditional?.p90 ?? reserve.p90 } : undefined;
  const method = reserve.method === "point" && middle.p50.status === "value" && reserve.p90.status === "value"
    && middle.p50.remaining_ms !== reserve.p90.remaining_ms ? "exact" : reserve.method;
  return { ...middle, p90: reserve.p90, ...(conditional ? { conditional } : {}), method };
}

async function scheduleResult(input: PipelineForecastInput, schedule: SchedulePipeline) {
  const out = PipelineForecastOutput.parse(await schedule(input));
  if (out.as_of_ms !== input.as_of_ms || out.horizon_ms !== input.horizon_ms || out.ready.target !== "result_ready") return undefined;
  const visible = new Set(input.cards.filter(card => card.visible).map(card => card.id));
  const cards = new Map(out.cards.map(({ card_id, forecast }) => [card_id, forecast]));
  if (cards.size !== out.cards.length || cards.size !== visible.size || out.cards.some(row => !visible.has(row.card_id) || row.forecast.target !== "accepted")) return undefined;
  return { out, cards };
}

async function calculate(run: Prepared, schedule: SchedulePipeline): Promise<ForecastRunView> {
  const failed = (code: string) => replyOf(run, forecastUnavailable("result_ready", code), () => forecastUnavailable("accepted", code));
  if (limited(run.input)) return failed("limit_exceeded");
  try {
    const middle = await scheduleResult(run.input, schedule);
    if (middle === undefined) return failed("forecast_unavailable");
    const reserve = run.reserve === undefined ? middle : await scheduleResult(run.reserve, schedule);
    if (reserve === undefined) return failed("forecast_unavailable");
    const { out, cards } = middle;
    const positions = (first: RustForecast, second: RustForecast) => middle === reserve ? first : withReserve(first, second);
    const now = Number(out.as_of_ms);
    const deadline = run.run.pausedAt === null ? run.run.routing?.deadlineAt ?? null : null;
    const rawReady = positions(out.ready, reserve.out.ready);
    const projected = projectForecast(rawReady, now, run.blockers, run.detail, run.names);
    const ready = run.run.finishStarted ? forecastUnavailable("result_ready", "finish_started") : withRunDeadline(withPlanContext(projected, run.missingPlan, run.rework.size > 0), rawReady, deadline, now);
    const explained = new Set(run.input.explain_cards);
    return replyOf(run, withWorkAssumptions(run, rawReady, ready), cardId => {
      const raw = positions(cards.get(cardId)!, reserve.cards.get(cardId)!);
      const forecast = projectForecast(raw, now, run.blockers, cardDetail(run, cardId), run.names);
      const shown = withWorkAssumptions(run, raw, withPlanContext(forecast, false, run.rework.has(cardId)), cardId);
      if (!run.detail || explained.has(cardId) || !canShowPath(shown)) return shown;
      return { ...shown, gaps: [...shown.gaps, { code: "path_detail_limited" }] };
    });
  } catch (error) {
    return failed(coreCode(error));
  }
}

const canShowPath = (shown: ForecastRunView["ready"]): boolean => shown.p50.status === "value" || shown.p90.status === "value";

function cardDetail(run: Prepared, cardId: string): Details | undefined {
  if (!run.detail) return undefined;
  const card = run.run.cards.find(item => item.cardId === cardId);
  const plans = new Set(run.run.plans.filter(plan => plan.fanoutKey === card?.stageKey).map(plan => plan.stageKey));
  return { history: run.detail.history.filter(row => row.cardId === cardId),
    estimates: run.detail.estimates.filter(row => row.planKey === card?.planKey && plans.has(row.stageKey)) };
}

async function runBatch(snapshot: Snapshot, schedule: SchedulePipeline, aborted: () => boolean): Promise<PipelineForecastsView> {
  const forecasts: ForecastRunView[] = [];
  const peers = [...snapshot.runs.map(slice => slice.run), ...snapshot.peers];
  for (const run of snapshot.runs) {
    if (aborted()) break;
    forecasts.push(await calculate(prepare(run, snapshot.now, snapshot.roles, peers), schedule));
  }
  return { now: snapshot.now, seq: snapshot.seq, forecasts };
}

/** Тот же расчёт для проверенного сценария на уже прочитанном срезе. */
export async function forecastScenario(run: RunForecastFacts, asOf: number, schedule: SchedulePipeline, peers: readonly RunForecastFacts[] = []) {
  return (await calculate(prepare({ run }, asOf, new Map(), peers), schedule)).ready;
}

/** Один ограниченный срез на запуск панели. Право и свежесть подтверждаются заново для любого ответа, в том числе из кэша. */
export function createPipelineForecastService(deps: ForecastServiceDeps) {
  let previous: Cursor | undefined;
  const cache = new Map<string, PipelineForecastsView>();

  function remember(snapshot: Snapshot, value: PipelineForecastsView): void {
    if (value.forecasts.some(run => run.ready.gaps.some(reason => reason.code === "forecast_unavailable"))) return;
    if (canonicalJson(value).length > 2_000_000) return;
    cache.delete(snapshot.factsKey);
    cache.set(snapshot.factsKey, value);
    if (cache.size > 4) cache.delete(cache.keys().next().value!);
  }

  const read = async (raw: unknown, allowed: Allowed, signal?: Pick<AbortSignalLike, "aborted">): Promise<Reply> => {
    const req = PipelineForecastRequest.safeParse(raw);
    if (!req.success) return INVALID;
    const aborted = () => signal?.aborted === true || deps.stopping?.() === true;
    const take = (now: number, prior = previous) => deps.uow.read(reader => scoped(reader, req.data, allowed, now, prior));
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (aborted()) return STALE;
        const before = take(deps.now());
        const cached = cache.get(before.factsKey);
        if (cached && before.now >= cached.now && before.now - cached.now < CLOCK_REFRESH_MS) {
          previous = cursorOf(before);
          return { ok: true, value: { ...cached, now: before.now, seq: before.seq } };
        }
        const value = await runBatch(before, deps.schedule, aborted);
        if (aborted()) return STALE;
        const after = take(before.now, before);
        previous = cursorOf(after);
        if (after.stamp !== before.stamp) continue;
        remember(after, value);
        return { ok: true, value };
      }
      return STALE;
    } catch {
      return UNAVAILABLE;
    }
  };

  return { read };
}
