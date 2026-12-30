import { AsyncLocalStorage } from "node:async_hooks";
// P6A-10b (12): каталог моделей узла читается до команды публикации и лежит в ячейке процесса ровно на время своего
// `execute` (образец P3D-10): срока хранения и ключа по `command_id` нет. В каталог входит только однозначная запись
// доступного провайдера: `id` и `model` совпадают. Молчащий либо сбойный провайдер — «не прочитан», а не «моделей нет».
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { operationError } from "../../core/application/errors.ts";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import type { Application } from "../../core/application/execute.ts";
import type { Result } from "../../core/application/result.ts";
import type { ModelCatalog, ModelChoice } from "../../core/ports/roster.ts";
import { createHostReader, type HostRead } from "./host-read.ts";
import { refused } from "./panel.ts";
import type { Prepared } from "./rpc.ts";

/** Что участок берёт из контекста фазы `transports`. */
export interface ModelCatalogContext {
  readonly bb: { readonly sdk: BbPluginApi["sdk"] };
  readonly bootId?: string;
  readonly application: Application;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const ABANDONED = refused(operationError("catalog_unavailable", {}, { retryable: true }));
const Providers = z.object({ providers: z.array(z.object({ id: z.string().min(1), available: z.boolean() })) });
const Models = z.object({ models: z.array(z.object({ id: z.string().min(1), model: z.string().min(1) })), modelLoadError: z.null() });

/** Модели одного провайдера; `null` — прочитать не удалось. */
async function modelsOf(read: HostRead, sdk: BbPluginApi["sdk"], providerId: string, upstream?: AbortSignal): Promise<ModelChoice[] | null> {
  const answer = await read(upstream === undefined ? undefined : { signal: upstream }, (signal) => sdk.system.executionOptions({ providerId, signal }));
  const parsed = Models.safeParse(answer.ok ? answer.value : undefined);
  return parsed.success ? parsed.data.models.filter((m) => m.id === m.model).map((m) => ({ providerId, modelId: m.id })) : null;
}

async function readCatalog(read: HostRead, sdk: BbPluginApi["sdk"], upstream?: AbortSignal): Promise<ModelCatalog | null> {
  const answer = await read(upstream === undefined ? undefined : { signal: upstream }, (signal) => sdk.system.executionOptions({ signal }));
  const listed = Providers.safeParse(answer.ok ? answer.value : undefined);
  if (!listed.success) return null;
  const ids = listed.data.providers.filter((provider) => provider.available).map((provider) => provider.id);
  const found = await Promise.all(ids.map(async (id) => ({ id, models: await modelsOf(read, sdk, id, upstream) })));
  return {
    models: found.flatMap((entry) => entry.models ?? []),
    unreadable: found.filter((entry) => entry.models === null).map((entry) => entry.id),
  };
}

/** Команды владельца, публикующие профили: сам профиль и «Отдать в работу», «Продолжить» заявки (стык 12). */
// `pipeline.create` и `save` (К10) сверяют модели стадий с тем же каталогом.
const PUBLISHING: readonly string[] = ["profile.publish", "pipeline.run.create", "pipeline.run.choose", "pipeline.run.start", "pipeline.run.resume", "project.scheme.compose", "pipeline.create", "pipeline.save"];

export function createModelCatalog(options: { readonly timeoutMs?: number } = {}) {
  const read = createHostReader({ defaultTimeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  let current: ModelCatalogContext | undefined;
  let cell: ModelCatalog | undefined;
  const introductions = new AsyncLocalStorage<ModelCatalog | null>();
  const models = async (signal?: AbortSignal): Promise<ModelCatalog | null> => (current === undefined ? null : readCatalog(read, current.bb.sdk, signal));

  return {
    /** Для `view.models`. */
    models,
    cell: (): ModelCatalog | undefined => cell ?? introductions.getStore() ?? undefined,
    bootId: () => current?.bootId,
    /** Публикация при знакомстве берёт каталог только своего вызова, после чтения описи в нём же. */
    introductionRoutes<T extends object>(routes: T): T {
      if (!("introduce" in routes) || typeof routes.introduce !== "function") return routes;
      const introduce = routes.introduce as Prepared;
      const prepared: Prepared = async (raw, evidence, cancelled, signal) => {
        const payload = (raw as { payload?: { map?: unknown; review?: unknown } } | null)?.payload;
        if ((payload?.map !== true && payload?.review !== true) || cancelled()) return introduce(raw, evidence, cancelled, signal);
        return introductions.run(await models(signal), () => introduce(raw, evidence, cancelled, signal));
      };
      return { ...routes, introduce: prepared };
    },
    transports: (ctx: ModelCatalogContext): void => {
      current = ctx;
    },
    /** Команда транспорта: у публикующих профили — с каталогом в ячейке, прочие — как есть. */
    execute: async (raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean = () => false): Promise<Result> => {
      const ctx = current;
      if (ctx === undefined) throw new Error("model_catalog_not_started");
      const command = raw as { name?: string; payload?: { model?: unknown } } | null;
      const publishing = PUBLISHING.includes(command?.name ?? "")
        || (command?.name === "pipeline.run.repeat" && command.payload?.model !== undefined);
      const seen = publishing ? await models() : null;
      // Чтения хоста долгие: ушедший вызывающий и выгруженный плагин записи не получают.
      if (cancelled()) return ABANDONED;
      cell = seen ?? undefined;
      try {
        return ctx.application.execute(raw, evidence);
      } finally {
        cell = undefined;
      }
    },
  };
}
