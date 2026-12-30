// Порядок старта плагина (P3D-01, ADR-0003 §3): open_db → migrate → load_identity → register_handlers → reconcile → ready.
// До `ready` диспетчер ничего не берёт (`ReadyGate`). Хост и его адаптеры сюда приходят шагами-функциями: ядро не знает `bb`.
// Карантин и безопасный режим не дают `ready`: решение владельца и сверка — отдельные команды (P3D-03, P7).
import type { ClockPort } from "../../ports/index.ts";
import { initIdentity, mirrorPersistGen, runStartupIdentityCheck, PERSIST_GEN_KV_KEY, type KvPort } from "../../storage/instance-identity.ts";
import { verifyJournal, type JournalVerdict } from "../../storage/journal.ts";
import { createOutboxRepository, quarantineOutbox } from "../../storage/outbox.ts";
import type { SafeModeReason, SafeModeState } from "../../storage/safe-mode.ts";
import type { StorageResult } from "../../storage/sql-port.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";

export const STARTUP_STEPS = ["open_db", "migrate", "load_identity", "register_handlers", "reconcile"] as const;
export type StartupStep = (typeof STARTUP_STEPS)[number];

export interface StartupStorage {
  readonly uow: UnitOfWork;
  /** То же состояние, что читает `uow`: единственный источник истины о запрете записи. */
  readonly safeMode: SafeModeState;
}

/** Состояние `ready` (шаг 5 ADR-0003 §3): диспетчер читает `isReady`, только `runStartup` его включает. */
export interface ReadyGate {
  isReady(): boolean;
  markReady(): void;
  /** Для повторного старта в том же процессе и тестов. */
  reset(): void;
}

export function createReadyGate(): ReadyGate {
  let ready = false;
  return { isReady: () => ready, markReady: () => void (ready = true), reset: () => void (ready = false) };
}

export interface Reconciler {
  /** Нетерминальные попытки и `outbox` в `inflight|unknown` против `threads.get/list` (P3D-03). */
  attempts(storage: StartupStorage): Promise<void>;
  /** Недоступные артефакты после рестарта (R18-10). */
  artifacts(storage: StartupStorage): Promise<void>;
}

export interface StartupDeps<H> {
  openDb(): H | Promise<H>;
  assertActive?(): void;
  migrate(handle: H): StorageResult<StartupStorage> | Promise<StorageResult<StartupStorage>>;
  readonly kv: KvPort;
  readonly clock: ClockPort;
  /** Источник UUID для идентичности первого запуска. */
  readonly newId: () => string;
  readonly createdBy: string;
  registerHandlers(storage: StartupStorage): void | Promise<void>;
  /** После сверки открываются транспорты, отложенные из-за сбоя копирования. */
  publishTransports?(): void;
  saveReconcile?(run: () => Promise<StartupOutcome>): void;
  readonly reconcile: Reconciler;
  readonly gate: ReadyGate;
  /** Вердикт полной проверки журнала; health `journal` и событие `journal.tamper_suspected` пишет монитор (P3D-07). */
  reportJournal?(verdict: JournalVerdict): void;
}

export interface StartupError {
  readonly code: string;
  /** Без текста исключений хоста: он может содержать данные базы. */
  readonly message: string;
  readonly reason?: string;
}

interface Base {
  /** Шаги в порядке начала исполнения. */
  readonly steps: readonly StartupStep[];
}
export type StartupOutcome =
  | (Base & { readonly status: "ready"; readonly journal: "ok" | "down" })
  | (Base & { readonly status: "quarantined"; readonly reason: SafeModeReason; readonly journal: "ok" | "down" })
  | (Base & { readonly status: "safe_mode"; readonly reason: SafeModeReason; readonly journal: "ok" | "down" })
  | (Base & { readonly status: "failed"; readonly step: StartupStep; readonly error: StartupError });

const safeError = (error: unknown): StartupError => {
  const name = error instanceof Error ? error.name : "Error";
  const code = typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : undefined;
  return code === undefined ? { code: "step_exception", message: name } : { code: "step_exception", message: name, reason: code };
};

function checkIdentityOnStart(deps: StartupDeps<unknown>, { uow, safeMode }: StartupStorage) {
  const active = () => deps.assertActive?.();
  active();
  // После ожидания kv часы проверяются до записи карантина. Сами записи и вход в режим тоже защищены от выгрузки.
  return runStartupIdentityCheck({
    kv: deps.kv, now: () => (active(), deps.clock.now()), createdBy: deps.createdBy,
    uow: {
      read: (fn) => uow.read(fn),
      run: (fn, options) => (active(), uow.run(fn, options)),
    },
    state: {
      current: () => safeMode.current(),
      enter: (reason) => (active(), safeMode.enter(reason)),
    },
    onQuarantine: (_reason, tx) => quarantineOutbox(tx),
  });
}

async function loadIdentity(deps: StartupDeps<unknown>, storage: StartupStorage): Promise<StartupOutcome | { readonly proceed: true; readonly journal: "ok" | "down" }> {
  const { uow, safeMode } = storage;
  // Пока нет проверенной копии, база остаётся на прежней схеме. Идентичность и журнал прочитаем после успешного повтора.
  if (safeMode.current() === "backup_required") {
    return { steps: [], status: "safe_mode", reason: "backup_required", journal: "down" };
  }
  if (safeMode.current() === null) {
    // Первый запуск: ни идентичности, ни зеркала. Пустая база при живом зеркале — не первый запуск, её ловит проверка (identity_missing).
    const hasMeta = uow.read((rd) => rd.get("SELECT 1 AS x FROM meta WHERE key = 'instance_uuid'")) !== undefined;
    let mirrorEmpty = false;
    try {
      mirrorEmpty = (await deps.kv.get(PERSIST_GEN_KV_KEY)) === undefined;
    } catch {
      mirrorEmpty = false; // нечитаемый kv решит проверка: kv_unreadable
    }
    deps.assertActive?.();
    if (!hasMeta && mirrorEmpty) {
      const created = initIdentity(uow, { newId: deps.newId, now: deps.clock.now, createdBy: deps.createdBy });
      if (created.ok) {
        try {
          await mirrorPersistGen(deps.kv, created.value, deps.assertActive);
        } catch {
          /* зеркало не записалось: следующая проверка увидит нечитаемый kv и включит карантин */
        }
      }
    }
  }
  const check = await checkIdentityOnStart(deps, storage);
  deps.assertActive?.();
  const verdict = verifyJournal(uow, { full: true });
  deps.reportJournal?.(verdict);
  const journal: "ok" | "down" = verdict.ok ? "ok" : "down";
  const done = { steps: [] as StartupStep[], journal };
  if (check.status === "quarantined") return { ...done, status: "quarantined", reason: check.reason };
  const mode = safeMode.current();
  if (mode !== null) return { ...done, status: "safe_mode", reason: mode };
  const recovered = createOutboxRepository(uow).recoverOnStart(deps.clock.now());
  if (!recovered.ok) return { steps: [], status: "failed", step: "load_identity", error: { code: recovered.error.code, message: recovered.error.message } };
  return { proceed: true, journal };
}

export async function runStartup<H>(deps: StartupDeps<H>): Promise<StartupOutcome> {
  const steps: StartupStep[] = [];
  const failed = (step: StartupStep, error: StartupError): StartupOutcome => ({ status: "failed", steps: [...steps], step, error });
  let handle: H;
  steps.push("open_db");
  try {
    handle = await deps.openDb();
  } catch (error) {
    return failed("open_db", safeError(error));
  }
  steps.push("migrate");
  let storage: StartupStorage;
  try {
    const migrated = await deps.migrate(handle);
    if (!migrated.ok) return failed("migrate", { code: migrated.error.code, message: migrated.error.message, ...(migrated.error.reason === undefined ? {} : { reason: migrated.error.reason }) });
    storage = migrated.value;
  } catch (error) {
    return failed("migrate", safeError(error));
  }
  steps.push("load_identity");
  let identity: Awaited<ReturnType<typeof loadIdentity>>;
  try {
    deps.assertActive?.();
    identity = await loadIdentity(deps as StartupDeps<unknown>, storage);
  } catch (error) {
    return failed("load_identity", safeError(error));
  }
  if (!("proceed" in identity)) return identity.status === "failed" ? failed("load_identity", identity.error) : { ...identity, steps: [...steps] };
  return finish(deps as StartupDeps<unknown>, storage, steps, identity.journal, failed);
}

async function finish(
  deps: StartupDeps<unknown>, storage: StartupStorage, steps: StartupStep[], journal: "ok" | "down", failed: (s: StartupStep, e: StartupError) => StartupOutcome,
): Promise<StartupOutcome> {
  steps.push("register_handlers");
  try {
    deps.assertActive?.();
    await deps.registerHandlers(storage);
    deps.assertActive?.();
  } catch (error) {
    return failed("register_handlers", safeError(error));
  }
  // Режим мог включиться при регистрации (P31-05b: у члена кластера пропал ключ узла): ни сверки, ни готовности.
  const mode = storage.safeMode.current();
  if (mode !== null) return { status: "safe_mode", reason: mode, steps: [...steps], journal };
  steps.push("reconcile");
  const reconcile = async (): Promise<StartupOutcome> => {
    try {
      deps.assertActive?.();
      await deps.reconcile.attempts(storage);
      deps.assertActive?.();
      await deps.reconcile.artifacts(storage);
      deps.assertActive?.();
    } catch (error) {
      return failed("reconcile", safeError(error));
    }
    try {
      deps.publishTransports?.();
    } catch (error) {
      return failed("register_handlers", safeError(error));
    }
    deps.gate.markReady();
    return { status: "ready", steps: [...steps], journal };
  };
  deps.saveReconcile?.(reconcile);
  return reconcile();
}

export const startup = { run: runStartup, steps: STARTUP_STEPS } as const;
