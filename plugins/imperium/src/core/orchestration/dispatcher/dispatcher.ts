import type { AbortSignalLike } from "../../ports/errors.ts";
// Диспетчер outbox (P3D-01, C-OUT-1 версия 1; ADR-0003 §2): единственный драйвер исполнения намерений.
// Единственное место в `src/core/orchestration`, откуда вызываются изменяющие методы портов (spawnThread, sendToThread,
// stopThread, archiveThread, sendToNode) — и только для строки, взятой `claim` из outbox (ADR-0001 п.4, T123).
// Адаптер ничего не повторяет: решение о повторе — здесь. Неопределённый исход `mutating` → `unknown` и больше не вызывается
// (повтор — только после сверки, P3D-03). `read`/`idempotent` при неопределённом исходе возвращаются в `pending` по политике.
import { isTidyIntent, TIDY_ATTEMPTS, TIDY_MINUTE } from "../../storage/tidy-intent.ts";
import { z } from "zod";
import {
  SpawnMetadataSchema, ThreadEnvironmentSchema, adapterError,
  type AdapterError, type AdapterErrorCode, type AdapterErrorReason, type AdapterResult, type CallOptions, type ClockPort, type FederationOut, type SpawnRequest, type StopThreadRequest, type ThreadsPort,
} from "../../ports/index.ts";
import { SPAWN_DEFERRED, SPAWN_RECHECK, TOOLSET_BUSY } from "../../ports/threads.ts";
import { invalidStopBody } from "../stop/issue.ts";
import { heldWithoutValues, refusalBeforeCall, withParentFallback } from "./dispatch-intent.ts";
import { pacedQueue, type SpawnPace } from "./spawn-pace.ts";
import { claimPreparedSpawn, deferUncalledSpawn, postponePreparedSpawn, type OutboxRepository, type OutboxRow } from "../../storage/outbox.ts";
import { holdFrozenSpawn } from "../../storage/frozen-launch.ts";
import type { SafeModeReason } from "../../storage/safe-mode.ts";
import type { StorageResult } from "../../storage/sql-port.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import { classifyAdapterError, expectedEffectClass, type IntentKind } from "./effect-classes.ts";
import { withMessageMarker } from "./message-marker.ts";
import { isReminderKey } from "../../storage/reminders.ts";
import { decideRetry, readRetryPolicy, type RetryPolicy } from "./retry-policy.ts";

/** Второй `start()` в процессе: конкурирующие повторы запрещены (R11). */
export class DispatcherAlreadyRunning extends Error {
  readonly code = "dispatcher_already_running";
  constructor() {
    super("dispatcher_already_running");
  }
}

export type TickSkip = "not_started" | "not_ready" | "safe_mode" | "tick_in_progress";

export interface TickSummary {
  readonly skipped?: TickSkip;
  readonly claimed: number;
  readonly done: number;
  readonly failed: number;
  readonly unknown: number;
  readonly retried: number;
  /** Отказы записи переходов (строка остаётся `inflight`, при старте её подберёт `recoverOnStart`) и сбои обработчика исхода. */
  readonly errors: readonly string[];
}

export type DispatchOutcome =
  | { readonly status: "done"; readonly value: unknown }
  | { readonly status: "failed" | "unknown" | "retry" | "exhausted"; readonly reason: string };

/** Код определённого отказа хоста (P3D-05e): причина адаптера, а без неё его код. Оба перечня закрытые, текста хоста нет. */
export type HostRefusal = AdapterErrorReason | AdapterErrorCode;

export interface DispatcherDeps {
  /** P7-08b: обновить снимок известных значений перед тиком; `false` — не получен, берутся только остановки. */
  readonly fresh?: () => boolean | Promise<boolean>;
  /** Темп пусков; без него выдача берёт всё, что есть. */
  readonly pace?: SpawnPace;
  /** Отложить следующий разбор: темп пусков не дал взять всё. Без него остаток ждёт чужого разбора. */
  readonly defer?: (delay: number, run: () => void) => void;
  /** Причина не пускать тред, читаемая перед самым вызовом: пока намерение ждало, пускать могло стать нельзя. */
  readonly refuseSpawn?: (payload: unknown) => string | undefined;
  readonly repeatSpawn?: (row: OutboxRow) => ((signal: AbortSignalLike) => Promise<SpawnVerdict>) | undefined;
  readonly refuseStop?: (row: OutboxRow, threadId: string) => boolean;
  readonly reconcileSignal?: AbortSignalLike;
  /** Порт готовит копию до пуска и зовёт `refuseAfterPreparation` прямо перед SDK: намерение берётся только там. */
  readonly spawnClaimAtCall?: true;
  readonly uow: UnitOfWork;
  readonly outbox: OutboxRepository;
  readonly clock: ClockPort;
  readonly threads: ThreadsPort;
  readonly federation: FederationOut;
  /** `true` только после шага `ready` порядка старта. */
  readonly isReady: () => boolean;
  /** Состояние безопасного режима/карантина (P3A-07): не `null` — `tick()` ничего не исполняет. */
  readonly safeMode: () => SafeModeReason | null;
  /** Разбор обязательств остановки и заморозки (P3D-05b) перед каждой выдачей; его сбой — выдач 0. */
  readonly recoverStops: (tx: Tx) => void;
  /** Удержание эффектов (P3D-01c): строка, которую держит, остаётся `pending` и не берётся. Нет поля — не держится ничего. */
  readonly held?: (row: OutboxRow) => boolean;
  /** Сколько намерений брать за `tick()`; по умолчанию 20. */
  readonly batchLimit?: number;
  /** Предел времени одного вызова адаптера. */
  readonly callTimeoutMs?: number;
  /** Политика повтора по виду; по умолчанию — таблица `retry_policy` (`scope=<вид>`, затем `default`). */
  readonly retryPolicy?: (kind: string) => RetryPolicy;
  /** После перехода строки: потребитель результата (привязка треда — P3D-02). Сбой обработчика попадает в `errors`. */
  /** `refusal` — только у определённого отказа хоста на остановку (P3D-05e): в `outcome` его нет, итоги прежние. */
  readonly onOutcome?: (row: OutboxRow, outcome: DispatchOutcome, refusal?: HostRefusal) => void | Promise<void>;
}

export interface Dispatcher {
  /** Включает цикл; второй экземпляр или повторный вызов — `DispatcherAlreadyRunning`. */
  start(): void;
  stop(): void;
  tick(): Promise<TickSummary>;
  stopsWhilePreparing(): Promise<TickSummary> | undefined;
}

/** `callTimeoutMs` меньше предела мутирующего вызова адаптера (`MIN_MUTATING_REMAINING_MS`, ADR-0004 §2а.5а N4). */
export class InvalidCallTimeout extends Error {
  readonly code = "invalid_call_timeout";
  constructor(value: number) {
    super(`invalid_call_timeout: ${value}`);
  }
}

/** Нижний предел `callTimeoutMs`: то же значение, что `MIN_MUTATING_REMAINING_MS` адаптера потоков (ядро адаптер не импортирует). */
export const MIN_CALL_TIMEOUT_MS = 1000;
/** Значение по умолчанию подаёт логика старта (`adapters/bb/imperium-start.ts`, P3D-01c); гипотеза до замера A-2. */
export const DEFAULT_CALL_TIMEOUT_MS = 20_000;

/** Один диспетчер на процесс. */
let running = false;

const DEFAULT_BATCH = 20;
const TOOLSET_TICK_MS = 8000;
const text = z.string().min(1);
const threadIdPayload = z.object({ threadId: text });
const PAYLOADS = {
  "thread.spawn": z.object({
    projectId: text, prompt: z.string(), providerId: text, model: text, environment: ThreadEnvironmentSchema, title: z.string(),
    metadata: SpawnMetadataSchema,
    reasoningLevel: z.string().optional(), permissionMode: z.string().optional(), parentThreadId: z.string().optional(), lifecycleOwnerThreadId: z.string().optional(), parentNotifications: z.literal("off").optional(), parentOptional: z.literal(true).optional(), stopAtOnce: z.literal(true).optional(),
  }),
  "thread.send": z.object({ threadId: text, text: z.string() }),
  "node.send": z.object({ envelope: z.object({ kind: text, payload: z.string() }) }),
  "thread.stop": threadIdPayload.extend({ firstTurnOnly: z.literal(true).optional() }),
  "thread.archive": threadIdPayload,
  "thread.get": threadIdPayload,
} as const satisfies Record<IntentKind, z.ZodType>;

const tidyArchivePayload = threadIdPayload.extend({ campaignId: z.string().min(1) });

type Settled =
  | { readonly kind: "ok"; readonly value: unknown }
  /** `send` — отказал сам вызов отправки в тред, а не проверка до него. */
  | { readonly kind: "definite" | "indefinite"; readonly reason: string; readonly refusal?: HostRefusal; readonly send?: true; readonly uncalledSpawn?: true; readonly recheckSpawn?: true; readonly tidyArchive?: boolean };

const describeError = (e: AdapterError): string => `${e.code}: ${e.message}`;
const describeThrown = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : "исключение вызова");

/** Остановке нужен код отказа (P3D-05e), отправке — признак, что отказал сам вызов; итоги остальных видов прежние. */
function fromResult(result: AdapterResult<unknown>, intent: IntentKind, tidyArchive: boolean): Settled {
  if (result.ok) return { kind: "ok", value: result.value };
  const settled = { kind: classifyAdapterError(result.error), reason: describeError(result.error) };
  if (tidyArchive) return { ...settled, tidyArchive };
  if (intent === "thread.spawn" && result.error.beforeCreation && [TOOLSET_BUSY, SPAWN_DEFERRED, SPAWN_RECHECK].includes(result.error.message)) {
    return { ...settled, uncalledSpawn: true, ...(result.error.message === SPAWN_RECHECK ? { recheckSpawn: true } : {}) };
  }
  if (intent === "thread.stop") return { ...settled, refusal: result.error.reason ?? result.error.code };
  return intent === "thread.send" ? { ...settled, send: true } : settled;
}

const hostRefusal = (settled: Settled): HostRefusal | undefined => (settled.kind === "ok" ? undefined : settled.refusal);

type PreparedIntent = { kind: "ready"; intent: IntentKind; payload: unknown; tidyArchive: boolean } | { kind: "definite"; reason: string };


function prepareIntent(row: OutboxRow): PreparedIntent {
  const expected = expectedEffectClass(row.kind);
  if (expected === undefined) return { kind: "definite", reason: "unknown_kind" };
  if (expected !== row.effectClass) return { kind: "definite", reason: "effect_class_mismatch" };
  const kind = row.kind as IntentKind;
  return preparePayload(row, kind);
}

/** Дополнительное поле принимает только архив, поставленный уборкой. */
function hasTidyPayload(kind: IntentKind, body: unknown, row: OutboxRow): boolean {
  if (kind !== "thread.archive" || typeof body !== "object" || body === null || !("campaignId" in body)) return false;
  const { dedupeKey } = row;
  return typeof dedupeKey === "string" && isTidyIntent({ kind, dedupeKey });
}

function preparePayload(row: OutboxRow, kind: IntentKind): PreparedIntent {
  const body = row.payload;
  if (invalidStopBody(row, kind, body)) return { kind: "definite", reason: "stop_target_invalid" };
  const tidyArchive = hasTidyPayload(kind, body, row);
  const parsed = (tidyArchive ? tidyArchivePayload : PAYLOADS[kind]).safeParse(body);
  if (!parsed.success) return { kind: "definite", reason: "payload_invalid" };
  if (kind === "node.send" && (row.targetNodeId ?? "") === "") return { kind: "definite", reason: "payload_invalid" };
  let payload: unknown = parsed.data;
  if (kind === "thread.send") {
    // Ошибка маркера — определённый отказ ДО вызова хоста (ADR-0003 §2): `failed`, а не `unknown`.
    const { threadId, text } = parsed.data as { threadId: string; text: string };
    try {
      payload = { threadId, text: withMessageMarker(row.id, text) };
    } catch (error) {
      return { kind: "definite", reason: error instanceof Error ? error.message : "message_marker_invalid" };
    }
  }
  return { kind: "ready", intent: kind, payload, tidyArchive };
}

/**
 * Список известных значений обновляется перед тиком; не получен — берутся только остановки из одних идентификаторов: прочее
 * сторож без списка пропустил бы со значением.
 */
function freshened(tick: (blind?: boolean) => Promise<TickSummary>, fresh: DispatcherDeps["fresh"]): () => Promise<TickSummary> {
  if (fresh === undefined) return () => tick();
  // Ответ без ожидания — тик берёт строки сразу: лишних шагов очереди микрозадач между командой и выдачей нет.
  return () => {
    const got = fresh();
    return typeof got === "boolean" ? tick(!got) : got.then((ok) => tick(!ok));
  };
}

const claimDeps = (deps: DispatcherDeps, blind: boolean): DispatcherDeps => (blind ? { ...deps, held: heldWithoutValues(deps.held) } : deps);

/** Разбор обязательств; текст отказа — в сводку тика. */
function recoverFailure(deps: DispatcherDeps): string | undefined {
  try {
    const done = deps.uow.run((tx) => deps.recoverStops(tx));
    return done.ok ? undefined : `stops: ${done.error.code}`;
  } catch (error) {
    return `stops: ${describeThrown(error)}`;
  }
}

type Claim = ReturnType<OutboxRepository["claim"]> | { readonly ok: false; readonly error: { readonly code: string } };

/** По одной строке, после разбора; без удержания — вызов из двух аргументов. */
function claimNext(deps: DispatcherDeps, now: number): Claim {
  const failure = recoverFailure(deps);
  if (failure !== undefined) return { ok: false, error: { code: failure } };
  if (deps.spawnClaimAtCall) return deps.outbox.claim(now, 1, deps.held, true);
  return deps.held === undefined ? deps.outbox.claim(now, 1) : deps.outbox.claim(now, 1, deps.held);
}

type SpawnVerdict = (tx: Tx) => string | undefined;
type ClaimSpawn = (verdict?: SpawnVerdict) => string | undefined;

export function createDispatcher(deps: DispatcherDeps): Dispatcher {
  if (deps.callTimeoutMs !== undefined && !(Number.isFinite(deps.callTimeoutMs) && deps.callTimeoutMs >= MIN_CALL_TIMEOUT_MS)) {
    throw new InvalidCallTimeout(deps.callTimeoutMs);
  }
  const limit = deps.batchLimit ?? DEFAULT_BATCH;
  const options: CallOptions = deps.callTimeoutMs === undefined ? {} : { timeoutMs: deps.callTimeoutMs };
  const policyOf = deps.retryPolicy ?? ((kind: string) => deps.uow.read((rd) => readRetryPolicy(rd, kind)));
  const line = pacedQueue(deps.pace, deps.defer);
  const paced = (from: DispatcherDeps): DispatcherDeps => ({ ...from, held: line.held(from.held)! });

  const repeatChecks = new Map<string, { verdict?: SpawnVerdict; at?: number }>();
  const checkSignal = deps.reconcileSignal ?? { aborted: false, addEventListener() {}, removeEventListener() {} };
  const recheckDelay = 15_000;

  /** Во время чтения намерение остаётся в очереди, остальные строки продолжают выдаваться. */
  function waitForRepeat(row: OutboxRow): boolean {
    const saved = repeatChecks.get(row.id);
    if (saved?.at !== undefined && deps.clock.now() - saved.at < recheckDelay) return false;
    if (saved !== undefined && saved.at === undefined) return true;
    const check = deps.repeatSpawn?.(row);
    if (check === undefined) return false;
    const read: { verdict?: SpawnVerdict; at?: number } = {};
    repeatChecks.set(row.id, read);
    void check(checkSignal).catch(() => () => SPAWN_RECHECK).then(verdict => {
      if (repeatChecks.get(row.id) !== read) return;
      if (gate() !== null) {
        repeatChecks.delete(row.id);
        return;
      }
      if (!deps.uow.read(rd => rd.get("SELECT 1 FROM outbox WHERE id = ? AND state = 'pending'", [row.id]))) {
        repeatChecks.delete(row.id);
        return;
      }
      read.verdict = verdict;
      read.at = deps.clock.now();
      deps.defer?.(0, () => void publicTick());
    });
    return true;
  }

  /** Единственная точка вызова портов. Выбор по виду; payload проверен схемой вида. */
  const call = async (kind: IntentKind, row: OutboxRow, payload: unknown, tickStart: number, claimSpawn: ClaimSpawn): Promise<AdapterResult<unknown>> => {
    switch (kind) {
      case "thread.spawn":
        if (!deps.spawnClaimAtCall) {
          line.sent();
          return deps.threads.spawnThread(withParentFallback(deps.uow, payload as SpawnRequest), options);
        }
        if (row.state !== "pending") line.sent();
        const checked = repeatChecks.get(row.id);
        return deps.threads.spawnThread(withParentFallback(deps.uow, payload as SpawnRequest), {
          ...options, intentId: row.id, toolsetBudget: () => Math.max(0, tickStart + TOOLSET_TICK_MS - deps.clock.now()),
          onToolsetPreparation(active) {
            preparing = active;
            if (active) void tick(true).catch(() => undefined);
          },
          refuseAfterPreparation() {
            if (gate() !== null || deps.held?.(row)) return SPAWN_DEFERRED;
            const refused = refusalBeforeCall(deps.uow, row, deps.clock) ?? deps.refuseSpawn?.(payload);
            const expired = checked !== undefined && (checked.at === undefined || deps.clock.now() - checked.at >= recheckDelay);
            return refused ?? (expired ? SPAWN_RECHECK : claimSpawn(checked?.verdict));
          },
        });
      case "thread.send": {
        // Текст с маркером уже построен в `prepareIntent` (до вызова и вне `try`): здесь только вызов хоста.
        return deps.threads.sendToThread(payload as { threadId: string; text: string }, options);
      }
      case "node.send":
        return deps.federation.sendToNode(row.targetNodeId ?? "", (payload as { envelope: { kind: string; payload: string } }).envelope, options);
      case "thread.stop": {
        const stop = payload as StopThreadRequest;
        return deps.threads.stopThread(stop, deps.refuseStop === undefined ? options : {
          ...options, refuseBeforeStop: () => deps.refuseStop!(row, stop.threadId),
        });
      }
      case "thread.archive": {
        const archive = payload as Parameters<ThreadsPort["archiveThread"]>[0];
        return deps.threads.archiveThread(archive, deps.refuseStop !== undefined && row.dedupeKey?.startsWith("dispatch:archive:") ? {
          ...options, refuseBeforeStop: () => deps.refuseStop!(row, archive.threadId),
        } : options);
      }
      case "thread.get":
        return deps.threads.getThread({ threadId: (payload as { threadId: string }).threadId }, options);
    }
  };

  const settle = async (row: OutboxRow, tickStart: number, claimSpawn: ClaimSpawn): Promise<Settled> => {
    const refusal = refusalBeforeCall(deps.uow, row, deps.clock);
    if (refusal) return { kind: "definite", reason: refusal };
    const prepared = prepareIntent(row);
    if (prepared.kind === "definite") return prepared;
    const refused = prepared.intent === "thread.spawn" ? deps.refuseSpawn?.(prepared.payload) : undefined;
    if (refused !== undefined) return { kind: "definite", reason: refused };
    try {
      return fromResult(await call(prepared.intent, row, prepared.payload, tickStart, claimSpawn), prepared.intent, prepared.tidyArchive);
    } catch (error) {
      // Исключение не говорит, дошёл ли вызов до хоста: неопределённый исход (адаптер обычно возвращает значение, а не бросает).
      return { kind: "indefinite", reason: describeThrown(error), tidyArchive: prepared.tidyArchive };
    }
  };

  /**
   * Напоминание надзора — не работа: определённый отказ host значит «не доставлено», и оно ставится снова по общей политике.
   * Срок следующей выдачи; `undefined` — запись закрывается отказом.
   */
  const redeliverAt = (row: OutboxRow, settled: Exclude<Settled, { kind: "ok" }>, now: number): number | undefined => {
    // Строка без ключа — не напоминание: так же, как перед `guardStop`.
    if (settled.send !== true || !("dedupeKey" in row) || !isReminderKey(row.dedupeKey)) return undefined;
    const decision = decideRetry(policyOf(row.kind), row.attempts, now);
    return decision.retry ? Math.max(decision.nextAt, now + 1) : undefined;
  };

  function settleTidy(row: OutboxRow, failure: Exclude<Settled, { kind: "ok" }>, now: number, check: (operation: string, result: StorageResult<void>) => void): { status: "retry" | "failed" | "unknown"; reason: string } {
    const { reason } = failure;
    if (failure.kind === "indefinite") {
      check("markUnknown", deps.outbox.markUnknown(row.id, { now, error: reason }));
      return { status: "unknown", reason };
    }
    if (row.attempts < TIDY_ATTEMPTS) {
      check("release", deps.outbox.release(row.id, { now, nextAt: now + TIDY_MINUTE, error: reason }));
      return { status: "retry", reason };
    }
    check("markFailed", deps.outbox.markFailed(row.id, { now, error: reason }));
    return { status: "failed", reason };
  }

  const transition = (row: OutboxRow, settled: Settled, errors: string[], tally: { done: number; failed: number; unknown: number; retried: number }): DispatchOutcome => {
    const now = deps.clock.now();
    const check = (what: string, r: StorageResult<void>): void => {
      if (!r.ok) errors.push(`${row.id}: ${what}: ${r.error.code}${r.error.reason === undefined ? "" : `/${r.error.reason}`}`);
    };
    if (settled.kind === "ok") {
      check("markDone", deps.outbox.markDone(row.id, { now }));
      tally.done += 1;
      return { status: "done", value: settled.value };
    }
    if (settled.tidyArchive) {
      const outcome = settleTidy(row, settled, now, check);
      tally[outcome.status === "retry" ? "retried" : outcome.status] += 1;
      return outcome;
    }
    if (settled.kind === "definite") {
      if (settled.uncalledSpawn) {
        check("deferUncalledSpawn", deps.uow.run(tx => deferUncalledSpawn(tx, row, { now, nextAt: now + 1000 })));
        tally.retried += 1;
        return { status: "retry", reason: settled.reason };
      }
      const nextAt = redeliverAt(row, settled, now);
      if (nextAt !== undefined) {
        // Мутирующая запись возвращается в очередь только из `unknown` с подтверждённым отсутствием.
        check("markUnknown", deps.outbox.markUnknown(row.id, { now, error: settled.reason }));
        check("release", deps.outbox.release(row.id, { now, nextAt, error: settled.reason, reconciliation: "absent_confirmed" }));
        tally.retried += 1;
        return { status: "retry", reason: settled.reason };
      }
      check("markFailed", deps.outbox.markFailed(row.id, { now, error: settled.reason }));
      tally.failed += 1;
      return { status: "failed", reason: settled.reason };
    }
    if (row.effectClass === "mutating") {
      check("markUnknown", deps.outbox.markUnknown(row.id, { now, error: settled.reason }));
      tally.unknown += 1;
      return { status: "unknown", reason: settled.reason };
    }
    const decision = decideRetry(policyOf(row.kind), row.attempts, now);
    if (decision.retry) {
      check("release", deps.outbox.release(row.id, { now, nextAt: Math.max(decision.nextAt, now + 1), error: settled.reason }));
      tally.retried += 1;
      return { status: "retry", reason: settled.reason };
    }
    const reason = `retries_exhausted: ${settled.reason}`;
    check("markFailed", deps.outbox.markFailed(row.id, { now, error: reason }));
    tally.failed += 1;
    return { status: "exhausted", reason };
  };

  let owned = false;
  let ticking = false;
  let preparing = false;
  let stoppingAlongside = false;

  const empty = (skipped: TickSkip): TickSummary => ({ skipped, claimed: 0, done: 0, failed: 0, unknown: 0, retried: 0, errors: [] });
  const gate = (): TickSkip | null => {
    if (!owned) return "not_started";
    if (!deps.isReady()) return "not_ready";
    return deps.safeMode() === null ? null : "safe_mode";
  };

  async function tick(blind = false): Promise<TickSummary> {
    const closed = gate();
    if (closed !== null) return empty(closed);
    const urgent = ticking;
    if (urgent && (!preparing || stoppingAlongside)) return empty("tick_in_progress");
    if (urgent) stoppingAlongside = true;
    else ticking = true;
    let claimed = 0;
    try {
      const errors: string[] = [];
      const parked = new Set<string>();
      let parkDelay = Infinity;
      const tally = { done: 0, failed: 0, unknown: 0, retried: 0 };
      const tickStart = deps.clock.now(); // строки, возвращённые в pending этим tick(), в нём же заново не берутся (next_at ≥ tickStart + 1)
      // По одной строке: ворота проверяются перед каждым намерением, а взятая и не вызванная строка не остаётся `inflight`.
      // Отложенный пуск места в пачке не занимает: иначе ждущие машину закрыли бы очередь остальным.
      while (claimed - parked.size < limit && gate() === null) {
        const ready = paced(claimDeps(deps, blind || urgent));
        const source = parked.size ? { ...ready, held: (row: OutboxRow) => parked.has(row.id) || ready.held?.(row) === true } : ready;
        const taken = claimNext(source, urgent ? deps.clock.now() : tickStart);
        if (!taken.ok) {
          errors.push(`claim: ${taken.error.code}`);
          break;
        }
        let row: OutboxRow | undefined = taken.value[0];
        if (row === undefined) break;
        const preview = deps.spawnClaimAtCall === true && row.state === "pending";
        if (preview && waitForRepeat(row)) {
          claimed += 1;
          parked.add(row.id);
          continue;
        }
        let claimedRow: OutboxRow = row;
        const claimSpawn: ClaimSpawn = (verdict) => {
          if (claimedRow.state !== "pending") return verdict === undefined ? undefined : SPAWN_DEFERRED;
          const saved = deps.uow.run(tx => {
            if (holdFrozenSpawn(tx, claimedRow)) return SPAWN_DEFERRED;
            return verdict?.(tx) ?? (claimPreparedSpawn(tx, claimedRow, deps.clock.now()) ? undefined : SPAWN_DEFERRED);
          });
          if (!saved.ok) return SPAWN_DEFERRED;
          if (saved.value !== undefined) return saved.value;
          claimedRow = { ...claimedRow, state: "inflight", attempts: claimedRow.attempts + 1 };
          line.sent();
          return undefined;
        };
        claimed += 1;
        const before = errors.length;
        let outcome: DispatchOutcome;
        let settled: Settled;
        try {
          settled = await settle(row, tickStart, claimSpawn);
          if (preview && deps.repeatSpawn !== undefined) repeatChecks.delete(row.id);
          if (preview && claimedRow.state === "pending") {
            const deferred = settled.kind !== "ok" && settled.uncalledSpawn;
            if (deferred || gate() !== null || claimSpawn() !== undefined) {
              if (settled.kind !== "ok" && settled.recheckSpawn && gate() === null) {
                deps.uow.run(tx => postponePreparedSpawn(tx, claimedRow, deps.clock.now() + recheckDelay));
                parkDelay = Math.min(parkDelay, recheckDelay);
              } else parkDelay = 1000;
              parked.add(row.id);
              tally.retried += 1;
              continue;
            }
          }
          row = claimedRow;
          outcome = transition(row, settled, errors, tally);
        } catch (error) {
          // Строка остаётся `inflight`: при старте `recoverOnStart` решит её судьбу. Остальные не берём.
          errors.push(`${row.id}: transition: ${describeThrown(error)}`);
          break;
        }
        if (errors.length > before) continue; // переход не записан: потребитель не должен видеть исход
        try {
          await deps.onOutcome?.(row, outcome, hostRefusal(settled));
        } catch (error) {
          errors.push(`${row.id}: onOutcome: ${describeThrown(error)}`);
        }
      }
      if (!urgent && parked.size > 0 && gate() === null) {
        // Ответ мог прийти, пока тик ждал другой пуск. Пришедший в это время вызов тика мог быть пропущен.
        if ([...parked].some(id => repeatChecks.get(id)?.at !== undefined)) parkDelay = 0;
        if (Number.isFinite(parkDelay)) deps.defer?.(parkDelay, () => void publicTick());
      }
      return { claimed, ...tally, errors };
    } finally {
      if (urgent) {
        stoppingAlongside = false;
      } else {
        ticking = false;
        line.rest(() => void publicTick(), () => claimed === limit && gate() === null);
      }
    }
  }

  const publicTick = freshened(tick, deps.fresh);

  return {
    start() {
      if (running) throw new DispatcherAlreadyRunning();
      running = true;
      owned = true;
    },
    stop() {
      if (!owned) return;
      owned = false;
      running = false;
      repeatChecks.clear();
    },
    tick: publicTick,
    stopsWhilePreparing: () => preparing ? tick(true) : undefined,
  };
}
