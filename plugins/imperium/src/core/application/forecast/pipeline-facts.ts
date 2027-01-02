import { isFinishStartedPause } from "../../domain/pipeline-launch.ts";
import { readPerformancePlan } from "../../storage/pipeline-performance-plan.ts";
import { wholeCheckOf } from "../../storage/pipeline-whole-check.ts";
import { appliedPlan } from "../../storage/applied-pipeline-change.ts";
import { isChangeWork } from "../../domain/pipeline-change.ts";
import { z } from "zod";
import { captureJournalFence } from "../../storage/journal-cut.ts";
import { lastSeatTurns, seatHolders, type SeatTurns } from "../../storage/pipeline-seats.ts";
import { forecastLimits, limitedProviders, waitingOnLimit } from "../../storage/provider-limits.ts";
import { readActiveChangeChoices } from "../../storage/product-question-read.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { storedLimit } from "../team/team-limits.ts";
import { readFactSets, readRunRecord, readVersionBody, type CardFactSet, type CardRecord, type RunRecord, type VersionBody } from "../view/pipeline-facts.ts";
import { cardSteps } from "./pipeline-steps.ts";
import { readForecastJournal, type ForecastJournal } from "./pipeline-observations.ts";
import { cardTimeLimit, exhaustedRemaining, type SeatRelease } from "./pipeline-seat-time.ts";

export { measuredDuration, type StepFact } from "./pipeline-steps.ts";
interface Options {
  readonly runIds: readonly string[];
  readonly asOfMs: number;
  readonly allowed: (projectId: string) => boolean;
  readonly previous?: ForecastJournal;
  readonly ignoreOwnAnalysis?: true;
  readonly includePeers?: true;
}

/** Недоступная заявка не попадает в прогноз. Из общих мест наружу выходит только время освобождения. */
function allowedRuns(reader: SqlReader, options: Options): RunRecord[] {
  const wanted = [...new Set(options.runIds)].sort();
  const candidates = reader.all<{ id: string; project: string }>(`SELECT r.campaign_id AS id, c.project_id AS project
    FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id JOIN json_each(?) j ON j.value = r.campaign_id
    WHERE r.created_at <= ? ORDER BY r.campaign_id`, [JSON.stringify(wanted), options.asOfMs]);
  return candidates.flatMap(candidate => options.allowed(candidate.project) ? readRunRecord(reader, candidate.id) ?? [] : []);
}

function readablePeers(reader: SqlReader, options: Options): RunRecord[] {
  const rows = reader.all<{ id: string; project: string }>(`SELECT r.campaign_id AS id, c.project_id AS project
    FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
    WHERE r.created_at <= ? AND r.state = 'running' AND r.wait_reason IS NULL
      AND r.campaign_id NOT IN (SELECT value FROM json_each(?)) ORDER BY r.campaign_id`,
  [options.asOfMs, JSON.stringify(options.runIds)]);
  return rows.flatMap(row => options.allowed(row.project) ? readRunRecord(reader, row.id) ?? [] : []);
}

const seconds = z.number().int().min(1).max(31_536_000);
const triple = z.tuple([seconds, seconds, seconds]).refine(([a, b, c]) => a <= b && b <= c);
const Plan = z.object({ cards: z.array(z.object({ key: z.string(), after: z.array(z.string()), label: z.string().nullish(), role: z.string().nullish(),
  estimate: z.object({ author: triple.nullish(), verify: z.array(triple.nullable()).nullish(), finish: triple.nullish() }).nullish().catch(undefined),
})) });

function plansOf(reader: SqlReader, version: VersionBody, facts: CardFactSet, asOfMs: number) {
  const accepted = facts.cards.filter(card => card.phase === "accepted" && (facts.accepted.get(card.task_id) ?? Infinity) <= asOfMs);
  const ids = JSON.stringify(accepted.map(card => card.task_id));
  const plans = reader.all<{ task_id: string; campaign_id: string; stage_key: string; plan_round: number; head_commit: string | null; plan_json: string }>(`
    SELECT c.task_id,c.campaign_id,c.stage_key,c.plan_round,c.head_commit,c.plan_json
    FROM pipeline_card c JOIN json_each(?) j ON j.value = c.task_id WHERE c.plan_round = c.round AND c.plan_json IS NOT NULL ORDER BY c.no`, [ids]);
  const latest = new Map(plans.map(row => [row.stage_key, row]));
  return [...latest.values()].flatMap(row => {
    const effective = appliedPlan(reader, row.campaign_id, { taskId: row.task_id, round: row.plan_round, head: row.head_commit }, asOfMs);
    if (effective === null) return [];
    const data = Plan.safeParse(effective ? { cards: effective.plan } : JSON.parse(row.plan_json));
    const at = version.stages.findIndex(stage => stage.key === row.stage_key);
    const next = at < 0 ? undefined : version.stages[at + 1];
    return data.success ? [{ planTaskId: row.task_id, planRound: row.plan_round, stageKey: row.stage_key,
      fanoutKey: next?.kind === "fanout" ? next.key : null, cards: data.data.cards }] : [];
  });
}

function currentWait(card: CardRecord, asOfMs: number) {
  if (["accepted", "archived", "cancelled"].includes(card.phase)) return null;
  if (card.wait_reason === null || card.wait_since === null || card.wait_since > asOfMs) return null;
  if (card.asked_round !== card.round && card.wait_reason !== "run_stalled") return null;
  const params = card.wait_params_json ? JSON.parse(card.wait_params_json) as { productChoice?: number } : null;
  return { reason: card.wait_reason, since: card.wait_since, until: null,
    ...(params?.productChoice === 1 ? { productChoice: true as const } : {}) };
}

function currentAttempts(reader: SqlReader, runIds: readonly string[]) {
  return new Map(reader.all<{ task_id: string; attempt_id: string | null; queued: number }>(`SELECT c.task_id,
    t.current_attempt_id AS attempt_id, m.key IS NOT NULL AS queued
    FROM pipeline_card c JOIN task t ON t.id = c.task_id LEFT JOIN meta m ON m.key = 'watch:queued:' || t.current_attempt_id
    JOIN json_each(?) j ON j.value = c.campaign_id`, [JSON.stringify(runIds)]).map(row => [row.task_id, row]));
}

type Holder = ReturnType<typeof seatHolders>[number];
type Pools = { readonly authors: readonly Holder[]; readonly reviewers: readonly Holder[] };
type Outside = { readonly authors: readonly SeatRelease[]; readonly reviewers: readonly SeatRelease[] };

function outsideOf(runId: string, pools: Pools, releases: ReadonlyMap<string, SeatRelease>, ignoreOwnAnalysis: boolean): Outside {
  const outside = (holders: readonly Holder[]) => holders.filter(holder => holder.runId !== runId || (!ignoreOwnAnalysis && isChangeWork(holder))).slice(0, 2_000)
    .map(holder => ({ ...releases.get(holder.attemptId) ?? { at: null }, attemptId: holder.attemptId }));
  return { authors: outside(pools.authors), reviewers: outside(pools.reviewers) };
}

function resourcesOf(reader: SqlReader, runId: string, asOfMs: number, outsideRelease: Outside) {
  const queue = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [`pipeline:seat-queue:${runId}`])?.value;
  return { caps: { authors: storedLimit(reader, "executors").value, reviewers: storedLimit(reader, "reviewers").value },
    outsideRelease,
    seatQueue: queue === undefined ? [] : JSON.parse(queue) as string[],
    halted: [...limitedProviders(reader, asOfMs, runId)].sort(),
    providerLimits: forecastLimits(reader, runId).filter(limit => limit.rejectedAt <= asOfMs).map(limit => ({
      provider: limit.provider, since: limit.rejectedAt, until: waitingOnLimit(reader, limit) ? null : limit.until,
    })).filter(limit => limit.until === null || limit.until > asOfMs),
  };
}

function readyOf(run: RunRecord, waits: NonNullable<ForecastJournal["rows"][number]["wait"]>[], asOfMs: number) {
  const endedAt = run.ended_at !== null && run.ended_at <= asOfMs ? run.ended_at : null;
  const closed = waits.filter(wait => wait.scope === "run" && wait.before?.reason === "result_ready" && wait.after === null && wait.at === endedAt).at(-1);
  const offered = (run.wait_reason === "result_ready" ? run.wait_since : null) ?? (run.state === "done" ? closed?.before?.since ?? null : null);
  const exact = run.state !== "stopped" && offered !== null && offered <= asOfMs ? offered : null;
  const readyAt = exact ?? (run.state === "done" ? endedAt : null);
  return { readyAt, readySource: exact !== null ? "result_ready" as const : readyAt !== null ? "done" as const : null,
    endedAt, ownerWaitMs: exact === null ? null : Math.max(0, (endedAt ?? asOfMs) - exact) };
}

function performanceStartedAt(reader: SqlReader, runId: string, asOfMs: number): number | undefined {
  return reader.get<{ updated_at: number }>(
    "SELECT updated_at FROM meta WHERE key = ? AND updated_at <= ?", [`pipeline:check-starts:run:${runId}:`, asOfMs],
  )?.updated_at;
}

function runFacts(reader: SqlReader, run: RunRecord, version: VersionBody, facts: CardFactSet, journal: ForecastJournal,
  attempts: ReturnType<typeof currentAttempts>, outside: Outside, occupied?: readonly string[], lastLaunch?: SeatTurns, changeChoiceAt?: number) {
  const runId = run.campaign_id;
  const { asOfMs } = journal.cut;
  const own = journal.rows.filter(event => event.runId === runId);
  const waits = own.flatMap(event => event.wait ?? []);
  const events = own.flatMap(event => event.task ?? []);
  const plans = plansOf(reader, version, facts, asOfMs);
  const cards = facts.cards.filter(card => !isChangeWork(card) && card.kind !== "verify" && card.task_created <= asOfMs).map(card => {
    const steps = cardSteps(card, version.stages.find(stage => stage.key === card.stage_key), facts, events, waits, asOfMs);
    const acceptedAt = facts.accepted.get(card.task_id);
    return { cardId: card.task_id, rev: card.card_rev, round: card.round, kind: card.kind, stageKey: card.stage_key,
      ...(card.started || card.kind === "conflict" ? { started: true as const } : {}),
      planKey: card.plan_key, label: card.label, no: card.no, createdAt: card.task_created, phase: card.phase, returns: card.returns,
      acceptedAt: acceptedAt !== undefined && acceptedAt <= asOfMs ? acceptedAt : null, wait: currentWait(card, asOfMs),
      provider: card.assigned_provider ?? null, model: card.assigned_model ?? null, executionState: card.execution_state, steps,
      currentAttemptId: attempts.get(card.task_id)?.attempt_id ?? null,
      bbQueue: attempts.get(card.task_id)?.queued === 1 || facts.cards.some(work => work.kind === "verify" && work.subject_task_id === card.task_id
        && work.round === card.round && attempts.get(work.task_id)?.queued === 1),
    };
  });
  const resources = { ...resourcesOf(reader, runId, asOfMs, outside), ...(occupied === undefined ? {} : { occupied }),
    ...(lastLaunch === undefined ? {} : { lastLaunch }) };
  const changeWaitSince = changeChoiceAt !== undefined && changeChoiceAt <= asOfMs ? changeChoiceAt : undefined;
  const settled = readyOf(run, waits, asOfMs);
  const ready = changeWaitSince === undefined ? settled : { ...settled, readyAt: null, readySource: null, ownerWaitMs: null };
  const performance = readPerformancePlan(reader, runId, asOfMs);
  const finalBenchmark = performance !== undefined && !performance.onEachCard;
  const measured = finalBenchmark ? wholeCheckOf(reader, runId) : undefined;
  const performanceStarted = finalBenchmark && run.state === "running" ? performanceStartedAt(reader, runId, asOfMs) : undefined;
  return { runId, projectId: run.project_id,
    ...(performanceStarted === undefined ? {} : { performanceSpent: asOfMs - performanceStarted }),
    ...(performance && (!measured || measured.outcome === "fail" || (measured.quality?.endedAt ?? ready.readyAt ?? Infinity) > asOfMs) ? { performance } : {}), runRev: run.rev, version: run.version, pipelineId: run.pipeline_id, state: run.state,
    ...(run.finish_started || (run.state === "paused" && isFinishStartedPause(run.wait_reason)) ? { finishStarted: true as const } : {}),
    stageKey: run.stage_key, startedAt: run.started_at, ...ready, stages: version.stages, cards, plans,
    ...(changeWaitSince === undefined ? {} : { changeWaitSince }),
    links: facts.links.map(link => ({ cardId: link.task_id, after: link.depends_on_task_id })), resources, waits,
    pausedAt: run.paused_at, wait: run.wait_reason === null || run.state === "stopped" || run.state === "done"
      ? null : { reason: run.wait_reason, since: run.wait_since, until: null },
  };
}

function historyOf(runs: readonly ReturnType<typeof runFacts>[]) {
  return runs.flatMap(run => run.cards.map(card => ({
    runId: run.runId, projectId: run.projectId, pipelineId: run.pipelineId, version: run.version,
    stageKey: card.stageKey, cardId: card.cardId, label: card.label,
    samples: card.steps.filter(step => card.acceptedAt !== null && step.outcome === "pass" && step.measuredMs !== null && step.round !== null),
    excluded: card.steps.filter(step => step.endedAt !== null && (card.acceptedAt === null || step.outcome !== "pass" || step.measuredMs === null || step.round === null)).length,
    unfinished: card.steps.filter(step => step.endedAt === null).length,
  })));
}

type SeatContext = {
  readonly cards: ReadonlyMap<string, CardRecord>; readonly facts: CardFactSet; readonly version: VersionBody;
  readonly plans: ReturnType<typeof plansOf>; readonly now: number;
  readonly events: Parameters<typeof cardSteps>[3]; readonly waits: Parameters<typeof cardSteps>[4];
};

function upperBound(plans: SeatContext["plans"], card: CardRecord, step: number | null): number {
  const plan = plans.find(plan => plan.fanoutKey === card.stage_key);
  const estimate = plan?.cards.find(position => position.key === card.plan_key)?.estimate;
  const triple = step === null ? estimate?.author : estimate?.verify?.[step];
  return (triple?.[2] ?? 0) * 1000;
}

function holderRelease(holder: Holder, context: SeatContext): SeatRelease {
  if (holder.attempt === "awaiting_input") return { at: null };
  const { cards, facts, version, plans, events, waits, now } = context;
  const work = cards.get(holder.taskId);
  if (work === undefined || currentWait(work, now)) return { at: null };
  const card = work.subject_task_id ? cards.get(work.subject_task_id) : work;
  if (card === undefined || currentWait(card, now)) return { at: null };
  const stage = version.stages.find(stage => stage.key === card.stage_key);
  const steps = cardSteps(card, stage, facts, events, waits, now);
  const step = steps.find(step => step.attemptId === holder.attemptId && step.endedAt === null);
  if (step?.measuredMs == null) return { at: null };
  return releaseAt(now, step.measuredMs, stage?.cardMinutes, upperBound(plans, card, step.step));
}

function releaseAt(now: number, spent: number, minutes: number | undefined, upper: number): SeatRelease {
  // Из чужой оценки берём верхний остаток, без карточки и её шагов в графе этой заявки.
  if (upper > spent) return { at: now + upper - spent };
  const limit = cardTimeLimit(minutes, spent);
  if (limit === undefined) return { at: null };
  if (upper === 0) return { at: now + limit - spent, byLimit: true };
  const [middle, reserve] = exhaustedRemaining(spent, limit - spent);
  return { at: now + middle, exhausted: { reserveAt: now + reserve, limitAt: now - spent + limit, workSince: now - spent } };
}

function seatReleases(reader: SqlReader, holders: readonly Holder[], groups: ReadonlyMap<string, CardFactSet>, journal: ForecastJournal) {
  const byRun = new Map<string, Holder[]>();
  for (const holder of holders) {
    if (holder.runId === null) continue;
    const sameRun = byRun.get(holder.runId);
    if (sameRun === undefined) byRun.set(holder.runId, [holder]);
    else sameRun.push(holder);
  }
  const releases = new Map<string, SeatRelease>();
  const now = journal.cut.asOfMs;
  for (const [runId, seats] of byRun) {
    const run = readRunRecord(reader, runId);
    const facts = groups.get(runId);
    if (run === undefined || facts === undefined) continue;
    // Чужая заявка отдаёт только время освобождения. Её повреждённые факты не ломают читаемую заявку.
    try {
      const version = readVersionBody(reader, run);
      const observed = journal.rows.filter(event => event.runId === runId);
      const context = { cards: new Map(facts.cards.map(card => [card.task_id, card])), facts, version,
        plans: plansOf(reader, version, facts, now), now,
        events: observed.flatMap(event => event.task ?? []), waits: observed.flatMap(event => event.wait ?? []) };
      for (const holder of seats) releases.set(holder.attemptId, holderRelease(holder, context));
    } catch { /* Место остаётся занятым без даты освобождения. */ }
  }
  return releases;
}

export function readPipelineForecastFacts(reader: SqlReader, options: Options) {
  const runs = allowedRuns(reader, options);
  const ids = runs.map(run => run.campaign_id);
  const peers = options.includePeers && ids.length > 0 ? readablePeers(reader, options) : [];
  const simulated = [...ids, ...peers.map(run => run.campaign_id)];
  const pools = { authors: ids.length === 0 ? [] : seatHolders(reader, "", "author"),
    reviewers: ids.length === 0 ? [] : seatHolders(reader, "", "review") };
  const holders = [...pools.authors, ...pools.reviewers].filter(holder => ids.length > 1 || holder.runId !== ids[0] || isChangeWork(holder));
  const factIds = [...new Set([...simulated, ...holders.flatMap(holder => holder.runId ?? [])])].sort();
  const groups = readFactSets(reader, factIds, "rows");
  const tasks = new Map([...groups.values()].flatMap(facts => facts.cards.map(card => [card.task_id, card.campaign_id] as const)));
  const attempts = currentAttempts(reader, simulated);
  const fence = captureJournalFence(reader, options.asOfMs, options.previous);
  const journal = readForecastJournal(reader, fence, factIds, tasks, options.previous);
  const releases = seatReleases(reader, holders, groups, journal);
  const occupied = new Map<string, string[]>();
  for (const seat of [...pools.authors, ...pools.reviewers]) {
    if (seat.runId === null || isChangeWork(seat)) continue;
    const list = occupied.get(seat.runId) ?? [];
    list.push(seat.attemptId);
    occupied.set(seat.runId, list);
  }
  const turns = options.includePeers ? lastSeatTurns(reader, simulated, options.asOfMs) : undefined;
  const choices = readActiveChangeChoices(reader, options.ignoreOwnAnalysis ? peers.map(run => run.campaign_id) : simulated);
  const read = (run: RunRecord) => runFacts(reader, run, readVersionBody(reader, run), groups.get(run.campaign_id)!, journal, attempts,
    outsideOf(run.campaign_id, pools, releases, options.ignoreOwnAnalysis === true), options.includePeers ? occupied.get(run.campaign_id) ?? [] : undefined,
    turns?.get(run.campaign_id), choices.get(run.campaign_id));
  const facts = runs.map(read);
  const competing = peers.flatMap(run => {
    try { return [read(run)]; }
    catch { return []; }
  });
  return { ...fence.cut, journal, runs: facts, peers: competing, history: historyOf(facts) };
}
