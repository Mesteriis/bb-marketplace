// P3D-01e: доставка на рабочем пути — приём событий хоста (T419), обработчик исхода запуска, сверка старта и драйвер
// P3D-03c (T423), диагностика и повод прочитать тред (D815). Ветвления — здесь: композиция только связывает.
import { mainThreadOutcome } from "../../core/orchestration/pipeline/main-thread.ts";
import { randomUUID } from "node:crypto";
import type { ClockPort, EventsPort, HostEvent } from "../../core/ports/index.ts";
import { closeHostEvents } from "../../core/orchestration/dispatch/inbox-close.ts";
import { guardDuplicates } from "../../core/orchestration/dispatch/duplicate-guard.ts";
import { reconcileSend } from "../../core/orchestration/dispatch/message-correlation.ts";
import { startReconcileDriver } from "../../core/orchestration/dispatch/reconcile-driver.ts";
import { createAttemptsReconciler, reconcile, reconcileCreatedThread, T_SETTLE_DEFAULT_MS } from "../../core/orchestration/dispatch/reconcile.ts";
import { isPipelineAttempt, reportUnreadSpawn } from "../../core/orchestration/dispatch/read-failures.ts";
import { createSpawnOutcomeHandler } from "../../core/orchestration/dispatch/spawn-flow.ts";
import { readDispatch } from "../../core/orchestration/dispatch/registry.ts";
import { hasActiveAttempt, isAttemptThread, readDue, readStopping } from "../../core/orchestration/dispatch/start-reads.ts";
import { checkThreadPresence, readOnThreadEvent } from "../../core/orchestration/dispatch/thread-presence.ts";
import type { Reconciler, StartupStorage } from "../../core/orchestration/dispatcher/startup.ts";
import { createStopFollower } from "../../core/orchestration/stop/follow.ts";
import { stopRevivedByDispatch } from "../../core/orchestration/stop/previous.ts";
import { recordCapability } from "../../core/storage/capability.ts";
import { timerClock } from "./clock.ts";
import { guardedThreads, guardedUnitOfWork } from "./disposal-guard.ts";
import { createEventsPort, safeLog, startEventIntake } from "./events.ts";
import type { HandlerHost, OperationsContext } from "./imperium-start.ts";
import { reconciliationSdk, createThreadsAdapter, type ThreadsSdk } from "./threads.ts";
import { markResultFiles } from "./pipeline-artifacts.ts";
import { cardBindingEffects } from "../../core/orchestration/dispatch/card-launch.ts";
import { noteEventReadFailure, projectControls, projectReading } from "./reconcile-reads.ts";
import type { ReconcileDeps } from "../../core/orchestration/dispatch/reconcile.ts";

const CREATED_BY = "orchestration";

export interface DeliveryOptions {
  /** `null` — драйвера нет: сверка не подключается, старт отказывает на шаге `reconcile` (T423). */
  readonly startDriver: StartDriver | null;
}

/** Драйвер сверки; `poke` — сверить сейчас, не дожидаясь своего срока. */
type Driver = { stop(): void; poke?(): void; pokeSpawn?(): void };
type StartDriver = (deps: Parameters<typeof startReconcileDriver>[0]) => Driver;

interface Session {
  readonly host: HandlerHost;
  /** Тик диспетчера после событий хоста. */
  readonly tick: () => Promise<unknown>;
  readonly storage: StartupStorage;
  readonly log: (line: string) => void;
  readonly offs: (() => void)[];
  readonly dispatched: Map<string, string>;
  readonly abort: AbortController;
  readonly reads: ThreadsSdk;
  driver: Driver | null;
  follower: ReturnType<typeof createStopFollower> | null;
  /** Сверка старта: пока идёт, события ждут; пока не прошла, они только отмечаются — тред прочитает она сама. */
  reconcile: "waiting" | "running" | "done";
  chain: Promise<unknown>;
  stopped: boolean;
}

const nameOf = (error: unknown): string => (error instanceof Error ? error.name : "ошибка");
const refusal = (code: string): Error => Object.assign(new Error(code), { code });

function dispatchDeps(s: Session) {
  const alive = (): void => {
    if (s.stopped) throw refusal("unloaded");
  };
  return {
    uow: guardedUnitOfWork(s.storage.uow, alive), clock: s.host.clock, nodeId: s.host.nodeId, newId: randomUUID, createdBy: CREATED_BY,
    threads: guardedThreads(createThreadsAdapter({ threads: s.reads }), alive, s.abort.signal), pluginId: s.host.bb.pluginId, diagnose: s.log,
    requiresNewAttempt: isPipelineAttempt,
    eventReadFailed: () => { if (!s.stopped) noteEventReadFailure(s.reads); },
  };
}

/** Во время сверки события ждут. В безопасном режиме их нет: приём пишет через единицу работы, а она отказывает. */
const idle = (s: Session): boolean => s.stopped || s.reconcile === "running";

/**
 * Разбор `inbox` и тик после событий — по одному; отказ не рвёт очередь. От сверки и режима не зависит: без них событие только
 * отмечается обработанным, поэтому входящие не копятся без предела (D843, D893).
 */
function drain(s: Session): void {
  const deps = dispatchDeps(s);
  s.chain = s.chain
    .then(async () => {
      if (idle(s)) return;
      const read = () => s.reconcile === "done" && s.host.writable();
      await closeHostEvents({ uow: deps.uow, now: deps.clock.now, handle: async (event) => (read() ? readOnThreadEvent(deps, event) : undefined) });
      await s.tick();
    })
    .catch((error: unknown) => s.log(`События хоста не разобраны: ${nameOf(error)}`));
}

const releaseBindingEffects = (s: Session) => {
  if (!s.stopped) void s.tick().catch(error => s.log(`Выдача после привязки: ${nameOf(error)}`));
};

const ENDS_DISPATCH: ReadonlySet<HostEvent["name"]> = new Set(["thread.active", "thread.idle", "thread.failed", "thread.archived", "thread.deleted"]);

/** BB объявляет доставку до начала хода, поэтому остановку выдаём по следующему переходу в active. */
function stopLateTurn(s: Session, { name, threadId, observedRev, dispatchedByPlugin }: HostEvent): void {
  if (s.stopped || !s.host.writable()) return;
  if (name === "message.dispatched") {
    if (dispatchedByPlugin && dispatchedByPlugin === s.host.bb.pluginId) s.dispatched.set(threadId, observedRev);
    else s.dispatched.delete(threadId);
    return;
  }
  if (!ENDS_DISPATCH.has(name)) return;
  const queued = s.dispatched.get(threadId);
  s.dispatched.delete(threadId);
  if (name !== "thread.active" || queued === undefined) return;
  const { clock, nodeId } = s.host;
  s.storage.uow.run((tx) => stopRevivedByDispatch(tx, { clock, nodeId, newId: randomUUID }, threadId, queued));
}

/** Подписка с поводом разобрать `inbox`: фильтр и запись строки остаются в `startEventIntake`. */
function wakingPort(s: Session, port: EventsPort, ours: (event: HostEvent) => boolean): EventsPort {
  return {
    on(name, handler) {
      const subscribed = port.on(name, (event) => {
        handler(event);
        if (event.name === "thread.created" && event.createdByPlugin === s.host.bb.pluginId && s.reconcile === "done" && s.host.writable()) {
          void reconcileCreatedThread(dispatchDeps(s), event.threadId).then(bound => { if (bound) releaseBindingEffects(s); },
            error => { if (!s.stopped) s.log(`Сверка нового треда: ${nameOf(error)}`); });
        }
        if (!ours(event)) return;
        stopLateTurn(s, event);
        drain(s);
      });
      if (subscribed.ok) s.offs.push(subscribed.value);
      return subscribed;
    },
  };
}

function subscribe(s: Session): void {
  const { uow } = s.storage;
  const isImperiumThread = (threadId: string): boolean => uow.read((rd) => isAttemptThread(rd, s.host.nodeId, threadId));
  const activeAttempt = (threadId: string): boolean => uow.read((rd) => hasActiveAttempt(rd, s.host.nodeId, threadId));
  const port = createEventsPort({ events: s.host.bb.events, now: s.host.clock.now, log: s.log });
  startEventIntake({
    events: wakingPort(s, port, (event) => (event.name === "experimental_thread.events" ? activeAttempt : isImperiumThread)(event.threadId)),
    uow, now: s.host.clock.now, newId: randomUUID, nodeId: s.host.nodeId, sdkVersion: null, isImperiumThread, hasActiveAttempt: activeAttempt,
    recordCapability: (row) => void uow.run((tx) => recordCapability(tx, row)), log: s.log,
    // Сверку запускает свой шаг старта, после регистрации всех имён.
    startReconciliation: () => undefined,
  });
}

function driverOf(s: Session, start: StartDriver): Driver {
  const deps = dispatchDeps(s);
  const writable = <T>(run: (id: string) => T) => (id: string) => (s.host.writable() ? run(id) : undefined);
  const one = (reads: ReconcileDeps) => async (dispatchId: string) => {
    const result = await reconcile(reads, dispatchId);
    if (result.ok && result.value.result === "bound") releaseBindingEffects(s);
    // У запусков вне конвейера прежний режим выдачи разрешённого повтора.
    if (result.ok && result.value.result === "retry_scheduled") s.log(`Сверка разрешила повтор запуска «${dispatchId}»: выдача после следующей команды или события`);
    return result;
  };
  return start({
    clock: timerClock(s.host.clock),
    readDue: () => deps.uow.read((rd) => readDue(rd, T_SETTLE_DEFAULT_MS, deps.clock.now())),
    reconcile: writable(one(deps)),
    reconcileProject(projectId) {
      const { controls, probe } = deps.uow.read(rd => projectControls(rd, projectId));
      return writable(one({ ...deps, ...projectReading(s.reads, deps, projectId, controls, controls, s.abort.signal, probe) }));
    },
    reportUnread: writable((id) => reportUnreadSpawn(deps, id)),
    reconcileSend: writable((id) => reconcileSend(deps, id)),
    guardDuplicates: writable((id) => guardDuplicates(deps, id)),
    recheckBoundModel: writable(one(deps)),
    log: (_action, id, error) => s.log(`Сверка: отказ по «${id}»: ${nameOf(error)}`),
  });
}

/** Быстрые проверки тредов, чью остановку только что просили (T1552). */
function followerOf(s: Session) {
  const deps = dispatchDeps(s);
  return createStopFollower({
    schedule: timerClock(s.host.clock).schedule,
    pending: () => (s.host.writable() && !s.stopped ? deps.uow.read((rd) => readStopping(rd, s.host.nodeId)) : []),
    check: async (dispatchId) => {
      const row = deps.uow.read((rd) => readDispatch(rd, dispatchId));
      if (row !== undefined) await checkThreadPresence(deps, row, true);
    },
    log: (error) => s.log(`Проверка остановки не прошла: ${nameOf(error)}`),
  });
}

function stop(s: Session): void {
  s.stopped = true;
  s.abort.abort();
  s.driver?.stop();
  s.follower?.stop();
  for (const off of s.offs.splice(0)) off();
}

/** Сверка старта и драйвер; исход любой — накопленные события разбираются. */
async function reconcileAll(s: Session, startDriver: StartDriver): Promise<void> {
  // Повтор после отказа сверки артефактов не оставляет драйвер от прежней сверки попыток.
  s.driver?.stop();
  s.driver = null;
  s.reconcile = "running";
  try {
    await createAttemptsReconciler(dispatchDeps(s))();
    if (s.stopped) return;
    s.reconcile = "done";
    s.driver = driverOf(s, startDriver);
    s.follower ??= followerOf(s);
    s.follower.wake();
  } finally {
    if (s.reconcile !== "done") s.reconcile = "waiting";
    drain(s);
  }
}

export function createDelivery(options: DeliveryOptions) {
  let session: Session | null = null;
  const reconciler: Reconciler = {
    async attempts(storage) {
      const s = session;
      if (s === null || s.storage !== storage) throw refusal("reconcile_handlers_missing");
      // Режим решает вызывающий: сверка зовётся только тогда, когда он `normal`.
      if (options.startDriver === null) throw refusal("reconcile_driver_missing");
      await reconcileAll(s, options.startDriver);
    },
    async artifacts(storage) {
      const s = session;
      if (s === null || s.storage !== storage) throw refusal("reconcile_handlers_missing");
      if (!s.stopped && s.host.writable()) markResultFiles(storage.uow);
    },
  };
  return {
    reconcile: reconciler,
    /** Исход запуска треда доходит до ядра. */
    operations({ storage, clock, outcomes, stops }: OperationsContext): void {
      const deps = { uow: storage.uow, clock: clock as ClockPort, nodeId: stops.nodeId, newId: stops.newId, createdBy: CREATED_BY };
      const spawned = createSpawnOutcomeHandler({ ...deps, ...cardBindingEffects(deps) });
      const main = mainThreadOutcome(storage.uow, clock.now as () => number);
      // Главный тред заявки — без записи запуска: его исход пишется отдельно.
      outcomes.on("thread.spawn", async (row, outcome) => {
        main(row, outcome);
        await spawned(row, outcome);
        const s = session;
        if (s?.storage === storage && outcome.status === "unknown") s.driver?.pokeSpawn?.();
      });
    },
    /** Разобрать очередь сейчас: намерение поставлено не командой (T1552). */
    deliver(): void {
      if (session !== null) drain(session);
    },
    /** Отправка осталась с неизвестным исходом: сверить сейчас (T1575). */
    recheckSends(): void {
      session?.driver?.poke?.();
    },
    /** Выдана остановка треда: проверить его сразу (T1552). */
    stopIssued(): void {
      session?.follower?.wake();
    },
    registerHandlers(storage: StartupStorage, tick: () => Promise<unknown>, host: HandlerHost): () => void {
      const s: Session = {
        host, tick, storage, log: safeLog((line) => host.log.warn(line)) as (line: string) => void,
        offs: [], dispatched: new Map(), abort: new AbortController(), reads: reconciliationSdk(host.bb.sdk),
        driver: null, follower: null, reconcile: "waiting", chain: Promise.resolve(), stopped: false,
      };
      session = s;
      subscribe(s);
      return () => stop(s);
    },
  };
}
