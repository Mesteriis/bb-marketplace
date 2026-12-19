// Проводка запуска Империума (P3D-01, T182, T203): хранилище (registerStorage) → порядок старта (runStartup) → журнал хоста,
// секреты (одни и те же дескрипторы для `bb.settings.define` и `createSecrets`). Ветвления живут здесь: слой композиции — только регистрации.
// Подключение к `server.ts` — одной строкой `registerOrchestrationCore` (src/composition/orchestration-core.ts), когда будут готовы
// настоящие `registerHandlers` и сверка (P3C-03 события, P3D-03): без них `ready` означал бы «ничего не сверено».
import { randomUUID } from "node:crypto";
import type { BbPluginApi, PluginStorage } from "@get-bb/plugin-sdk";
import { runStartup, type ReadyGate, type Reconciler, type StartupDeps, type StartupOutcome, type StartupStorage } from "../../core/orchestration/dispatcher/startup.ts";
import { readMeta } from "../../core/storage/meta.ts";
import type { KvPort } from "../../core/storage/kv-port.ts";
import type { StartedStorage, StartResult } from "./storage-start.ts";
import { createArtifactDir } from "./artifact-dir.ts";
import { createClock } from "./clock.ts";
import { createSecrets, secretSettingDescriptors, type HostSecrets, type SecretDescriptor, type SecretSettingsSdk } from "./secrets.ts";

/** Подписи секретных настроек (B10, ADR-0004): имена — рабочие, до утверждения владельцем набора секретов. */
export const SECRET_LABELS = { mcp_token: "Токен MCP", node_transport_token: "Токен транспорта между узлами" } as const;

export interface OrchestrationBb {
  readonly storage: Pick<PluginStorage, "database" | "migrate"> & { readonly kv: KvPort } & Partial<Pick<PluginStorage, "experimental_directory">>;
  readonly settings: { define(descriptors: Record<string, SecretDescriptor>): SecretSettingsSdk };
  readonly log: { error(message: string): void; warn(message: string): void };
}

/** Подмножество `BbPluginApi`, которое нужно запуску. */
export function toOrchestrationBb(api: Pick<BbPluginApi, "storage" | "settings" | "log">): OrchestrationBb {
  return {
    storage: api.storage,
    // `define` объявлен обобщённо по дескрипторам, адаптер секретов видит `get`/`experimental_set` с широкими значениями: сужение безопасно,
    // потому что дескрипторы здесь — только `string` с `secret: true`.
    settings: { define: (descriptors) => api.settings.define(descriptors) as unknown as SecretSettingsSdk },
    log: api.log,
  };
}

/** Запуск хранилища: `registerStorage` из композиции (адаптер не импортирует композицию, ADR-0007). */
export type StorageStarter = (
  bb: { readonly storage: OrchestrationBb["storage"] },
  register: (started: StartedStorage) => void,
) => StartResult<StartedStorage>;

export interface OrchestrationHooks {
  readonly gate: ReadyGate;
  registerHandlers(storage: StartupStorage): void | Promise<void>;
  readonly reconcile: Reconciler;
}

export interface OrchestrationStarted {
  readonly outcome: StartupOutcome;
  readonly secrets: HostSecrets;
  /** Тот же объект, что передан в `bb.settings.define`. */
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

export async function startOrchestration(bb: OrchestrationBb, hooks: OrchestrationHooks, startStorage: StorageStarter): Promise<OrchestrationStarted> {
  const descriptors = secretSettingDescriptors(SECRET_LABELS);
  const secrets = createSecrets({
    settings: bb.settings.define(descriptors),
    descriptors,
    dir: createArtifactDir(bb.storage),
    // До открытия хранилища ключ не читается (fail-closed); после — по `meta.key_state`.
    keyState: () => keyState,
  });
  let keyState: "ok" | "key_missing" = "key_missing";
  const deps: StartupDeps<void> = {
    openDb: () => undefined,
    migrate: () => {
      const started = startStorage(bb, () => undefined);
      if (!started.ok) {
        const line = runnerFailureLine(started.error.cause);
        if (line !== undefined) bb.log.error(line);
        return started;
      }
      const meta = started.value.uow.read((rd) => readMeta(rd));
      keyState = meta.ok && meta.value !== null && meta.value.keyState === "ok" ? "ok" : "key_missing";
      return started;
    },
    kv: bb.storage.kv,
    clock: createClock(),
    newId: randomUUID,
    createdBy: "orchestration",
    registerHandlers: hooks.registerHandlers,
    reconcile: hooks.reconcile,
    gate: hooks.gate,
  };
  const outcome = await runStartup(deps);
  if (outcome.status === "failed") {
    bb.log.error(`Запуск остановлен на шаге ${outcome.step}: ${outcome.error.code}${outcome.error.reason === undefined ? "" : `/${outcome.error.reason}`}`);
  } else if (outcome.status !== "ready") {
    bb.log.warn(`Запуск остановлен: ${outcome.status} (${outcome.reason}); изменения отключены до решения владельца`);
  }
  return { outcome, secrets, descriptors };
}
