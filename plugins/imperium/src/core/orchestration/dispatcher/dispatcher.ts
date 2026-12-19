// Диспетчер outbox (P3D-01, C-OUT-1 версия 1; ADR-0003 §2): единственный драйвер исполнения намерений.
// Единственное место в `src/core/orchestration`, откуда вызываются изменяющие методы портов (spawnThread, sendToThread,
// stopThread, archiveThread, sendToNode) — и только для строки, взятой `claim` из outbox (ADR-0001 п.4, T123).
// Адаптер ничего не повторяет: решение о повторе — здесь. Неопределённый исход `mutating` → `unknown` и больше не вызывается
// (повтор — только после сверки, P3D-03). `read`/`idempotent` при неопределённом исходе возвращаются в `pending` по политике.
import { z } from "zod";
import {
  ImperiumThreadMetadataSchema, ThreadEnvironmentSchema, adapterError,
  type AdapterError, type AdapterResult, type CallOptions, type ClockPort, type FederationOut, type SpawnThreadRequest, type ThreadsPort,
} from "../../ports/index.ts";
import type { OutboxRepository, OutboxRow } from "../../storage/outbox.ts";
import type { SafeModeReason } from "../../storage/safe-mode.ts";
import type { StorageResult } from "../../storage/sql-port.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import { classifyAdapterError, expectedEffectClass, type IntentKind } from "./effect-classes.ts";
import { withMessageMarker } from "./message-marker.ts";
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

export interface DispatcherDeps {
  readonly uow: UnitOfWork;
  readonly outbox: OutboxRepository;
  readonly clock: ClockPort;
  readonly threads: ThreadsPort;
  readonly federation: FederationOut;
  /** `true` только после шага `ready` порядка старта. */
  readonly isReady: () => boolean;
  /** Состояние безопасного режима/карантина (P3A-07): не `null` — `tick()` ничего не исполняет. */
  readonly safeMode: () => SafeModeReason | null;
  /** Сколько намерений брать за `tick()`; по умолчанию 20. */
  readonly batchLimit?: number;
  /** Предел времени одного вызова адаптера. */
  readonly callTimeoutMs?: number;
  /** Политика повтора по виду; по умолчанию — таблица `retry_policy` (`scope=<вид>`, затем `default`). */
  readonly retryPolicy?: (kind: string) => RetryPolicy;
  /** После перехода строки: потребитель результата (привязка треда — P3D-02). Сбой обработчика попадает в `errors`. */
  readonly onOutcome?: (row: OutboxRow, outcome: DispatchOutcome) => void | Promise<void>;
}

export interface Dispatcher {
  /** Включает цикл; второй экземпляр или повторный вызов — `DispatcherAlreadyRunning`. */
  start(): void;
  stop(): void;
  tick(): Promise<TickSummary>;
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
/** Значение по умолчанию задаёт композиция (`orchestration-core.ts`, P3D-01b); гипотеза до замера A-2. */
export const DEFAULT_CALL_TIMEOUT_MS = 20_000;

/** Один диспетчер на процесс. */
let running = false;

const DEFAULT_BATCH = 20;
const text = z.string().min(1);
const threadIdPayload = z.object({ threadId: text });
const PAYLOADS = {
  "thread.spawn": z.object({
    projectId: text, prompt: z.string(), providerId: text, model: text, environment: ThreadEnvironmentSchema, title: z.string(),
    metadata: ImperiumThreadMetadataSchema,
    reasoningLevel: z.string().optional(), permissionMode: z.string().optional(), parentThreadId: z.string().optional(), lifecycleOwnerThreadId: z.string().optional(),
  }),
  "thread.send": z.object({ threadId: text, text: z.string() }),
  "node.send": z.object({ envelope: z.object({ kind: text, payload: z.string() }) }),
  "thread.stop": threadIdPayload,
  "thread.archive": threadIdPayload,
  "thread.get": threadIdPayload,
} as const satisfies Record<IntentKind, z.ZodType>;

type Settled = { readonly kind: "ok"; readonly value: unknown } | { readonly kind: "definite" | "indefinite"; readonly reason: string };

const describeError = (e: AdapterError): string => `${e.code}: ${e.message}`;
const describeThrown = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : "исключение вызова");

function fromResult(result: AdapterResult<unknown>): Settled {
  return result.ok ? { kind: "ok", value: result.value } : { kind: classifyAdapterError(result.error), reason: describeError(result.error) };
}

export function createDispatcher(deps: DispatcherDeps): Dispatcher {
  if (deps.callTimeoutMs !== undefined && !(Number.isFinite(deps.callTimeoutMs) && deps.callTimeoutMs >= MIN_CALL_TIMEOUT_MS)) {
    throw new InvalidCallTimeout(deps.callTimeoutMs);
  }
  const limit = deps.batchLimit ?? DEFAULT_BATCH;
  const options: CallOptions = deps.callTimeoutMs === undefined ? {} : { timeoutMs: deps.callTimeoutMs };
  const policyOf = deps.retryPolicy ?? ((kind: string) => deps.uow.read((rd) => readRetryPolicy(rd, kind)));
  let owned = false;
  let ticking = false;

  /** Единственная точка вызова портов. Выбор по виду; payload проверен схемой вида. */
  const call = async (kind: IntentKind, row: OutboxRow, payload: unknown): Promise<AdapterResult<unknown>> => {
    switch (kind) {
      case "thread.spawn":
        return deps.threads.spawnThread(payload as SpawnThreadRequest, options);
      case "thread.send": {
        // Текст с маркером уже построен в `settle` (до вызова и вне `try`): здесь только вызов хоста.
        return deps.threads.sendToThread(payload as { threadId: string; text: string }, options);
      }
      case "node.send":
        return deps.federation.sendToNode(row.targetNodeId ?? "", (payload as { envelope: { kind: string; payload: string } }).envelope, options);
      case "thread.stop":
        return deps.threads.stopThread({ threadId: (payload as { threadId: string }).threadId }, options);
      case "thread.archive":
        return deps.threads.archiveThread({ threadId: (payload as { threadId: string }).threadId }, options);
      case "thread.get":
        return deps.threads.getThread({ threadId: (payload as { threadId: string }).threadId }, options);
    }
  };

  const settle = async (row: OutboxRow): Promise<Settled> => {
    const expected = expectedEffectClass(row.kind);
    if (expected === undefined) return { kind: "definite", reason: "unknown_kind" };
    if (expected !== row.effectClass) return { kind: "definite", reason: "effect_class_mismatch" };
    const kind = row.kind as IntentKind;
    const parsed = PAYLOADS[kind].safeParse(row.payload);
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
    try {
      return fromResult(await call(kind, row, payload));
    } catch (error) {
      // Исключение не говорит, дошёл ли вызов до хоста: неопределённый исход (адаптер обычно возвращает значение, а не бросает).
      return { kind: "indefinite", reason: describeThrown(error) };
    }
  };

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
    if (settled.kind === "definite") {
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
    },
    async tick() {
      const empty = (skipped: TickSkip): TickSummary => ({ skipped, claimed: 0, done: 0, failed: 0, unknown: 0, retried: 0, errors: [] });
      const gate = (): TickSkip | null => {
        if (!owned) return "not_started";
        if (!deps.isReady()) return "not_ready";
        return deps.safeMode() === null ? null : "safe_mode";
      };
      const closed = gate();
      if (closed !== null) return empty(closed);
      if (ticking) return empty("tick_in_progress");
      ticking = true;
      try {
        const errors: string[] = [];
        const tally = { done: 0, failed: 0, unknown: 0, retried: 0 };
        let claimed = 0;
        const tickStart = deps.clock.now(); // строки, возвращённые в pending этим tick(), в нём же заново не берутся (next_at ≥ tickStart + 1)
        // По одной строке: ворота проверяются перед каждым намерением, а взятая и не вызванная строка не остаётся `inflight`.
        while (claimed < limit && gate() === null) {
          const taken = deps.outbox.claim(tickStart, 1);
          if (!taken.ok) {
            errors.push(`claim: ${taken.error.code}`);
            break;
          }
          const row = taken.value[0];
          if (row === undefined) break;
          claimed += 1;
          const before = errors.length;
          let outcome: DispatchOutcome;
          try {
            outcome = transition(row, await settle(row), errors, tally);
          } catch (error) {
            // Строка остаётся `inflight`: при старте `recoverOnStart` решит её судьбу. Остальные не берём.
            errors.push(`${row.id}: transition: ${describeThrown(error)}`);
            break;
          }
          if (errors.length > before) continue; // переход не записан: потребитель не должен видеть исход
          try {
            await deps.onOutcome?.(row, outcome);
          } catch (error) {
            errors.push(`${row.id}: onOutcome: ${describeThrown(error)}`);
          }
        }
        return { claimed, ...tally, errors };
      } finally {
        ticking = false;
      }
    },
  };
}
