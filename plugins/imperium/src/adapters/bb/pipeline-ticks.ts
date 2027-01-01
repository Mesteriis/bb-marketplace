import { renderDigest } from "../../../assets/imperium-check.mjs";
import { requestStop } from "../../core/orchestration/stop/request-stop.ts";
import { INTRODUCTION_PIPELINE } from "../../core/domain/introduction.ts";
import { activeRequestBinding, introductionBindingId, introductionBindingLost, readIntroductionOptions } from "../../core/storage/pipeline-introduction.ts";
import { mapRefreshMayRun } from "../../core/storage/project-map-refresh.ts";
import { projectMapCheck } from "../../core/storage/project-map-brief.ts";
import { refreshProjectMapWork } from "./project-map-refresh.ts";
import { damagedChange } from "../../core/storage/applied-pipeline-change.ts";
import { holdDamagedChange } from "../../core/orchestration/pipeline/change-analysis.ts";
import { holdLostIntroduction } from "../../core/orchestration/pipeline/introduction.ts";
import { analysisImpact, nextChangeAnalysis } from "../../core/storage/pipeline-change-analysis.ts";
import { inChangeOrder } from "./pipeline-change-order.ts";
import { watchChangeIntake } from "./pipeline-change-wake.ts";
// К6 (T1575, design.md §5): порты исполнителя конвейера и его такты. Шаг зовётся после изменения заявки или задач её
// карточек, после событий тредов и раз в минуту; проходы идут по одному. Команды уходят в приложение со свидетельством
// политики `pipeline`; сигнал окну после записи даёт само хранилище (`pipeline-signal.ts`).
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { ChannelEvidence, CommandScope } from "../../core/application/envelope.ts";
import type { Result } from "../../core/application/result.ts";
import type { Issue } from "../../core/application/transports/actor-resolution.ts";
import type { RepoRefusal } from "../../core/application/projects/repo-refusals.ts";
import { readPipelineProfile } from "../../core/application/ops/pipeline-profiles.ts";
import { executorLimit, reviewerLimit } from "../../core/application/team/team-limits.ts";
import type { ExecutorPin } from "../../core/orchestration/assignment/executor-identity.ts";
import { drive, type DriverCommand, type DriverPorts, type DriverResult, type Machine } from "../../core/orchestration/pipeline/driver.ts";
import { cancelCheckStarts, recordCheckBoot } from "../../core/orchestration/pipeline/check-attempts.ts";
import { launchSweep, type LaunchSweep } from "../../core/orchestration/pipeline/fair-seats.ts";
import { PIPELINE_TICK_MS } from "../../core/orchestration/pipeline/stall-rule.ts";
import { closeAbandonedAttempts } from "../../core/orchestration/pipeline/abandoned-attempts.ts";
import { LAUNCH_ISSUE, settleLaunchIssues, supervise, superviseManual, type WatchPorts } from "../../core/orchestration/pipeline/watch.ts";
import { startWorkSampling } from "../../core/orchestration/pipeline/work-time.ts";
import { ACTIVITY_CHANNEL } from "./executor-attention.ts";
import type { QualityDriverPort } from "../../core/orchestration/pipeline/quality-check.ts";
import { limitedProviders } from "../../core/storage/provider-limits.ts";
import { encodeUuidV7 } from "../../core/domain/ids.ts";
import { takeDue } from "../../core/orchestration/pipeline/refusals.ts";
import { stoppedMainRecovery } from "../../core/orchestration/pipeline/main-thread.ts";
import { readRun, readRuns, touchRun } from "../../core/orchestration/pipeline/store.ts";
import { queueTidy } from "../../core/orchestration/pipeline/tidy.ts";
import type { RustCorePort } from "../../core/domain/dependencies.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { safeLog } from "./events.ts";
import { introductionSource, pipelineBlob, pipelineFile, pipelinePassportFiles, projectSource, type ProjectSource } from "./pipeline-files.ts";
import { createResultFileVerifier } from "./pipeline-artifacts.ts";
import { reconcileTidy } from "./tidy-reconcile.ts";
import { tidyRefs } from "./pipeline-tidy-refs.ts";
import { retryWaker } from "./pipeline-retries.ts";
import { pipelineCheckAllowed } from "./pipeline-quality-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { mainThreads } from "./main-thread.ts";
import { HostRepoRefusalSchema, repoFactsContract } from "./projects-repo-facts-host.ts";
import { preparePlanReviewReference } from "./plan-review-reference.ts";
import { createRequestBranch } from "./request-branch.ts";
import { retryAlarm } from "./retry-alarm.ts";
import { rememberedEnvironment } from "../../core/orchestration/pipeline/thread-environment.ts";
import { liveTurnEnded, turnStates, threadWatchReads } from "./pipeline-thread-reads.ts";
import { pipelineUsageBackfill } from "./pipeline-usage.ts";
import { changeReviewer } from "./pipeline-change-analysis.ts";
import { pipelineMonitorStarted, pipelinePass, startPipelineMonitor } from "./pipeline-monitor.ts";
import { drainPipeline, whileLoaded } from "./pipeline-lifetime.ts";
import { pipelineHostProgress } from "./pipeline-host-progress.ts";
import { graphJobsOnMachine } from "./code-graph/jobs.ts";
import { schemeGraphOnMachine } from "./code-graph/scheme-machine.ts";
import type { SchedulePipeline } from "../../core/ports/pipeline-forecast.ts";

/** Как скоро такт замечает команду владельца или инструмент агента. */
const WATCH_MS = 1_000;
const HOST_MS = 30_000;
const PROJECT_RETRY_MS = 5_000;
/** Заявки, по которым шаг что-то делает: `backlog`, `stopped` и `done` действий не дают. */
const LIVE_RUNS = ["running", "paused", "waiting_owner"] as const;
const EVENTS = ["thread.idle", "thread.failed", "experimental_thread.settled", "interaction.pending", "thread.active", "thread.archived", "thread.deleted"] as const;

type Execute = (raw: unknown, evidence: ChannelEvidence, cancelled?: () => boolean, bb?: TransportsContext["bb"]) => Result | Promise<Result>;

export interface CommandWiring {
  /** Выпуск свидетельства политики `pipeline`; связывает его композиция. */
  readonly issue: () => Issue;
  readonly execute: Execute;
  /** Операции, перед которыми читается хост: у них свой маршрут. */
  readonly routes: Readonly<Record<string, Execute>>;
  readonly preparePlanReview?: ReturnType<typeof preparePlanReviewReference>;
  readonly stopped?: () => boolean;
  readonly bb?: TransportsContext["bb"];
  now(): number;
}

function commandReason(error: Result["error"]): string | undefined {
  const reason = error?.params["reason"];
  if (error?.code === "attempt_still_open") {
    const activity = error.params["activity"];
    if (activity === "background") return "previous_thread_background";
    if (activity === "stopping" || error.params["state"] === "stop_requested") return "previous_thread_stopping";
  }
  return typeof reason === "string" ? reason : undefined;
}

export function pipelineCommand({ issue, execute, routes, now, stopped, bb, preparePlanReview }: CommandWiring): DriverPorts["command"] {
  return async ({ name, scope, payload, commandId, expectedRev, stopped: stepStopped }: DriverCommand): Promise<DriverResult> => {
    if (stopped?.() || stepStopped?.()) return { ok: false, code: "pipeline_unloaded" };
    const issued = issue();
    if (!issued.ok) return { ok: false, code: "permission_denied" };
    if (name === "attempt.start" && preparePlanReview) {
      const refused = await preparePlanReview(scope, stepStopped);
      if (refused || stopped?.() || stepStopped?.()) return { ok: false, code: refused ?? "pipeline_unloaded", retryable: true };
    }
    const envelope = {
      command_id: commandId, name, scope: scope as CommandScope, payload, ...(expectedRev === undefined ? {} : { expected_rev: expectedRev }),
      issued_at: now(), correlation_id: commandId,
    };
    const run = routes[name] ?? execute;
    const cancelled = stepStopped ?? stopped;
    const result = await (cancelled === undefined ? run(envelope, issued.evidence) : run(envelope, issued.evidence, cancelled, bb));
    if (result.status === "ok" || result.status === "accepted_pending") return { ok: true, refs: result.entity_refs };
    const reason = commandReason(result.error);
    return { ok: false, code: result.error?.code ?? result.status, ...(reason === undefined ? {} : { reason }),
      ...(result.error?.retryable || result.status === "unknown" ? { retryable: true } : {}) };
  };
}

const Head = z.object({ ok: z.literal(true), headCommit: z.string().min(1) });

function machineFacts(raw: unknown, source: ProjectSource): Machine | RepoRefusal | undefined {
  const facts = Head.safeParse(raw);
  if (facts.success) return { hostId: source.hostId, repository: source.path, head: facts.data.headCommit };
  const denial = HostRepoRefusalSchema.safeParse(raw);
  if (!denial.success) return undefined;
  const { ok: _ok, reason, ...details } = denial.data;
  if (reason === "host_no_answer") return undefined;
  return { refused: reason, ...details };
}

/** Репозиторий проекта: локальный источник BB (по умолчанию, иначе первый) и его вершина. Не определить — `undefined`. */
export function projectMachine(bb: Pick<TransportsContext["bb"], "sdk" | "hosts">, bbProject: (projectId: string) => string | undefined) {
  return async (projectId: string): Promise<Machine | RepoRefusal | undefined> => {
    const bound = bbProject(projectId);
    if (bound === undefined) return undefined;
    try {
      return await sourceMachine(bb, await projectSource(bb.sdk, bound));
    } catch {
      return undefined;
    }
  };
}

async function sourceMachine(bb: Pick<TransportsContext["bb"], "hosts">, source: ProjectSource | undefined): Promise<Machine | RepoRefusal | undefined> {
  if (source === undefined) return undefined;
  try {
    const client = bb.hosts.experimental_client({ contract: repoFactsContract });
    return machineFacts(await client.call("collectRepoFacts", { path: source.path }, { hostId: source.hostId, timeoutMs: HOST_MS }), source);
  } catch { return undefined; }
}

/** Проходы по одному; повод, пришедший во время прохода, даёт ровно ещё один. */
export function serialTick(pass: () => Promise<void>, log: (error: unknown) => void): () => Promise<void> {
  let running: Promise<void> | undefined;
  let again = false;
  const loop = async (): Promise<void> => {
    do {
      again = false;
      await pass().catch(log);
    } while (again);
    running = undefined;
  };
  return () => {
    if (running !== undefined) {
      again = true;
      return running;
    }
    running = loop();
    return running;
  };
}

/** Команда меняет задачу карточки мимо хранилища конвейера: заявке ставится новый номер изменения. */
export function touching(command: DriverPorts["command"], uow: UnitOfWork, touch: typeof touchRun = touchRun): DriverPorts["command"] {
  return async (request) => {
    const result = await command(request);
    if (result.ok) uow.run((tx) => touch(tx, request.scope.campaign));
    return result;
  };
}

function driverPorts(
  context: TransportsContext, routes: CommandWiring["routes"], uow: UnitOfWork, issue: CommandWiring["issue"], core: RustCorePort, log: (error: unknown) => void,
  stopped: () => boolean, sources: ReadonlyMap<string, ProjectSource>, stopping: AbortSignal, quality?: QualityDriverPort,
): DriverPorts {
  const { bb, storage, nodeId, clock, application } = context;
  const branch = createRequestBranch(bb, (threadId) => uow.read((reader) => rememberedEnvironment(reader, threadId)));
  const ordinaryMachine = projectMachine(bb, project => storage.uow.read(reader => reader.get<{ bb_project_id: string }>(
    "SELECT bb_project_id FROM project_binding WHERE project_id=? AND node_id=? AND state='active'", [project, nodeId],
  )?.bb_project_id));
  return {
    core, readFile: pipelineFile(bb), readBlob: pipelineBlob(bb), readPassportFiles: pipelinePassportFiles(bb), readIntroductionBlob: pipelineBlob(bb, true),
    ...(quality === undefined ? {} : { quality }),
    refusals: new Map(),
    report: log,
    stopped,
    running: new Set<string>(),
    detach: (work) => void work().catch(log),
    uow, nodeId, now: clock.now,
    // Идентификатор команды — только UUIDv7: другой ядро отвергает конвертом.
    newId: () => {
      const id = encodeUuidV7(clock.now(), randomBytes(10));
      if (!id.ok) throw new Error(id.error.message);
      return id.value;
    },
    command: touching(pipelineCommand({ issue, execute: (raw, evidence) => application.execute(raw, evidence), routes, now: clock.now, stopped, bb,
      preparePlanReview: preparePlanReviewReference(uow, branch, ordinaryMachine, stopped) }), uow),
    machine(projectId, campaignId) {
      if (campaignId === undefined || uow.read(reader => introductionBindingId(reader, campaignId)) === undefined) return ordinaryMachine(projectId);
      const current = uow.read(reader => !introductionBindingLost(reader, campaignId) &&
        activeRequestBinding(reader, campaignId, projectId, nodeId) !== undefined);
      return sourceMachine(bb, current ? sources.get(campaignId) : undefined);
    },
    profile: readPipelineProfile,
    caps: (reader, campaign) => {
      const now = context.clock.now();
      return { authors: executorLimit(reader), reviewers: reviewerLimit(reader), halted: limitedProviders(reader, now, campaign) };
    },
    turnStates: turnStates(bb),
    liveTurnEnded: liveTurnEnded(bb),
    branch,
    schemeGraph: schemeGraphOnMachine(context, branch, stopped, stopping),
    wholeCheck: { allowed: pipelineCheckAllowed(context, issue), run: branch.checkResult },
  };
}

/** Что видно в заявке помимо записей конвейера: задачи карточек и их попытки. Изменилось — их тронули мимо такта. */
const TASKS = `SELECT c.task_id || ':' || t.rev || ':' || COALESCE(a.execution_state, '') AS mark, ${LAUNCH_ISSUE} AS launchIssue
  FROM pipeline_card c JOIN task t ON t.id = c.task_id ` +
  "LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.campaign_id = ? ORDER BY c.task_id";

/** Способность политики из границы субъекта этого запуска. */
type PipelineIssuer = (boundary: NonNullable<TransportsContext["boundary"]>) => CommandWiring["issue"];

/** Источник регулярных проходов. Возвращает остановку обоих таймеров. */
export type PipelineSchedule = (tick: () => Promise<void>, watch: () => void) => () => void;

const regularSchedule: PipelineSchedule = (tick, watch) => {
  const timers = [setInterval(watch, WATCH_MS), setInterval(() => void tick(), PIPELINE_TICK_MS)];
  return () => timers.forEach((timer) => clearInterval(timer));
};

/** Участок транспорта: подписки, наблюдение и минутный такт живут, пока жив плагин. */
export const pipelineTicks = (
  routes: CommandWiring["routes"], issuer: PipelineIssuer, core: RustCorePort, pin: ExecutorPin,
  settleMerges?: (context: TransportsContext, outcome: (campaign: string, ok: boolean) => void) => Promise<void>,
  recheckSends: () => void = () => undefined,
  quality?: (context: TransportsContext, issue: CommandWiring["issue"], signal: AbortSignal) => QualityDriverPort,
  schedule: PipelineSchedule = regularSchedule,
  forecast?: (context: TransportsContext) => SchedulePipeline,
  recordIntroduction?: (nodeId: string, newId: () => string) => NonNullable<DriverPorts["introductionRecord"]>,
  inspectScheme?: (nodeId: string, newId: () => string) => NonNullable<DriverPorts["schemeInspect"]>,
) => (boot: TransportsContext): void => {
  if (boot.boundary === undefined || pipelineMonitorStarted(boot)) return;
  let unloaded = false;
  const stopped = () => unloaded || boot.stopping?.() === true;
  if (stopped()) return;
  const database = boot.storage.uow;
  database.run(tx => recordCheckBoot(tx, boot.bootId, boot.clock.now()));
  const uow = whileLoaded(database, stopped);
  const heartbeat = pipelinePass(boot.clock.now);
  const background = { ...boot, stopping: stopped, storage: { ...boot.storage, uow } };
  const context = { ...background, bb: pipelineHostProgress(boot.bb, heartbeat.observe) };
  const warn = safeLog((line) => context.bb.log.warn(line));
  const log = (error: unknown) => warn(`Конвейер: проход не завершён (${error instanceof Error ? error.name : "ошибка"}).`);
  const cleanup = new AbortController();
  const reconcileResultFiles = createResultFileVerifier(background, cleanup.signal);
  let verifyingResults: Promise<void> | undefined;
  let verificationTurn = 0;
  const verifyResults = () => {
    verifyingResults ??= reconcileResultFiles(verificationTurn++).catch(log).finally(() => { verifyingResults = undefined; });
  };
  const backfillUsage = pipelineUsageBackfill({ bb: boot.bb, nodeId: context.nodeId, uow, now: context.clock.now }, cleanup.signal, PIPELINE_TICK_MS, log);
  const issue = issuer(boot.boundary);
  let sampled = false;
  const introductionSources = new Map<string, ProjectSource>();
  const bound = driverPorts(context, routes, uow, issue, core, log, stopped, introductionSources, cleanup.signal, quality?.(context, issue, cleanup.signal));
  const driver = { ...bound,
    ...(recordIntroduction === undefined ? {} : { introductionRecord: recordIntroduction(context.nodeId, bound.newId) }),
    ...(inspectScheme === undefined ? {} : { schemeInspect: inspectScheme(context.nodeId, bound.newId) }),
  };
  void driver.quality?.reconcilePerformance?.().catch(log);
  const reaches = createRequestBranch(context.bb);
  const review = { ...driver, branch: { ...driver.branch, ahead: async (...[where, head, branch]: Parameters<DriverPorts["branch"]["ahead"]>) => {
    if (branch === null) return driver.branch.ahead(where, head, branch);
    const found = await reaches.resultMerged(where, branch, head);
    return found.ok ? { ok: true as const, value: !found.value.merged } : found;
  } } };
  const ports = forecast ? { ...driver, reviewChange: changeReviewer(review, forecast(context)) } : driver;
  const watching: WatchPorts = { uow, nodeId: context.nodeId, now: context.clock.now, newId: ports.newId, pin, ...threadWatchReads(context.bb) };
  const stateOf = (campaignId: string) => context.storage.uow.read((reader) => readRun(reader, campaignId))?.state;
  const mainThread = mainThreads(context, {
    machine: ports.machine, branch: ports.branch, newId: ports.newId, pin, now: context.clock.now,
    retryIn: (ms) => repeats.in(ms), stopped: ports.stopped,
  });
  const live = () => context.storage.uow.read((reader) => LIVE_RUNS.flatMap((state) => readRuns(reader, state)));
  /** Последняя запись очереди: сменилась — проход что-то поставил. */
  const queued = () => context.storage.uow.read((reader) => reader.get<{ last: number | null }>("SELECT MAX(rowid) AS last FROM outbox")!.last);
  const removeRefs = serialTick(async () => {
    if (stopped() || context.tidyEnabled === undefined) return;
    await tidyRefs({
      bb: boot.bb, uow, nodeId: context.nodeId, now: ports.now, enabled: context.tidyEnabled, signal: cleanup.signal,
      machine: (project, bbProject) => projectMachine(boot.bb, () => bbProject)(project),
    });
  }, log);
  const tidy = async () => {
    if (stopped() || context.tidyEnabled === undefined) return;
    await reconcileTidy(context.bb, uow, ports.now).catch(log);
    if (!await context.tidyEnabled() || stopped()) return;
    const saved = uow.run((tx) => queueTidy(tx, { nodeId: context.nodeId, now: ports.now(), newId: ports.newId }));
    if (!saved.ok) log(new Error(saved.error.code));
    else if (saved.value !== undefined) repeats.in(saved.value);
    void removeRefs();
  };
  async function observedStep<T>(campaign: string, work: () => Promise<T>): Promise<T | undefined> {
    try {
      const value = await work();
      heartbeat.outcome(campaign, true);
      return value;
    } catch (error) {
      heartbeat.outcome(campaign, false);
      log(error);
    }
  }
  function bindingOf(campaignId: string) {
    return uow.read(reader => {
      const project = reader.get<{ project_id: string | null }>("SELECT project_id FROM campaign WHERE id=?", [campaignId]);
      return activeRequestBinding(reader, campaignId, project?.project_id ?? null, context.nodeId);
    });
  }

  async function checkIntroduction(campaignId: string): Promise<boolean> {
    const lost = uow.read(reader => introductionBindingLost(reader, campaignId));
    const options = uow.read(reader => readIntroductionOptions(reader, campaignId));
    if (lost && !options?.refresh) return false;
    const key = options?.sourceKey;
    const binding = lost || (options?.refresh && key === undefined) ? undefined : bindingOf(campaignId);
    const source = binding === undefined ? null : await introductionSource(context.bb.sdk, binding.bb_project_id, key, cleanup.signal);
    if (stopped()) return false;
    if (source === null) {
      const saved = uow.run(tx => {
        const now = ports.now();
        const attempts = holdLostIntroduction(tx, campaignId, { actor: "pipeline", now });
        for (const attempt of attempts) requestStop(tx, { nodeId: context.nodeId, clock: { now: () => now }, newId: ports.newId },
          attempt, { kind: "internal", step: "watch" });
      });
      if (!saved.ok) log(new Error(saved.error.code));
      return false;
    }
    if (source === undefined) {
      repeats.in(PROJECT_RETRY_MS);
      return false;
    }
    introductionSources.set(campaignId, source);
    return true;
  }

  async function step(campaignId: string, timedWait: boolean, sweep: LaunchSweep): Promise<void> {
    const introduction = introductionSources.has(campaignId);
    const lost = () => introduction && uow.read(reader => introductionBindingLost(reader, campaignId));
    const inactive = () => stopped() || lost();
    if (inactive()) return;
    const status = uow.read(reader => ({
      check: projectMapCheck(reader, campaignId),
      cancelledRefresh: introduction && readIntroductionOptions(reader, campaignId)?.refresh === true && !mapRefreshMayRun(reader, campaignId),
    }));
    if (status.cancelledRefresh) return;
    const { check } = status;
    if (check?.status === "pending" && check.until > ports.now()) {
      repeats.in(check.until - ports.now());
      return;
    }
    if (uow.read(reader => damagedChange(reader, campaignId))) {
      await mainThread.recover(campaignId).catch(log);
      return;
    }
    // Подтверждённое закрытие главного удерживает пуск карточки.
    const before = stateOf(campaignId);
    const held = await observedStep(campaignId, () => mainThread.tick(campaignId));
    // «Продолжить» посреди прохода: при новом состоянии ждём следующей проверки главного.
    const outcome = heartbeat.reporter(campaignId);
    const report = (error: unknown) => { outcome(false); log(error); };
    if (!stopped() && stateOf(campaignId) === before) await observedStep(campaignId, () => inChangeOrder(database, campaignId, () => {
      if (!inactive() && stateOf(campaignId) === before) {
        return drive({ ...ports, renderCheckDigest: renderDigest, report, stopped: inactive }, campaignId, held !== false, timedWait, sweep);
      }
    }));
    if (stopped()) return;
    const after = uow.read(reader => {
      const row = nextChangeAnalysis(reader, campaignId);
      return row?.state === "received" ? analysisImpact(row)?.creation?.after : undefined;
    });
    const delay = after == null ? 0 : after - ports.now();
    if (delay > 0) repeats.in(delay);
  }

  const refreshMap = serialTick(() => refreshProjectMapWork(background, ports.newId, cleanup.signal), log);
  const pass = async () => {
    verifyResults();
    readChanges();
    const before = queued();
    // Слияние без записанного исхода сверяется и без нажатия владельца: влитая заявка не стоит на приёмке.
    await settleMerges?.(context, (campaign, ok) => heartbeat.outcome("merge:" + campaign, ok));
    if (stopped()) return;
    await closeAbandonedAttempts({ ...watching, stopped: ports.stopped }).catch(log);
    if (stopped()) return;
    const runs = live();
    introductionSources.clear();
    const unavailable = new Set<string>();
    if (!sampled && runs.length > 0) sampled = uow.run((tx) => startWorkSampling(tx, context.nodeId, context.clock.now())).ok;
    // Снимки мест всех заявок должны обновиться до первого нового пуска.
    const timed = new Set<string>();
    for (const run of runs) {
      if (stopped()) return;
      if (run.pipeline_id === INTRODUCTION_PIPELINE && !await checkIntroduction(run.campaign_id)) {
        unavailable.add(run.campaign_id);
        continue;
      }
      if (uow.read(reader => damagedChange(reader, run.campaign_id))) {
        const held = uow.run(tx => holdDamagedChange(tx, run.campaign_id, { actor: "pipeline", now: ports.now() }, ports));
        if (!held.ok) log(new Error(held.error.code));
        continue;
      }
      const due = sampled ? await observedStep(run.campaign_id, () => supervise(watching, run.campaign_id)) : undefined;
      if (!stopped() && typeof due === "number") {
        timed.add(run.campaign_id);
        repeats.in(due);
      }
    }
    const launches = launchSweep(uow, ports.stopped, log, (campaign, work) => inChangeOrder(database, campaign, work));
    for (const run of runs) if (!unavailable.has(run.campaign_id)) await step(run.campaign_id, timed.has(run.campaign_id), launches);
    await launches.drain();
    if (stopped()) return;
    void refreshMap();
    // У остановленной заявки осталась только сверка первого пуска главного треда.
    for (const campaignId of uow.read(stoppedMainRecovery)) await mainThread.recover(campaignId).catch(log);
    if (stopped()) return;
    const changed = await superviseManual(watching).catch(log);
    await tidy().catch(log);
    if (stopped()) return;
    // Всё, что проход поставил в очередь, уходит сейчас: своего такта у выдачи нет. Чужое, лежащее с прошлого, не будится.
    if (queued() !== before) context.wake();
    for (const taskId of changed ?? []) context.bb.realtime.publish(ACTIVITY_CHANNEL, { taskId });
  };
  // До сверки запуска о тредах прошлого ничего не известно: фиксировать и вливать их работу рано.
  const runTick = serialTick(async () => {
    if (!stopped() && context.reconciled()) await heartbeat.run(pass);
  }, log);
  let graphJobs: ReturnType<typeof graphJobsOnMachine> | undefined;
  const graphTick = serialTick(async () => {
    if (stopped() || !context.reconciled()) return;
    graphJobs ??= graphJobsOnMachine(background, ports.newId, cleanup.signal);
    await graphJobs.tick();
  }, log);
  let pending: Promise<void> | undefined;
  let pendingGraph: Promise<void> | undefined;
  const tick = () => {
    pendingGraph = graphTick();
    return pending = runTick();
  };

  // Срок повтора сам будит такт: минутного ждать незачем.
  const repeats = retryAlarm(() => void tick());
  const seen = new Map<string, string>();
  const finishedMark = () => uow.read((reader) => reader.get<{ last: number | null }>(
    "SELECT MAX(seq) AS last FROM pipeline_run WHERE state IN ('done', 'stopped')",
  )!.last);
  let seenFinished: number | null | undefined;
  /** Новое в заявке или в задачах её карточек с прошлого взгляда — проход сразу. */
  const watch = () => {
    const finished = finishedMark();
    let changed = finished !== seenFinished && finished !== null;
    seenFinished = finished;
    for (const run of live()) {
      const tasks = uow.read(reader => reader.all<{ mark: string; launchIssue: string | null }>(TASKS, [run.campaign_id]));
      const marks = tasks.map(({ mark, launchIssue }) => `${mark}:${launchIssue ?? ""}`).join();
      const before = seen.get(run.campaign_id);
      // Задачу тронул не такт: окно узнаёт об этом по номеру изменения заявки.
      if (before !== undefined && before.split("|")[1] !== marks) context.storage.uow.run((tx) => touchRun(tx, run.campaign_id));
      const now = `${context.storage.uow.read((reader) => readRun(reader, run.campaign_id))?.seq}|${marks}`;
      if (before !== now) {
        if (run.state !== "paused" && tasks.some(task => task.launchIssue !== null) && !uow.read(rd => damagedChange(rd, run.campaign_id))) {
          settleLaunchIssues(watching, run.campaign_id);
        }
        changed = true;
      }
      seen.set(run.campaign_id, now);
    }
    // Подошёл срок повтора после отказа — проход, хотя в базе ничего не менялось.
    if (takeDue(ports.refusals, context.clock.now()) || changed) void tick();
  };
  const retry = retryWaker((work) => context.storage.uow.read(work), context.clock.now, context.wake, recheckSends);
  const looking = () => {
    try {
      // Взгляд до сверки запомнил бы изменения, не пройдя по ним.
      if (stopped() || !context.reconciled()) return;
      readChanges();
      watch();
      backfillUsage();
      retry();
    } catch (error) {
      log(error);
    }
  };
  for (const name of EVENTS) {
    try {
      context.bb.events.on(name, () => void tick());
    } catch {
      // Хост не принял событие: проход всё равно идёт по наблюдению и минутному такту.
    }
  }
  const readChanges = watchChangeIntake(background, cleanup.signal, log);
  readChanges();
  let stopSchedule = schedule(tick, looking);
  const stopMonitor = startPipelineMonitor(background, heartbeat.read, (reason) => {
    if (reason === "pass_missing") {
      stopSchedule();
      stopSchedule = schedule(tick, looking);
    }
    void tick();
  });
  context.bb.onDispose(() => {
    unloaded = true;
    database.run(tx => cancelCheckStarts(tx, boot.clock.now(), undefined, boot.bootId));
    cleanup.abort();
    stopSchedule();
    stopMonitor();
    repeats.stop();
    return drainPipeline(Promise.all([pending, pendingGraph]).then(() => undefined));
  });
};
