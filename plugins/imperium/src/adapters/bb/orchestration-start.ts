// Проводка запуска Империума (P3D-01, T182, T203): хранилище (registerStorage) → порядок старта (runStartup) → журнал хоста,
// секреты (одни и те же дескрипторы для `bb.settings.define` и `createSecrets`). Ветвления живут здесь: слой композиции — только регистрации.
// Вызывает логика старта продукта (`imperium-start.ts`, P3D-01c); в `server.ts` подключён корень `src/composition/root.ts`.
import { randomUUID } from "node:crypto";
import type { BbPluginApi, PluginStorage } from "@get-bb/plugin-sdk";
import { runStartup, type ReadyGate, type Reconciler, type StartupDeps, type StartupOutcome, type StartupStorage } from "../../core/orchestration/dispatcher/startup.ts";
import { readMeta } from "../../core/storage/meta.ts";
import type { KvPort } from "../../core/storage/kv-port.ts";
import { preStartQuarantine, type StartedStorage, type StartResult, type StorageStartDeps } from "./storage-start.ts";
import { createHostSql, type HostSql } from "./storage.ts";
import type { QuarantineReason } from "../../core/storage/safe-mode.ts";
import { startModeOf, type StartMode } from "../../core/capabilities/start-mode.ts";
import type { CapabilityRow } from "../../core/ports/index.ts";
import { backupConfig, BACKUP_SETTINGS, type BackupConfig } from "./backup-start.ts";
import { createArtifactDir } from "./artifact-dir.ts";
import { createClock, timerClock } from "./clock.ts";
import { cleanLog } from "./events.ts";
import { createHostsAdapter } from "./hosts.ts";
import { runStartupProbe, threadReadRows } from "./probe.ts";
import { createProjectsAdapter } from "./projects.ts";
import { createProvidersAdapter } from "./providers.ts";
import { createSensitiveSnapshot, type SensitiveSnapshot } from "./sensitive-snapshot.ts";
import { createSecrets, secretSettingDescriptors, type HostSecrets, type SecretDescriptor, type SecretSettingsSdk } from "./credential-store.ts";

/** Подписи секретных настроек (B10, ADR-0004): имена — рабочие, до утверждения владельцем набора секретов. */
export const SECRET_LABELS = { mcp_token: "Токен MCP", node_transport_token: "Токен транспорта между узлами" } as const;

const TIDY_SETTING = { type: "boolean", label: "Убирать треды законченных заявок", default: true } as const;
const IDEAS_SETTING = { type: "string", label: "Каталог «Идеи»", default: "" } as const;
type SettingDescriptors = Record<string, SecretDescriptor | typeof TIDY_SETTING | typeof IDEAS_SETTING | (typeof BACKUP_SETTINGS)[keyof typeof BACKUP_SETTINGS]>;

export interface OrchestrationBb {
  readonly storage: Pick<PluginStorage, "database" | "migrate"> & { readonly kv: KvPort } & Partial<Pick<PluginStorage, "experimental_directory">>;
  readonly settings: { define(descriptors: SettingDescriptors): SecretSettingsSdk };
  readonly log: { error(message: string): void; warn(message: string): void };
}

/** Подмножество `BbPluginApi`, которое нужно запуску. */
export function toOrchestrationBb(api: Pick<BbPluginApi, "storage" | "settings" | "log">): OrchestrationBb {
  return {
    storage: api.storage,
    // `define` объявлен обобщённо по дескрипторам, адаптер секретов видит `get`/`experimental_set` с широкими значениями: сужение безопасно,
    // потому что секреты здесь — только `string` с `secret: true`, а настройку владельца читает лишь запуск.
    settings: { define: (descriptors) => api.settings.define(descriptors) as unknown as SecretSettingsSdk },
    log: api.log,
  };
}

/** Запуск хранилища: `registerStorage` из композиции (адаптер не импортирует композицию, ADR-0007). */
export type StorageStarter = (
  /** `realtime` — толчки окну после записи (T1575): запуск хранилища получает его от старта продукта. */
  bb: { readonly storage: OrchestrationBb["storage"]; readonly realtime?: { publish(channel: string, payload: Record<string, never>): unknown } },
  register: (started: StartedStorage) => void,
  /** Итог предварительного карантина (P3D-01c): с причиной разрушающие миграции удержаны. */
  quarantine: QuarantineReason | null,
  /** Очиститель единицы работы (P7-08b): продукт передаёт его всегда. */
  sanitizer?: StorageStartDeps["sanitizer"],
  backups?: BackupConfig,
) => StartResult<StartedStorage>;

// Адаптеры предварительной проверки живут столько же, сколько модуль: выражения better-sqlite3 нельзя отдавать сборщику
// мусора (ADR-0002 §5а).
const preflight = new Set<HostSql>();

/** Карантин до миграций. Проверка, которая бросила, — не «причин нет»: мета считается нечитаемой. */
async function quarantineBeforeStorage(storage: OrchestrationBb["storage"]): Promise<QuarantineReason | null> {
  const sql = createHostSql(storage);
  preflight.add(sql);
  try {
    return await preStartQuarantine(sql.port, storage.kv);
  } catch {
    return "meta_unreadable";
  }
}

export interface OrchestrationHooks {
  readonly gate: ReadyGate;
  readonly assertActive?: () => void;
  registerHandlers(storage: StartupStorage, tidyEnabled: () => Promise<boolean>, ideasDirectory: () => Promise<string>): void | Promise<void>;
  readonly reconcile: Reconciler;
  readonly publishTransports?: () => void;
  /** Вердикт проверки журнала при старте (D750). */
  readonly reportJournal?: StartupDeps<void>["reportJournal"];
  /** Снимок известных значений того, кто пишет свои строки журнала; без него запуск держит свой. */
  readonly sensitive?: SensitiveSnapshot;
}

export interface OrchestrationStarted {
  readonly outcome: StartupOutcome;
  readonly retry: () => Promise<StartupOutcome>;
  readonly secrets: HostSecrets;
  /** Только поля секретов, переданные в `bb.settings.define`. */
  readonly descriptors: Record<string, SecretDescriptor & { readonly secret: true }>;
}

// Формат `name` и `code` для журнала хоста (R2-S1): тот же, что в `causeOf` (storage-start.ts), но проверяется и здесь —
// запись в журнал не доверяет источнику. Всё, что не подходит (посторонний текст, перевод строки, длина > 64), не пишется.
const LOG_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const LOG_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Строка журнала по `cause` отказа миграции; `undefined` — причины нет. */
export function runnerFailureLine(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  const { name, code } = cause as { name?: unknown; code?: unknown };
  const safeName = typeof name === "string" && LOG_NAME.test(name) ? name : "Error";
  return typeof code === "string" && LOG_CODE.test(code)
    ? `Раннер миграций: исключение name=${safeName} code=${code}`
    : `Раннер миграций: исключение name=${safeName}`;
}

/** Повтор зонда после отказа (T427): 5 с, 15 с, 60 с, затем каждые 300 с. */
const PROBE_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000];
const PROBE_RETRY_THEN_MS = 300_000;

interface ProbeFacts {
  readonly status: "ok" | "failed" | "timeout";
  readonly rows: readonly Pick<CapabilityRow, "surface" | "available" | "detail">[];
}

export interface ProbeRetryDeps {
  readonly clock: { schedule(delay: number, run: () => void): () => void };
  readonly probe: () => Promise<ProbeFacts>;
  /** Каждый исход, успех или отказ, пересчитывает режим. */
  readonly apply: (facts: ProbeFacts) => void;
}

/** Зонд сразу, затем повторы только пока он отказывает. Пишущих команд не запускает и никого не ждёт. */
export function startProbeRetry(deps: ProbeRetryDeps): { stop(): void } {
  let stopped = false;
  let cancel: (() => void) | undefined;
  let failures = 0;
  const run = async (): Promise<void> => {
    // Отказ самой сборки зонда — тоже отказ зонда: без него не было бы ни режима, ни повторов.
    const facts = await deps.probe().catch((): ProbeFacts => ({ status: "failed", rows: [] }));
    if (stopped) return;
    deps.apply(facts);
    if (facts.status === "ok") return;
    cancel = deps.clock.schedule(PROBE_RETRY_MS[failures] ?? PROBE_RETRY_THEN_MS, () => void run());
    failures += 1;
  };
  void run();
  return { stop: () => ((stopped = true), cancel?.()) };
}

export interface BootMode {
  current(): StartMode;
  /** Один раз, когда режим впервые после этого вызова станет `normal`; уже `normal` — сразу. */
  onNormal(run: () => void): void;
  stop(): void;
}

/**
 * Режим этого запуска: сразу — по поверхности чтения тредов (та же оценка, что у зонда), дальше — по каждому исходу зонда
 * P3C-05b. Зонд не ждут: готовность он не задерживает.
 */
export function startBootMode(bb: BbPluginApi, storage: StartupStorage, nodeId: string, log: Pick<BbPluginApi["log"], "warn">): BootMode {
  const clock = createClock();
  const modeOf = (facts: ProbeFacts): StartMode => startModeOf({ storageReady: true, probe: { status: facts.status }, rows: facts.rows });
  let mode = modeOf({ status: "ok", rows: threadReadRows(bb) });
  const waiting: (() => void)[] = [];
  const abort = new AbortController();
  const sdk = bb.sdk;
  const retry = startProbeRetry({
    clock: timerClock(clock),
    probe: async () => runStartupProbe({
      probe: {
        nodeId, bb, clock, hosts: createHostsAdapter(sdk), projects: createProjectsAdapter(sdk),
        // Поля по именам, не разворотом: у объекта хоста они могут быть не собственными.
        providers: createProvidersAdapter({ providers: sdk.providers, hosts: sdk.hosts, serverHostId: () => null }), hostVersion: async () => null,
      },
      uow: storage.uow, log: (line) => log.warn(line), options: { signal: abort.signal },
    }),
    apply: (facts) => {
      mode = modeOf(facts);
      if (mode.mode === "normal") for (const run of waiting.splice(0)) run();
    },
  });
  return {
    current: () => mode,
    onNormal: (run) => void (mode.mode === "normal" ? run() : waiting.push(run)),
    stop: () => (waiting.splice(0), retry.stop(), abort.abort()),
  };
}

export async function startOrchestration(bb: OrchestrationBb, hooks: OrchestrationHooks, startStorage: StorageStarter): Promise<OrchestrationStarted> {
  const descriptors = secretSettingDescriptors(SECRET_LABELS);
  // Один вызов `define` на плагин.
  const settings = bb.settings.define({ ...descriptors, tidyFinishedRuns: TIDY_SETTING, ideasDirectory: IDEAS_SETTING, ...BACKUP_SETTINGS });
  const tidyEnabled = async () => {
    const values = await settings.get().catch(() => null);
    return values !== null && values.tidyFinishedRuns !== false;
  };
  const secrets = createSecrets({
    settings,
    descriptors,
    dir: createArtifactDir(bb.storage),
    // До открытия хранилища ключ не читается (fail-closed); после — по `meta.key_state`.
    keyState: () => keyState,
  });
  let keyState: "ok" | "key_missing" = "key_missing";
  const sensitive = hooks.sensitive ?? createSensitiveSnapshot();
  sensitive.attach({ names: Object.keys(descriptors), settings, secrets: secrets.port, keyState: () => keyState });
  const log = cleanLog(bb.log, sensitive.sanitizer.record);
  const { assertActive } = hooks;
  let backups: BackupConfig | undefined;
  let reconcileAgain: (() => Promise<StartupOutcome>) | undefined;
  let previous: StartupOutcome | undefined;
  const deps: StartupDeps<void> = {
    openDb: () => undefined,
    migrate: async () => {
      assertActive?.();
      if (backups === undefined) {
        const initial = await settings.get().catch(() => ({}));
        assertActive?.();
        backups = backupConfig(bb.storage, settings, initial, () => sensitive.known().map(({ value }) => value), log.info);
      }
      await sensitive.refreshSettings();
      assertActive?.();
      const quarantine = await quarantineBeforeStorage(bb.storage);
      assertActive?.();
      const started = startStorage(bb, () => undefined, quarantine, sensitive.sanitizer, backups);
      if (!started.ok) {
        const line = runnerFailureLine(started.error.cause);
        if (line !== undefined) log.error(line);
        return started;
      }
      const { backup } = started.value;
      if (backup.status === "failed") log.warn(`Копия базы перед обновлением не сделана: ${backup.code}`);
      const meta = started.value.uow.read((rd) => readMeta(rd));
      keyState = meta.ok && meta.value !== null && meta.value.keyState === "ok" ? "ok" : "key_missing";
      // Значения известны до регистрации обработчиков и первого тика; не получены — выдача и запись текстов закрыты.
      await sensitive.refreshKey();
      return started;
    },
    assertActive,
    kv: bb.storage.kv,
    clock: createClock(),
    newId: randomUUID,
    createdBy: "orchestration",
    registerHandlers: (storage) => hooks.registerHandlers(storage, tidyEnabled, async () => String((await settings.get()).ideasDirectory ?? "")),
    reconcile: hooks.reconcile,
    publishTransports: hooks.publishTransports,
    saveReconcile: (resume) => { reconcileAgain = resume; },
    reportJournal: hooks.reportJournal,
    gate: hooks.gate,
  };
  const run = async () => {
    const pending = previous?.status === "failed" && previous.step === "reconcile" ? reconcileAgain : undefined;
    const outcome = await (pending ? pending() : runStartup(deps));
    previous = outcome;
    if (outcome.status === "failed") {
      log.error(`Запуск остановлен на шаге ${outcome.step}: ${outcome.error.code}${outcome.error.reason === undefined ? "" : `/${outcome.error.reason}`}`);
    } else if (outcome.status !== "ready") {
      log.warn(`Запуск остановлен: ${outcome.status} (${outcome.reason}); изменения отключены до решения владельца`);
    }
    return outcome;
  };
  return { outcome: await run(), retry: run, secrets: { ...secrets, port: sensitive.tracked(secrets.port) }, descriptors };
}
