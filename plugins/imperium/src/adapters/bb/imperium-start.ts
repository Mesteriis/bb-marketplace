import { cardRetryGate } from "../../core/orchestration/dispatch/card-retry-gate.ts";
import { refuseAutomaticStop } from "../../core/orchestration/dispatch/card-launch.ts";
import { eventReadRevision, projectControls, projectReading } from "./reconcile-reads.ts";
// Старт Империума (P3D-01c): вся логика — порядок подшагов, исходы, состояние для диагностики, остановка. Корень
// (`src/composition/root.ts`) только связывает и подаёт сюда фабрики значениями: адаптер композицию не импортирует.
// Порядок шагов — `runStartup`; шаг `register_handlers` делится на application → operations → seal → transports → handlers.
// При каждом старте эффекты удержаны (D677): снимает их только получатель `effectsRelease`, участки функции снятия не видят.
// Выгрузка во время старта обрывает его после ближайшего ожидания: ни диспетчера, ни подписок, ни `ready`.
import { backupStartupState, registerBackupStartupRpc, type BackupStartupState } from "./backup-startup-rpc.ts";
import type { RestoredBackup } from "./backup-restore.ts";
import type { StartedStorage } from "./storage-start.ts";
import { backupFail, backupOk, type BackupResult } from "../../core/storage/backup/types.ts";
import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import type { Application } from "../../core/application/execute.ts";
import type { GuardDeps, PermissionGuard } from "../../core/application/permissions/guard.ts";
import type { PermissionAction } from "../../core/application/permissions/vocab.ts";
import type { OperationRegistry } from "../../core/application/registry.ts";
import type { Result } from "../../core/application/result.ts";
import type { SubjectBoundary, Transport } from "../../core/application/transports/actor-resolution.ts";
import type { OwnerProofDeps } from "../../core/application/execute.ts";
import { createDispatcher, DEFAULT_CALL_TIMEOUT_MS, type Dispatcher, type DispatcherDeps, type TickSummary } from "../../core/orchestration/dispatcher/dispatcher.ts";
import type { IntentKind } from "../../core/orchestration/dispatcher/effect-classes.ts";
import { NO_PRESENCE, type OwnerPresence } from "./owner-presence.ts";
import { presenceWindow, type PresenceWindow } from "./presence-window.ts";
import { createEffectHold, heldList, isHeldRow, type EffectHold } from "../../core/orchestration/dispatcher/effect-hold.ts";
import { refusedSends, type RefusedSend } from "../../core/orchestration/stop/send-target.ts";
import { recoverStops } from "../../core/orchestration/stop/cancel.ts";
import { holdFrozenSpawn } from "../../core/orchestration/stop/freeze.ts";
import { refusedStops, type RefusedStop } from "../../core/orchestration/stop/refusals.ts";
import type { StopDeps } from "../../core/orchestration/stop/request-stop.ts";
import { createReadyGate, type ReadyGate, type Reconciler, type StartupOutcome, type StartupStep, type StartupStorage } from "../../core/orchestration/dispatcher/startup.ts";
import { adapterError, type ClockPort, type FederationOut } from "../../core/ports/index.ts";
import { roleToolsetRuntime, warmRoleToolset, watchToolsetCopies } from "./role-toolset-runtime.ts";
import { findCommand } from "../../core/storage/command-log.ts";
import { readMeta } from "../../core/storage/meta.ts";
import { createOutboxRepository, isStopRequest, openIntentIds, readQueue, type QueueView } from "../../core/storage/outbox.ts";
import { isClosedStop } from "../../core/storage/stop-intent.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createClock, timerClock } from "./clock.ts";
import { launchRefusal } from "../../core/storage/launch-run.ts";
import { spawnPace } from "../../core/orchestration/dispatcher/spawn-pace.ts";
import { tidyArchiveCheck } from "./pipeline-tidy.ts";
import { noticeUsageSpawn, usageArchiveCheck, watchPipelineUsage } from "./pipeline-usage.ts";
import { modeBeforeReconcile } from "../../core/capabilities/start-mode.ts";
import { startBootMode, startOrchestration, toOrchestrationBb, type BootMode, type StorageStarter } from "./orchestration-start.ts";
import { cleanLog } from "./events.ts";
import { createSensitiveSnapshot, type SensitiveSnapshot } from "./sensitive-snapshot.ts";
import { reconciliationSdk, createThreadsAdapter } from "./threads.ts";

export type Substep = "application" | "operations" | "seal" | "transports" | "handlers";

/** Фабрика приложения, которую подаёт корень: один реестр, одна проверка прав, один `execute`. */
export type ComposeApplication = (deps: GuardDeps & {
  readonly uow: UnitOfWork;
  readonly originNodeId: string;
  readonly now: () => number;
  readonly newId: () => string;
  readonly reportPersistFailure: (failure: { readonly name: string; readonly code: string }) => void;
  readonly boundary?: SubjectBoundary;
  readonly ownerProof?: OwnerProofDeps;
}) => {
  readonly registerOperation: OperationRegistry<PermissionAction>["registerOperation"];
  readonly ready: () => void;
  readonly permissions: PermissionGuard;
  readonly application: Application;
};

/** Участкам — только чтение удержания и очереди. */
export interface EffectsView {
  held(): boolean;
  /** Держит ли удержание эту строку: список к подтверждению считается тем же, что и выдача. */
  holds: EffectHold["holds"];
  counts(): { readonly pending: number | null; readonly unknown: number | null };
}

type OutcomeHandler = NonNullable<DispatcherDeps["onOutcome"]>;

/** Канал транспорта; пара «канал — операция», объявленная участком. */
export interface Declaration {
  readonly channel: Transport;
  readonly operation: string;
}

export interface OperationsContext {
  readonly registerOperation: OperationRegistry<PermissionAction>["registerOperation"];
  readonly permissions: PermissionGuard;
  readonly storage: StartupStorage;
  readonly clock: ClockPort;
  readonly effects: EffectsView;
  /** Обработчики исхода намерений: не более одного на вид, второй — отказ запуска. Подключает карточка, ставящая этот вид. */
  readonly outcomes: { on(kind: IntentKind, handler: OutcomeHandler): void };
  /** Узел, часы и идентификаторы для обязательств остановки (P3D-05b): те же, что у диспетчера. */
  readonly stops: StopDeps;
  /** Состояние этого запуска для операций, пускающих работу: читается в момент команды. */
  readonly startup: {
    /** `status().boot_id`. */
    readonly id: string;
    journal(): ImperiumStatus["journal"];
    /** Выдача закрыта режимом запуска: чтения тредов нет либо оно не доказано. */
    readOnly(): boolean;
  };
  /**
   * Сверка этого запуска прошла (D893). Пока `false`, создающее и продолжающее работу не выполняется: такие операции отвечают
   * временным отказом. Зовётся на каждой команде — значение меняется после регистрации.
   */
  readonly reconciled: () => boolean;
}

/** Что получают обработчики событий и сверка сверх хранилища. */
export interface HandlerHost {
  readonly bb: BbPluginApi;
  readonly nodeId: string;
  readonly clock: ClockPort;
  /** `false` — режим не `normal`: хосту не пишут и не сверяются (T257). */
  readonly writable: () => boolean;
  /** Журнал хоста через очистку (P7-08b): участок берёт его, а не `bb.log`. */
  readonly log: Pick<BbPluginApi["log"], "warn">;
}

/** Граница субъекта, проверка подписи и проверяющий одного запуска (D813). */
export interface SubjectContext {
  readonly uow: UnitOfWork;
  readonly nodeId: string;
  readonly bootId: string;
  readonly log: (line: string) => void;
}

export interface SubjectParts {
  readonly boundary: SubjectBoundary;
  /** `undefined` — серверной криптографии нет: защищённая команда отклоняется до обработчика. */
  readonly ownerProof: OwnerProofDeps | undefined;
  readonly ownerConfigured: () => boolean;
}

export interface TransportsContext {
  readonly bb: BbPluginApi;
  readonly tidyEnabled?: () => Promise<boolean>;
  readonly ideasDirectory?: () => Promise<string>;
  /** Тот же объект, что получил `compose`; без фабрики `subject` его нет. */
  readonly boundary?: SubjectBoundary;
  readonly application: Application;
  readonly permissions: PermissionGuard;
  readonly clock: ClockPort;
  readonly effects: EffectsView;
  /** То же запущенное хранилище, что в первой фазе: участкам, которые после старта пишут сами. */
  readonly storage: StartupStorage;
  /** Писатель файла ключа узла, после записи которого ключ уже в списке известных значений (P7-08b). */
  readonly trackKeys: SensitiveSnapshot["trackedKeys"];
  /**
   * Проверка доказательства владельца этого запуска — участку, допускающему команду до чтений хоста (P7-14), и приёму
   * делегирования: он кладёт в то хранилище, из которого читает проверка.
   */
  readonly ownerProof?: OwnerProofDeps;
  /** `meta.node_id`. */
  readonly nodeId: string;
  /** Идентификатор этого запуска (`status().boot_id`). Об остановке участок узнаёт своим `bb.onDispose`. */
  readonly bootId: string;
  /** `true` с первого шага выгрузки, даже пока свой хук участка ждёт очереди за чужим ожиданием. */
  readonly stopping: () => boolean;
  /** То самое значение, что получил проверяющий. */
  readonly ownerProofEnabled: boolean;
  /** Проверка присутствия владельца (окно системы, D1204): окно одно на запуск. */
  readonly presence: PresenceWindow;
  /** Состояние этого запуска на момент вызова. */
  readonly status: () => ImperiumStatus;
  /** Сверка этого запуска прошла (D893); в состоянии запуска этого признака нет. */
  readonly reconciled: () => boolean;
  /** Выдать накопившееся в очереди: участок, пишущий в неё мимо команды, будит выдачу сам — иначе ждать постороннего события. */
  readonly wake: () => void;
  /**
   * Заявление участка «по каналу доступна эта операция»: незнакомая операция и повтор пары — отказ, число идёт в `status()`.
   * Регистрацию в `bb` в обход заявления это не ловит: равенство заявленного действительным регистрациям проверяет
   * карточка транспорта (P3C-06) по закрытому перечню `plans/s1-live.md`.
   */
  declare(channel: Transport, operation: string): void;
}

export interface PublicTransportsContext extends TransportsContext {
  readonly archive?: StartedStorage["archive"];
  readonly startupBackup?: StartedStorage["backup"];
  readonly restoreArchive?: (name: string, sha256: string, signal?: AbortSignal) => Promise<BackupResult<RestoredBackup>>;
}

const OPTIONAL_TRANSPORTS = {
  cli: "команду bb imperium",
  idea: "инструмент идей",
  classify: "инструмент классификации",
  codeGraph: "инструмент графа кода",
  architecture: "инструмент архитектурной схемы",
  live: "инструмент живой приёмки",
} as const;
type OptionalTransport = keyof typeof OPTIONAL_TRANSPORTS;

export interface TransportRegistrationContext extends PublicTransportsContext {
  readonly registerOptional: (surface: OptionalTransport, register: () => void) => boolean;
}

export interface Participant {
  /** Не `name`: строку `name: "…"` в композиции сторож транспортов считает именем операции. */
  readonly section: string;
  readonly operations?: (context: OperationsContext) => void | Promise<void>;
  readonly transports?: (context: TransportsContext) => void | Promise<void>;
  readonly publicTransports?: (context: TransportRegistrationContext) => void;
}

export interface ImperiumStatus {
  readonly outcome: "starting" | "ready" | "quarantined" | "safe_mode" | "failed";
  readonly step: StartupStep | null;
  readonly substep: Substep | null;
  readonly participant: string | null;
  readonly reason: string | null;
  readonly steps: readonly StartupStep[];
  readonly substeps: readonly Substep[];
  readonly operations: number;
  readonly transports: Readonly<Record<Transport, number>>;
  readonly transport_warnings: readonly string[];
  /** Операции владельца открыты (D1181: переключателя нет) — то же значение, что получает проверка права. */
  readonly ownerProofEnabled: boolean;
  readonly declared: readonly Declaration[];
  readonly held: boolean;
  /** Новый при каждом старте; в базе не хранится. */
  readonly boot_id: string;
  readonly pending: number | null;
  readonly unknown: number | null;
  /** Порченые строки `pending` (D748): не выдаются и после снятия, в `pending_held` и отпечаток не входят. */
  readonly unreadable: readonly string[] | null;
  /** Обязательства остановки `request_stop` (D810): не эффект — их нет ни в `pending_held`, ни в отпечатке. */
  readonly stop_requests: number | null;
  /** Остановки, отклонённые хостом и не повторённые (P3D-05e): попытка, код из закрытого перечня, время. */
  readonly refused_stops: readonly RefusedStop[] | null;
  /** Сообщения, снятые потому, что попытка остановлена либо останавливается (D881). */
  readonly refused_sends: readonly RefusedSend[] | null;
  /** Идентификаторы удержанных строк `pending` по возрастанию и отпечаток этого списка (его подтверждает P3D-01d). */
  readonly pending_held: readonly string[] | null;
  readonly pending_hash: string | null;
  /** Режим запуска и ключ причины; в любом режиме, кроме `normal`, выдача закрыта, остановки тоже не уходят. `null` — до него не дошли. */
  readonly mode: string | null;
  readonly mode_reason: string | null;
  /** Идентификаторы строк `pending`, которые сейчас держит режим (любой, кроме `normal`), остановки тоже; `null` — базы нет. */
  readonly mode_held: readonly string[] | null;
  /** Причина безопасного режима хранилища: запись закрыта, события хоста не принимаются; `null` — запись открыта. */
  readonly storage_safe_mode: string | null;
  /** Проверка журнала при этом старте (D750); `null` — до неё старт не дошёл. */
  readonly journal: "ok" | "down" | null;
  /** Код причины при `down`; текста ошибки и записей журнала здесь нет. */
  readonly journal_reason: "tamper_suspected" | null;
  readonly main_toolset_fallback?: string;
}

/** Читатель состояния регистрируется до хранилища и работает при любом исходе. */
export type DiagnosticsReader = (context: { readonly bb: BbPluginApi; readonly status: () => ImperiumStatus }) => void;

/**
 * Единственный получатель функции снятия удержания: наблюдатель результата своей команды (после фиксации). `release`
 * действует только в `ready`: для новой команды либо после сбоя наблюдателя того же события. `boot_id` сверяет получатель.
 */
export interface EffectsReceiver {
  readonly operation: string;
  observe(result: Result, release: () => void, context: { readonly command: unknown; readonly bootId: string }): void;
}

export interface ImperiumParts {
  readonly registerStorage: StorageStarter;
  readonly compose: ComposeApplication;
  readonly loadSnapshot: GuardDeps["loadSnapshot"];
  /** Обработчики событий хоста; возвращённая функция снимает подписки при выгрузке. */
  readonly registerHandlers: (storage: StartupStorage, tick: () => Promise<TickSummary>, host: HandlerHost) => void | (() => void) | Promise<void | (() => void)>;
  readonly reconcile: Reconciler;
  readonly participants: readonly Participant[];
  readonly diagnostics: readonly DiagnosticsReader[];
  readonly unavailableCli?: (bb: BbPluginApi, reason: string | null) => void;
  readonly effectsRelease: EffectsReceiver | null;
  /** Идентификаторы строк — приложения и остановок. Нет поля — случайные UUID. */
  readonly newId?: () => string;
  /** Один раз за запуск, после идентичности и до `compose`; нет — приложение свидетельств не принимает. */
  readonly subject?: (context: SubjectContext) => SubjectParts;
  /** Проверка присутствия; нет поля — недоступна. */
  readonly presence?: OwnerPresence;
}

export interface ImperiumHandle {
  status(): ImperiumStatus;
  /** Тики идут по одному; без диспетчера — пропуск `not_started`. */
  tick(): Promise<TickSummary>;
}

/** Адаптера доставки на другой узел нет: определённый отказ до отправки, строка `failed` без повтора. */
const NO_FEDERATION: FederationOut = {
  sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "federation_unavailable") }),
};

const NOT_STARTED: TickSummary = { skipped: "not_started", claimed: 0, done: 0, failed: 0, unknown: 0, retried: 0, errors: [] };

interface Progress {
  substeps: Substep[];
  participant: string | null;
  operations: number;
  readonly declared: Declaration[];
  readonly warnings: string[];
}

/** Всё изменяемое состояние одного старта. */
interface Boot {
  /** Значения, которые не должны уйти в журнал и записи (P7-08b), и журнал хоста через их очистку. */
  readonly sensitive: SensitiveSnapshot;
  readonly log: ReturnType<typeof cleanLog>;
  readonly bb: BbPluginApi;
  readonly parts: ImperiumParts;
  readonly id: string;
  readonly clock: ClockPort;
  readonly hold: EffectHold;
  readonly progress: Progress;
  readonly outcomes: Map<string, OutcomeHandler>;
  readonly gate: ReadyGate;
  readonly transportsToPublish: (() => void)[];
  tidyEnabled?: () => Promise<boolean>;
  ideasDirectory?: () => Promise<string>;
  /** Плагин выгружен: старт дальше не идёт. */
  disposed: boolean;
  readonly abort: AbortController;
  unsubscribe: (() => void) | null;
  storage: StartedStorage | null;
  journal: ImperiumStatus["journal"];
  mainToolsetFallback?: string;
  outcome: StartupOutcome | null;
  dispatcher: Dispatcher | null;
  mode: BootMode | null;
  /** Сверка этого запуска прошла: до этого всё, что создаёт либо продолжает работу, удержано (D893). */
  reconciled: boolean;
  inFlight: Promise<unknown>;
  failedReleaseEvent?: string;
}

/** Переключателя «Операции владельца» нет (D1181): действия `govern` и `admin` открыты, право проверяется как прежде. */
const OWNER_OPERATIONS_OPEN = true;

type QueueStatus = Pick<ImperiumStatus, "pending" | "unknown" | "unreadable" | "stop_requests" | "refused_stops" | "refused_sends" | "pending_held" | "pending_hash" | "mode_held">;

const NO_QUEUE: QueueStatus = { pending: null, unknown: null, unreadable: null, stop_requests: null, refused_stops: null, refused_sends: null, pending_held: null, pending_hash: null, mode_held: null };

function queueOf(boot: Boot): QueueStatus {
  const uow = boot.storage?.uow;
  const read = uow?.read((rd) => readQueue(rd));
  if (uow === undefined || read === undefined) return NO_QUEUE;
  const { pending, unknown, unreadable } = read;
  const { ids, hash } = heldList(pending, boot.hold.holds);
  return {
    pending: pending.length + unreadable.length, unknown, unreadable, stop_requests: pending.filter(isStopRequest).length,
    refused_stops: uow.read((rd) => refusedStops(rd)), refused_sends: uow.read((rd) => refusedSends(rd)),
    pending_held: ids, pending_hash: hash,
    mode_held: modeHeld(boot, pending),
  };
}

/** Что сейчас держит режим: не `normal` у зонда или безопасный режим — всё; сверка ещё не прошла — всё, кроме остановки своей попытки. */
function modeHeld(boot: Boot, pending: QueueView["pending"]): string[] {
  const closed = boot.storage!.safeMode.current() !== null || (boot.mode !== null && boot.mode.current().mode !== "normal");
  if (closed) return pending.map((row) => row.id);
  return boot.reconciled ? [] : pending.filter(isHeldRow).map((row) => row.id);
}

/** Режим для состояния; `null` — до него старт не дошёл. */
const shownMode = (boot: Boot) => (boot.mode === null ? null : modeBeforeReconcile(boot.mode.current(), boot.reconciled));

/** Единственный признак успешного старта в журнале: счётчик удержанных и режим, без значений и идентификаторов. */
function readyLine(boot: Boot): string {
  const status = statusOf(boot);
  const held = new Set([...(status.pending_held ?? []), ...(status.mode_held ?? [])]).size;
  return `Империум готов: удержано намерений ${held}, режим ${status.mode}`;
}

function failureOf(outcome: StartupOutcome | null): Pick<ImperiumStatus, "outcome" | "step" | "reason"> {
  if (outcome === null) return { outcome: "starting", step: null, reason: null };
  if (outcome.status === "ready") return { outcome: "ready", step: null, reason: null };
  if (outcome.status === "failed") {
    const { code, reason } = outcome.error;
    return { outcome: "failed", step: outcome.step, reason: reason === undefined ? code : `${code}/${reason}` };
  }
  return { outcome: outcome.status, step: "load_identity", reason: outcome.reason };
}

function statusOf(boot: Boot): ImperiumStatus {
  const { substeps, participant, operations, declared } = boot.progress;
  const count = (channel: Transport): number => declared.filter((pair) => pair.channel === channel).length;
  const failure = failureOf(boot.outcome);
  const stopped = failure.outcome === "failed" && failure.step === "register_handlers";
  return {
    ...failure,
    substep: stopped ? (substeps.at(-1) ?? null) : null,
    participant: stopped ? participant : null,
    steps: boot.outcome?.steps ?? [],
    substeps: [...substeps],
    operations,
    transports: { rpc: count("rpc"), cli: count("cli"), tool: count("tool") },
    transport_warnings: [...boot.progress.warnings],
    declared: declared.map((pair) => ({ ...pair })),
    ownerProofEnabled: OWNER_OPERATIONS_OPEN,
    held: boot.hold.engaged(),
    boot_id: boot.id,
    mode: shownMode(boot)?.mode ?? null,
    mode_reason: shownMode(boot)?.blockKey ?? null,
    storage_safe_mode: boot.storage?.safeMode.current() ?? null,
    journal: boot.journal,
    journal_reason: boot.journal === "down" ? "tamper_suspected" : null,
    ...(boot.mainToolsetFallback ? { main_toolset_fallback: boot.mainToolsetFallback } : {}),
    ...queueOf(boot),
  };
}

function tickOf(boot: Boot): Promise<TickSummary> {
  const urgent = boot.dispatcher?.stopsWhilePreparing();
  if (urgent) {
    boot.inFlight = Promise.allSettled([boot.inFlight, urgent]).then(() => undefined);
    return urgent;
  }
  const next = boot.inFlight.then(async () => {
    const summary = await (boot.dispatcher?.tick() ?? NOT_STARTED);
    releaseDrainedHold(boot);
    return summary;
  });
  boot.inFlight = next.catch(() => undefined);
  return next;
}

/** Тик по собственному почину — после команды и после готовности (D748): его отказ не меняет ответ и не роняет старт. */
function tickQuietly(boot: Boot): void {
  tickOf(boot).then(
    ({ errors }) => void (errors.length > 0 && boot.log.error(`Тик диспетчера: ошибок ${errors.length}`)),
    () => boot.log.error("Тик диспетчера завершился ошибкой"),
  );
}

/** Повтор уже записанной команды отдаёт прежний исход. */
function isRecorded(boot: Boot, raw: unknown): boolean {
  const id = (raw as { command_id?: unknown } | null)?.command_id;
  return typeof id === "string" && boot.storage!.uow.read((rd) => findCommand(rd, id)) !== undefined;
}

/** Признак этого запуска: выгруженный прежним «да» не отвечает — по нему пускают работу и снимают удержание. */
const isReconciled = (boot: Boot): boolean => boot.reconciled && !boot.disposed;

/** Выполняет команду получателя снятия: сбой получателя не превращает исполненную команду в сбой. */
function executeReleasing(boot: Boot, receiver: EffectsReceiver, application: Application, raw: unknown, evidence: ChannelEvidence): Result {
  const replay = isRecorded(boot, raw);
  const result = application.execute(raw, evidence);
  const recovering = result.event_id !== null && result.event_id === boot.failedReleaseEvent;
  let failed = false;
  const release = (): void => {
    if (failed || (replay && !recovering) || !boot.gate.isReady() || !isReconciled(boot)) return;
    boot.hold.release();
    delete boot.failedReleaseEvent;
  };
  try {
    receiver.observe(result, release, { command: raw, bootId: boot.id });
  } catch {
    failed = true;
    if (result.status === "ok" && result.event_id !== null && boot.hold.engaged()) boot.failedReleaseEvent = result.event_id;
    boot.log.error(`Получатель снятия удержания завершился ошибкой: ${receiver.operation}`);
  }
  return result;
}

/** Приложение для транспортов: после `execute` — получатель снятия своей команды и тик. */
function observed(boot: Boot, application: Application): Application {
  return {
    execute(raw: unknown, evidence: ChannelEvidence): Result {
      const receiver = boot.parts.effectsRelease;
      const result = receiver !== null && (raw as { name?: unknown } | null)?.name === receiver.operation
        ? executeReleasing(boot, receiver, application, raw, evidence)
        : application.execute(raw, evidence);
      if (result.status === "ok" || result.status === "accepted_pending") tickQuietly(boot);
      return result;
    },
  };
}

const CHANNELS: readonly Transport[] = ["rpc", "cli", "tool"];

function declarer(boot: Boot, names: ReadonlySet<string>): TransportsContext["declare"] {
  const { declared } = boot.progress;
  return (channel, operation) => {
    if (!CHANNELS.includes(channel)) throw new Error(`declare: неизвестный канал «${channel}»`);
    if (!names.has(operation)) throw new Error(`declare: операция «${operation}» не зарегистрирована`);
    if (declared.some((pair) => pair.channel === channel && pair.operation === operation)) throw new Error(`declare: пара «${channel} ${operation}» уже объявлена`);
    declared.push({ channel, operation });
  };
}

function outcomeRegistry(boot: Boot): OperationsContext["outcomes"] {
  return {
    on(kind, handler) {
      if (boot.progress.substeps.includes("seal")) throw new Error(`Регистрация закрыта: обработчик вида «${kind}» подключают в фазе operations`);
      if (boot.outcomes.has(kind)) throw new Error(`outcomes: у вида «${kind}» уже есть обработчик`);
      boot.outcomes.set(kind, handler);
    },
  };
}

/** Обрывает шаг старта после выгрузки: `reason` = `step_exception/unloaded`. */
function alive(boot: Boot): void {
  if (boot.disposed) throw Object.assign(new Error("unloaded"), { code: "unloaded" });
}

/** Свой узел; участкам фазы `operations`, где контекст несёт только хранилище. */
export function nodeIdOf(storage: StartupStorage): string {
  const meta = storage.uow.read((rd) => readMeta(rd));
  if (!meta.ok || meta.value === null) throw new Error("meta_unreadable");
  return meta.value.nodeId;
}

function composeFor(boot: Boot, storage: StartupStorage, nodeId: string, subject: SubjectParts | undefined): ReturnType<ComposeApplication> {
  return boot.parts.compose({
    uow: storage.uow, originNodeId: nodeId, now: boot.clock.now, newId: idsOf(boot), loadSnapshot: boot.parts.loadSnapshot,
    ownerProofEnabled: OWNER_OPERATIONS_OPEN,
    ...(subject === undefined ? {} : { boundary: subject.boundary, ownerProof: subject.ownerProof, ownerConfigured: subject.ownerConfigured }),
    reportPersistFailure: ({ name, code }) => boot.log.warn(`Отказ записи исхода команды: ${name} ${code}`),
  });
}

const idsOf = (boot: Boot): (() => string) => boot.parts.newId ?? randomUUID;

const stopsOf = (boot: Boot, nodeId: string): StopDeps => ({ nodeId, clock: boot.clock, newId: idsOf(boot) });

/** Пока режим не определён, пуск закрыт. */
const startupOf = (boot: Boot): OperationsContext["startup"] => ({
  id: boot.id,
  journal: () => boot.journal,
  readOnly: () => boot.mode?.current().mode !== "normal",
});

/** Участки в две фазы: все операции, закрытие реестра, затем все транспорты. */
async function registerParticipants(boot: Boot, storage: StartupStorage): Promise<void> {
  const { progress, parts, clock } = boot;
  progress.substeps.push("application");
  const nodeId = nodeIdOf(storage);
  const subject = parts.subject?.({ uow: storage.uow, nodeId, bootId: boot.id, log: (line) => boot.log.warn(line) });
  const composed = composeFor(boot, storage, nodeId, subject);
  const names = new Set<string>();
  const effects: EffectsView = {
    held: () => boot.hold.engaged(),
    holds: (row) => boot.hold.holds(row),
    counts: () => (({ pending, unknown }) => ({ pending, unknown }))(queueOf(boot)),
  };
  const registerOperation: OperationsContext["registerOperation"] = (name, handler, action, immediate, admit) => {
    composed.registerOperation(name, handler, action, immediate, admit);
    names.add(name);
    progress.operations += 1;
  };
  progress.substeps.push("operations");
  const outcomes = outcomeRegistry(boot);
  const stops = stopsOf(boot, nodeId);
  for (const participant of parts.participants) {
    progress.participant = participant.section;
    await participant.operations?.({ registerOperation, permissions: composed.permissions, storage, clock, effects, outcomes, stops, startup: startupOf(boot), reconciled: () => isReconciled(boot) });
    alive(boot);
  }
  progress.participant = null;
  progress.substeps.push("seal");
  composed.ready();
  progress.substeps.push("transports");
  const application = observed(boot, composed.application);
  const declare = declarer(boot, names);
  const context: TransportsContext = {
    bb: boot.bb, application, permissions: composed.permissions, clock, effects, declare, storage, nodeId, bootId: boot.id,
    ...(boot.tidyEnabled === undefined ? {} : { tidyEnabled: boot.tidyEnabled }),
    ...(boot.ideasDirectory === undefined ? {} : { ideasDirectory: boot.ideasDirectory }),
    trackKeys: boot.sensitive.trackedKeys,
    stopping: () => boot.disposed,
    ownerProofEnabled: OWNER_OPERATIONS_OPEN,
    presence: presenceWindow(boot.parts.presence ?? NO_PRESENCE),
    status: () => statusOf(boot),
    reconciled: () => boot.reconciled,
    wake: () => tickQuietly(boot),
    ...(subject === undefined ? {} : { boundary: subject.boundary, ownerProof: subject.ownerProof }),
  };
  for (const participant of parts.participants) {
    progress.participant = participant.section;
    await participant.transports?.(context);
    alive(boot);
    if (participant.publicTransports) registerPublicTransports(boot, context, participant.publicTransports);
  }
  progress.participant = null;
}

function registerOptional(boot: Boot, surface: OptionalTransport, register: () => void): boolean {
  try {
    register();
    return true;
  } catch {
    const warning = `Не удалось зарегистрировать ${OPTIONAL_TRANSPORTS[surface]}.`;
    boot.progress.warnings.push(warning);
    boot.log.warn(warning);
    return false;
  }
}

function registerPublicTransports(boot: Boot, context: TransportsContext, register: NonNullable<Participant["publicTransports"]>): void {
  const publish = () => register({
    ...context,
    registerOptional: (surface, setup) => registerOptional(boot, surface, setup),
    archive: boot.storage?.archive,
    startupBackup: boot.storage?.backup,
    restoreArchive: (name, sha256, signal) => restoreArchive(boot, context.storage, name, sha256, signal),
  });
  if (boot.outcome?.status === "safe_mode" && boot.outcome.reason === "backup_required") boot.transportsToPublish.push(publish);
  else publish();
}

/**
 * Перечитывание нужно, когда в очереди есть эффект со значениями (или снимок ещё не получен); смены настроек между тиками несёт
 * `onChange`. Очередь из одних остановок ничего не ждёт: ответ `true` без ожидания, тик берёт строки сразу.
 */
const freshValues = (sensitive: SensitiveSnapshot, storage: StartupStorage): boolean | Promise<boolean> =>
  sensitive.loaded() && storage.uow.read(readQueue).pending.every((row) => isClosedStop(row.kind, row.payload)) ? true : sensitive.refresh();

/** Диспетчер и обработчики событий. До `ready` диспетчер не берёт ничего. */
async function startDelivery(boot: Boot, storage: StartupStorage, tidyEnabled: () => Promise<boolean>): Promise<void> {
  alive(boot);
  boot.progress.substeps.push("handlers");
  const nodeId = nodeIdOf(storage);
  const stops = stopsOf(boot, nodeId);
  const mode = startBootMode(boot.bb, storage, nodeId, boot.log);
  boot.mode = mode;
  const writable = (): boolean => mode.current().mode === "normal";
  // Обязательства разбираются до готовности (P3D-05b); дальше — перед каждой выдачей. Отказ останавливает старт.
  const recovered = storage.uow.run((tx) => recoverStops(tx, stops));
  if (!recovered.ok) throw Object.assign(new Error("stops"), { code: `stops_${recovered.error.code}` });
  const usage = { bb: boot.bb, uow: storage.uow, nodeId, now: boot.clock.now };
  const usageNotice = watchPipelineUsage(usage, boot.log.warn);
  const toolsets = roleToolsetRuntime(boot.bb, storage.uow, nodeId, boot.clock.now, boot.log.warn, code => {
    boot.mainToolsetFallback = code;
    boot.log.warn("imperium.main_toolset_fallback " + code);
  });
  watchToolsetCopies(boot.bb, () => boot.gate.isReady() && writable(), toolsets.sweep);
  const reads = reconciliationSdk(boot.bb.sdk);
  const retryReads = { threads: createThreadsAdapter({ threads: reads }), pluginId: boot.bb.pluginId };
  const dispatch = { uow: storage.uow, clock: boot.clock, nodeId, newId: randomUUID, createdBy: "orchestration", pluginId: boot.bb.pluginId };
  const retry = cardRetryGate(dispatch, (project, signal, budgetMs) => {
    const { controls, probe } = storage.uow.read(rd => projectControls(rd, project));
    return projectReading(reads, retryReads, project, controls, controls, signal, probe, budgetMs);
  }, () => eventReadRevision(reads));
  const dispatcher = createDispatcher({
    recoverStops: (tx) => recoverStops(tx, stops),
    uow: storage.uow, outbox: createOutboxRepository(storage.uow, holdFrozenSpawn), clock: boot.clock,
    // Адаптер потоков получает `bb.sdk` целиком и сам берёт из него `threads`: ручку тредов вне `threads.ts` никто не держит.
    threads: createThreadsAdapter(boot.bb.sdk, tidyArchiveCheck({ ...usage, enabled: tidyEnabled }), boot.bb.pluginId, usageArchiveCheck(usage),
      toolsets.prepare),
    spawnClaimAtCall: true, reconcileSignal: boot.abort.signal, repeatSpawn: retry,
    refuseStop(row, threadId) {
      const decision = storage.uow.run(tx => refuseAutomaticStop(tx, dispatch, row, threadId));
      return !decision.ok || decision.value;
    },
    federation: NO_FEDERATION, isReady: () => boot.gate.isReady() && writable(), safeMode: storage.safeMode.current, held: boot.hold.holds, callTimeoutMs: DEFAULT_CALL_TIMEOUT_MS,
    fresh: () => freshValues(boot.sensitive, storage),
    pace: spawnPace(boot.clock.now), defer: (delay, run) => void timerClock(boot.clock).schedule(delay, run),
    refuseSpawn: launchRefusal(storage.uow),
    onOutcome: async (row, outcome, refusal) => {
      await boot.outcomes.get(row.kind)?.(row, outcome, refusal);
      if (row.kind === "thread.spawn") noticeUsageSpawn(usageNotice, outcome);
    },
  });
  dispatcher.start();
  boot.dispatcher = dispatcher;
  const unsubscribe = (await boot.parts.registerHandlers(storage, () => tickOf(boot), { bb: boot.bb, nodeId, clock: boot.clock, writable, log: boot.log })) ?? null;
  // Выгрузка уже прошла: подписку, вернувшуюся позже неё, снимать некому, кроме нас.
  boot.unsubscribe = unsubscribe;
  if (boot.disposed) unsubscribeNow(boot);
  alive(boot);
}

/** Снимает подписки на события хоста; бросившая отписка не мешает остановить диспетчер. */
function unsubscribeNow(boot: Boot): void {
  // Выгрузка видна раньше своего хука: снять подписку могут и он, и поздний ответ регистрации — ровно один раз.
  const { unsubscribe } = boot;
  boot.unsubscribe = null;
  try {
    unsubscribe?.();
  } catch {
    boot.log.error("Отписка от событий хоста завершилась ошибкой");
  }
}

/** Синхронная часть выгрузки, в порядке, обратном старту: отписка, остановка диспетчера. Повтор ничего не меняет. */
function halt(boot: Boot): void {
  if (boot.disposed) return;
  boot.disposed = true;
  boot.abort.abort();
  boot.mode?.stop();
  unsubscribeNow(boot);
  boot.dispatcher?.stop();
}

/** BB ждёт хуки по одному, от последнего к первому. Первый вызванный хук сразу отменяет запуск. */
function withEarlyHalt(bb: BbPluginApi, stop: () => void): BbPluginApi {
  const onDispose: BbPluginApi["onDispose"] = (hook) => bb.onDispose(() => {
    stop();
    return hook();
  });
  return Object.create(bb, { onDispose: { value: onDispose } });
}

/** Выгрузка до конца: синхронная часть и ожидание идущего тика. */
async function unload(boot: Boot): Promise<void> {
  halt(boot);
  await boot.inFlight;
}

/** Сверка этого запуска с проверкой выгрузки после каждого ожидания: выгруженный старт `ready` не получает. */
async function reconcileNow(boot: Boot, reconcile: Reconciler, storage: StartupStorage): Promise<void> {
  alive(boot);
  await reconcile.attempts(storage);
  alive(boot);
  await reconcile.artifacts(storage);
  alive(boot);
  boot.reconciled = true;
  // При испорченном журнале прошлому запуску верить нечем: держится всё, как до сверки (D821).
  if (boot.journal !== "down") boot.hold.reconciled();
  releaseEmptyHold(boot, storage);
}

/** Сверка прошла и удерживать нечего — удержание снимается само (D1181); при испорченном журнале и с намерениями остаётся. */
function releaseEmptyHold(boot: Boot, storage: StartupStorage): void {
  if (boot.journal === "down") return;
  const { pending } = storage.uow.read((rd) => readQueue(rd));
  if (heldList(pending, boot.hold.holds).ids.length === 0) boot.hold.release();
}

/**
 * Удержанные намерения кончились уже после старта — владелец не продолжил, а остановил их попытки (D1205): после разбора
 * остановок тиком снимает тот же путь, что при чистом старте. Неясные исходы, как и там, не держат (D1211): такой эффект сам
 * не повторяется и остаётся виден у своей задачи.
 */
function releaseDrainedHold(boot: Boot): void {
  const { storage } = boot;
  if (storage === null || !boot.hold.engaged() || !isReconciled(boot)) return;
  releaseEmptyHold(boot, storage);
}

/**
 * Сверка стартует только в режиме `normal` (T257, D843). Не `normal` на шаге старта — она запускается сама, когда зонд вернёт
 * режим; до её успеха выдача закрыта и режим `normal` не показывается (D893).
 */
function whenNormal(boot: Boot, reconcile: Reconciler): Reconciler {
  return {
    attempts: async (storage) => {
      if (boot.mode!.current().mode === "normal") return reconcileNow(boot, reconcile, storage);
      boot.mode!.onNormal(() => void reconcileNow(boot, reconcile, storage).then(
        () => tickQuietly(boot),
        // Выгрузка обрывает сверку отказом: это не сбой.
        () => void (boot.disposed || boot.log.error("Сверка после возврата режима не прошла: выдача закрыта до перезапуска")),
      ));
    },
    // Сверка артефактов идёт вместе со сверкой попыток.
    artifacts: async () => undefined,
  };
}

/** Тот же последовательный вход, что у тиков диспетчера. Копия не подменяет подключение хоста. */
function restoreArchive(boot: Boot, storage: StartupStorage, name: string, sha256: string, signal?: AbortSignal): Promise<BackupResult<RestoredBackup>> {
  const next = boot.inFlight.then(async () => {
    if (boot.disposed || signal?.aborted) return backupFail("restore_failed", "Восстановление отменено.");
    const archive = boot.storage?.archive?.();
    const result = archive?.restore(name, sha256);
    if (!result) return backupFail("restore_failed", "Хранилище резервных копий недоступно.");
    if (result.ok && !(await rereadRestored(boot, storage))) {
      return backupOk({ warning: "Копия восстановлена. Сверка не завершилась. Перезапустите плагин, чтобы продолжить работу." });
    }
    return result;
  });
  boot.inFlight = next.catch(() => undefined);
  return next;
}

async function rereadRestored(boot: Boot, storage: StartupStorage): Promise<boolean> {
  boot.journal = "ok"; // Цепочка восстановленного журнала проверена в транзакции.
  boot.reconciled = false;
  boot.hold.reset();
  try {
    boot.hold.inherit(storage.uow.read(openIntentIds));
    await reconcileNow(boot, boot.parts.reconcile, storage);
  } catch {
    boot.log.warn("Копия восстановлена. Сверка после восстановления не прошла, выдача закрыта до перезапуска.");
  }
  boot.bb.realtime?.publish("backup-restored", {});
  return boot.reconciled;
}

function scheduleBackups(boot: Boot): void {
  const storage = boot.storage;
  if (!storage?.archive) return;
  boot.bb.background?.schedule("imperium-backup", "0 * * * *", async () => {
    if (boot.disposed || !storage.daily?.()) return;
    const made = storage.archive?.().daily();
    if (made && !made.ok) throw new Error(`Копия Империума не сделана: ${made.error.code}`);
  });
}

function completeStart(boot: Boot): void {
  const { outcome, log } = boot;
  if (outcome?.status !== "failed") scheduleBackups(boot);
  const { substep, participant } = statusOf(boot);
  if (outcome?.status === "failed" && substep !== null) {
    log.error(`Старт остановлен: подшаг ${substep}, участок ${participant ?? "—"}, код ${statusOf(boot).reason}`);
  }
  if (outcome?.status === "ready") {
    log.info(readyLine(boot));
    warmRoleToolset(boot.bb);
    tickQuietly(boot);
  }
  if (boot.storage !== null && !boot.sensitive.loaded()) log.error("Снимок известных значений не получен: sensitive_unavailable");
}

const reconcileFailed = (outcome: StartupOutcome | null): boolean =>
  outcome?.status === "failed" && outcome.step === "reconcile";

const reconcileIssue = (path: string): BackupStartupState => ({
  path, issue: "Не удалось завершить сверку при запуске Империума. Подробности в журнале плагина.",
});

function backupStartupRetry(boot: Boot, run: () => Promise<StartupOutcome>) {
  let pending: Promise<BackupStartupState | null> | undefined;
  let shown = backupStartupState(boot.storage);
  const retry = async () => {
    if (pending) return pending;
    const before = shown;
    const retryable = boot.outcome?.status === "safe_mode" || reconcileFailed(boot.outcome);
    if (before === null || boot.disposed || !retryable) return before;
    pending = run().then((outcome) => {
      boot.outcome = outcome;
      if (boot.disposed) return before;
      shown = backupStartupState(boot.storage);
      if (outcome.status === "ready") completeStart(boot);
      else if (reconcileFailed(outcome)) shown = reconcileIssue(before.path);
      else if (shown === null || outcome.status === "failed") {
        shown = { path: before.path, issue: "Повтор не завершил запуск Империума. Подробности в журнале плагина." };
      }
      return shown;
    }).finally(() => { pending = undefined; });
    boot.inFlight = pending.catch(() => undefined);
    return pending;
  };
  registerBackupStartupRpc(boot.bb, () => shown, retry);
}

export async function startImperium(host: BbPluginApi, parts: ImperiumParts): Promise<ImperiumHandle> {
  const sensitive = createSensitiveSnapshot();
  const bb = withEarlyHalt(host, () => halt(boot));
  const log = cleanLog(bb.log, sensitive.sanitizer.record);
  const boot: Boot = {
    bb, parts, sensitive, log, id: randomUUID(), clock: createClock(), hold: createEffectHold(),
    progress: { substeps: [], participant: null, operations: 0, declared: [], warnings: [] },
    outcomes: new Map(), gate: createReadyGate(), transportsToPublish: [], disposed: false, abort: new AbortController(), unsubscribe: null,
    storage: null, journal: null, outcome: null, dispatcher: null, mode: null, reconciled: false, inFlight: Promise.resolve(),
  };
  bb.onDispose(() => unload(boot));
  const status = () => statusOf(boot);
  for (const reader of parts.diagnostics) reader({ bb, status });
  const capture: StorageStarter = (hostBb, register, quarantine, sanitizer, backups) => {
    alive(boot);
    const started = parts.registerStorage({ storage: hostBb.storage, realtime: bb.realtime }, register, quarantine, sanitizer, backups);
    if (started.ok) boot.storage = started.value;
    return started;
  };
  const started = await startOrchestration(toOrchestrationBb(bb), {
    assertActive: () => alive(boot),
    gate: boot.gate,
    registerHandlers: async (storage, tidyEnabled, ideasDirectory) => {
      alive(boot);
      boot.tidyEnabled = tidyEnabled;
      boot.ideasDirectory = ideasDirectory;
      // До участков снимается список того, что уже брали в выдачу в прошлом запуске.
      try {
        boot.hold.inherit(storage.uow.read(openIntentIds));
      } catch {
        log.warn("Не прочитан снимок очереди при старте: оставшиеся намерения считаются прошлыми");
      }
      await registerParticipants(boot, storage);
      // Участок мог включить безопасный режим: разбирать остановки и поднимать выдачу тогда нечем.
      if (storage.safeMode.current() === null) await startDelivery(boot, storage, tidyEnabled);
    },
    publishTransports: () => {
      alive(boot);
      for (const register of boot.transportsToPublish.splice(0)) register();
    },
    reconcile: whenNormal(boot, parts.reconcile),
    reportJournal: (verdict) => void (boot.journal = verdict.ok ? "ok" : "down"),
    sensitive,
  }, capture);
  boot.outcome = started.outcome;
  if (!boot.disposed) {
    const fallback = parts.unavailableCli;
    if (boot.storage === null && started.outcome.status === "failed" && fallback !== undefined) {
      registerOptional(boot, "cli", () => fallback(bb, failureOf(started.outcome).reason));
    }
    backupStartupRetry(boot, started.retry);
    if (backupStartupState(boot.storage) === null) completeStart(boot);
  }
  return { status, tick: () => tickOf(boot) };
}
