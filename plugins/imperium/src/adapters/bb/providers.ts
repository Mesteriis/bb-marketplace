// Адаптер ProvidersPort поверх `bb.sdk.providers.*` и `bb.sdk.hosts.providerCliStatus` (P3C-05b, ADR-0004 B18, C-PORTS-1 1.3).
// Только чтение: `providerCliStatus` вызывается с `refresh:false`, `installProviderCli` и прочие члены `hosts`/`providers` адаптеру недоступны
// по типу (`Pick`) и не вызываются. Сырые DTO наружу не отдаются; ответ хоста не по SDK — `AdapterUnavailable` без текста хоста в `message`.
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  adapterError, type AdapterResult, type CallOptions, type ProviderSummary, type ProvidersPort,
} from "../../core/ports/index.ts";
import { createHostReader, type HostRead } from "./host-read.ts";

/** Подмножество `bb.sdk`, которое использует адаптер (SDK 0.6.255). */
export interface ProvidersSdk {
  readonly providers: Pick<PluginBbSdk["providers"], "list" | "models">;
  readonly hosts: Pick<PluginBbSdk["hosts"], "providerCliStatus">;
}

export interface ProvidersAdapterDeps extends ProvidersSdk {
  /**
   * Идентификатор хоста, на котором работает сервер плагина (`hostId: null` в `checkExecutablePresent`). `hosts.providerCliStatus` требует строку, а в
   * публичном SDK 0.6.255 такого значения вне HTTP-запроса нет (`experimental_caller().serverHostId` — только в обработчике маршрута): источник
   * подключает композиция (P3C-06). `null`, пустая строка и исключение — `AdapterUnavailable`.
   */
  readonly serverHostId: () => string | null | Promise<string | null>;
  readonly defaultTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

const ProviderListSchema = z.array(z.object({ id: z.string().min(1), available: z.boolean() }));
const ModelsSchema = z.object({
  models: z.array(z.object({ model: z.string().min(1) })),
  modelLoadError: z.object({ code: z.string() }).nullable(),
});
const CliStatusSchema = z.record(z.string(), z.unknown());
const CliEntrySchema = z.object({ installed: z.boolean() });

const fail = (error: ReturnType<typeof adapterError>): { ok: false; error: ReturnType<typeof adapterError> } => ({ ok: false, error });
const mismatch = (what: string) => fail(adapterError("AdapterUnavailable", `host response does not match the ${what}`));
const invalidRequest = (field: string) =>
  fail(adapterError("AdapterRejected", `invalid request: ${field}`, { beforeCreation: true, reason: "invalid_request" }));

interface Ctx {
  readonly deps: ProvidersAdapterDeps;
  readonly read: HostRead;
}

async function resolveHostId(deps: ProvidersAdapterDeps, hostId: string | null): Promise<AdapterResult<string>> {
  if (hostId !== null) return hostId.length > 0 ? { ok: true, value: hostId } : invalidRequest("hostId");
  try {
    const server = await deps.serverHostId();
    if (typeof server === "string" && server.length > 0) return { ok: true, value: server };
  } catch {
    // источник не отвечает — как «не определён»; текст исключения не передаётся
  }
  return fail(adapterError("AdapterUnavailable", "server host id is unknown"));
}

async function listProviders({ deps, read }: Ctx, options?: CallOptions): Promise<AdapterResult<ProviderSummary[]>> {
  const raw = await read(options, (signal) => deps.providers.list({ signal }));
  if (!raw.ok) return raw;
  const parsed = ProviderListSchema.safeParse(raw.value);
  if (!parsed.success) return mismatch("providers list");
  return { ok: true, value: parsed.data.map((p) => ({ id: p.id, reportedAvailable: p.available })) };
}

async function listModels({ deps, read }: Ctx, providerId: string, options?: CallOptions): Promise<AdapterResult<string[]>> {
  if (providerId.length === 0) return invalidRequest("providerId");
  const raw = await read(options, (signal) => deps.providers.models({ providerId, signal }));
  if (!raw.ok) return raw;
  const parsed = ModelsSchema.safeParse(raw.value);
  if (!parsed.success) return mismatch("model catalog");
  // Пустой список при ошибке загрузки — не «моделей нет»: каталог не прочитан.
  if (parsed.data.modelLoadError !== null) {
    return fail(adapterError("AdapterUnavailable", `host could not load the model catalog: ${parsed.data.modelLoadError.code}`));
  }
  return { ok: true, value: parsed.data.models.map((m) => m.model) };
}

async function checkExecutablePresent({ deps, read }: Ctx, providerId: string, hostId: string | null, options?: CallOptions): Promise<AdapterResult<boolean>> {
  if (providerId.length === 0) return invalidRequest("providerId");
  const target = await resolveHostId(deps, hostId);
  if (!target.ok) return target;
  const raw = await read(options, (signal) => deps.hosts.providerCliStatus({ hostId: target.value, refresh: false, signal }));
  if (!raw.ok) return raw;
  const statuses = CliStatusSchema.safeParse(raw.value);
  if (!statuses.success || Array.isArray(raw.value)) return mismatch("provider CLI status");
  // Собственное свойство: имя `constructor`/`__proto__` не должно находиться в прототипе записи.
  if (!Object.hasOwn(statuses.data, providerId)) return fail(adapterError("AdapterUnsupported", "host reports no CLI status for the provider"));
  const entry = CliEntrySchema.safeParse(statuses.data[providerId]);
  return entry.success ? { ok: true, value: entry.data.installed } : mismatch("provider CLI status");
}

export function createProvidersAdapter(deps: ProvidersAdapterDeps): ProvidersPort {
  const ctx: Ctx = { deps, read: createHostReader({ defaultTimeoutMs: deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS }) };
  return {
    listProviders: (options) => listProviders(ctx, options),
    listModels: (providerId, options) => listModels(ctx, providerId, options),
    checkExecutablePresent: (providerId, hostId, options) => checkExecutablePresent(ctx, providerId, hostId, options),
  };
}
