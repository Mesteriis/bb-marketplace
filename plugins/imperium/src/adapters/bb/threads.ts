// Адаптер ThreadsPort поверх `bb.sdk.threads.*` (P3C-02, ADR-0004 §2–§2а, ADR-0005 §1 п.4).
// ЕДИНСТВЕННАЯ реализация ThreadsPort и единственный файл с хостовыми вызовами `threads.spawn` и `threads.send` (ADR-0007 §3.4).
//
// Правила адаптера:
//  - ничего не повторяет: решение о повторе принимает ядро после сверки (ADR-0003 §4);
//  - изменяющий вызов (spawn, send, stop, archive), у которого ответ потерян, оборван или не пришёл за таймаут, — `AdapterUnknownOutcome`,
//    а не `AdapterTimeout`: адаптер не знает, выполнил ли хост действие (ADR-0004 §2а.5);
//  - отказ хоста до действия (HTTP 4xx, `502 dispatch_hook_failed`) — `AdapterRejected`: отличим от неопределённости;
//  - чтение при таймауте — `AdapterTimeout`; при сбое — `AdapterUnavailable`;
//  - у `threads.spawn` нет сигнала отмены: отмена и таймаут только прекращают ожидание, тред может появиться позже;
//  - сырые DTO наружу не отдаются, метаданные плагина — недоверенный ввод (разбирает ImperiumMetadataFromHostSchema).
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import {
  ImperiumMetadataFromHostSchema,
  ImperiumThreadMetadataSchema,
  ThreadEnvironmentSchema,
  ThreadSnapshotSchema,
  adapterError,
  threadStatusFromHost,
  type AdapterResult,
  type CallOptions,
  type ImperiumMetadata,
  type SendToThreadResult,
  type SpawnThreadRequest,
  type ThreadEventsPage,
  type ThreadEventsRequest,
  type ThreadListFilter,
  type ThreadSnapshot,
  type ThreadsPort,
} from "../../core/ports/index.ts";
import {
  classifyHostError,
  eventFromHost,
  hostEnvironmentFromPort,
  queuedMessageFromHost,
  snapshotFromHost,
  type HostErrorContext,
  type HostThreadRow,
} from "./dto-mapping.ts";

type Threads = PluginBbSdk["threads"];

/** Подмножество `bb.sdk.threads`, которое использует адаптер (плагинная привязка SDK 0.6.255). */
export type ThreadsSdk = Pick<Threads, "spawn" | "get" | "list" | "getPluginMetadata" | "send" | "stop" | "archive" | "defaultExecutionOptions"> & {
  readonly events: Pick<Threads["events"], "list">;
  readonly queue: Pick<Threads["queue"], "list">;
};

export interface ThreadsAdapterDeps {
  readonly threads: ThreadsSdk;
  /** Предел времени вызова по умолчанию; `CallOptions.timeoutMs` его перекрывает. */
  readonly defaultTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** Меньший остаток бюджета после предпроверок — `spawn` не вызывается (расчётное значение до живых измерений A-2, ADR-0004 §2а.5а условие 2). */
export const MIN_MUTATING_REMAINING_MS = 1000;
const TITLE_PREFIX = "[Империум] ";
const LIST_PAGE_SIZE = 50;
const MAX_LIST_PAGES = 1_000;
const METADATA_CONCURRENCY = 10;
const EVENTS_PAGE_MAX = 100;
type PermissionMode = "accept-edits" | "auto" | "full";
const isPermissionMode = (v: string): v is PermissionMode => v === "accept-edits" || v === "auto" || v === "full";
const MESSAGE_MARKER = /⟦imperium:msg:[^⟧]+⟧/g;

type SpawnArgs = Parameters<Threads["spawn"]>[0];
type ListArgs = Parameters<Threads["list"]>[0];
type EventsArgs = Parameters<Threads["events"]["list"]>[0];

const READ: HostErrorContext = { mutating: false, op: "thread" };
const MUTATE_THREAD: HostErrorContext = { mutating: true, op: "thread" };
const MUTATE_SPAWN: HostErrorContext = { mutating: true, op: "spawn" };

const fail = (error: ReturnType<typeof adapterError>): { ok: false; error: ReturnType<typeof adapterError> } => ({ ok: false, error });
const succeed = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

/** Вызов уже вернул результат (успех, отказ, таймаут, отмена): хостовых вызовов больше нет (ADR-0004 §2а.5а условие 1). */
class CallStopped extends Error {}
const proceed = (signal: AbortSignal): void => {
  if (signal.aborted) throw new CallStopped("call finished");
};

export function createThreadsAdapter(deps: ThreadsAdapterDeps): ThreadsPort {
  const { threads } = deps;
  const defaultTimeoutMs = deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  const timeoutOf = (options: CallOptions | undefined): number =>
    options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : defaultTimeoutMs;

  /**
   * Выполняет вызов с пределом времени и отменой. Брошенное значение классифицирует `classifyHostError`.
   * Таймаут и отмена: изменяющий вызов → UnknownOutcome, чтение → Timeout / Unavailable.
   */
  async function run<T>(
    ctx: HostErrorContext,
    options: CallOptions | undefined,
    call: (signal: AbortSignal) => Promise<AdapterResult<T>>,
  ): Promise<AdapterResult<T>> {
    const external = options?.signal;
    if (external?.aborted) {
      return fail(adapterError("AdapterUnavailable", "call aborted before it was sent", ctx.mutating ? { beforeCreation: true } : {}));
    }
    const ms = timeoutOf(options);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const guard = new Promise<AdapterResult<T>>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(
          fail(
            ctx.mutating
              ? adapterError("AdapterUnknownOutcome", `host call timed out after ${ms} ms; outcome unknown`)
              : adapterError("AdapterTimeout", `host call timed out after ${ms} ms`),
          ),
        );
      }, ms);
      if (external) {
        onAbort = () => {
          controller.abort();
          resolve(
            fail(
              ctx.mutating
                ? adapterError("AdapterUnknownOutcome", "host call aborted; outcome unknown")
                : adapterError("AdapterUnavailable", "host call aborted"),
            ),
          );
        };
        external.addEventListener("abort", onAbort, { once: true });
      }
    });
    try {
      const work = call(controller.signal).catch((e: unknown): AdapterResult<T> => fail(classifyHostError(e, ctx)));
      return await Promise.race([work, guard]);
    } finally {
      controller.abort(); // начатые чтения прекращаются, новых хостовых вызовов не будет
      if (timer !== undefined) clearTimeout(timer);
      if (external && onAbort) external.removeEventListener("abort", onAbort);
    }
  }

  /** Метаданные и снимок строки. Модель — из `defaultExecutionOptions` (строка треда её не несёт, ADR-0004 §2а.2); сбой её чтения не ломает снимок. */
  async function metadataOf(row: HostThreadRow, signal: AbortSignal): Promise<ImperiumMetadata> {
    proceed(signal);
    const raw = await threads.getPluginMetadata({ threadId: row.id, signal });
    return ImperiumMetadataFromHostSchema.parse({ pluginMetadata: raw, providerId: row.providerId ?? null });
  }

  async function modelOf(threadId: string, signal: AbortSignal): Promise<string | null> {
    proceed(signal);
    try {
      const options = await threads.defaultExecutionOptions({ threadId, signal });
      return options?.model ?? null;
    } catch {
      return null;
    }
  }

  function checked(snapshot: ThreadSnapshot): AdapterResult<ThreadSnapshot> {
    const parsed = ThreadSnapshotSchema.safeParse(snapshot);
    return parsed.success
      ? succeed(parsed.data)
      : fail(adapterError("AdapterUnavailable", "host thread does not match the port snapshot", { originalDetail: JSON.stringify(parsed.error.issues) }));
  }

  async function snapshotOf(row: HostThreadRow, signal: AbortSignal): Promise<AdapterResult<ThreadSnapshot>> {
    proceed(signal);
    const [imperium, model] = await Promise.all([metadataOf(row, signal), modelOf(row.id, signal)]);
    return checked(snapshotFromHost(row, { imperium, model }));
  }

  function invalidSpawn(field: string): AdapterResult<never> {
    return fail(adapterError("AdapterRejected", `invalid spawn request: ${field}`, { beforeCreation: true, reason: "invalid_request" }));
  }

  /** Первое неверное поле запроса `spawnThread` — до обращения к хосту. */
  function invalidSpawnField(request: SpawnThreadRequest): string | null {
    const nonEmpty = (v: unknown) => typeof v === "string" && v.length > 0;
    if (!nonEmpty(request.projectId)) return "projectId";
    if (!nonEmpty(request.prompt)) return "prompt";
    if (!nonEmpty(request.providerId)) return "providerId";
    if (!nonEmpty(request.model)) return "model";
    if (!ThreadEnvironmentSchema.safeParse(request.environment).success) return "environment";
    if (typeof request.title !== "string") return "title";
    if (!ImperiumThreadMetadataSchema.safeParse(request.metadata).success) return "metadata";
    if (request.permissionMode !== undefined && !isPermissionMode(request.permissionMode)) return "permissionMode";
    return null;
  }

  function spawnArgs(request: SpawnThreadRequest): SpawnArgs {
    return {
      projectId: request.projectId,
      prompt: request.prompt,
      providerId: request.providerId,
      model: request.model,
      environment: hostEnvironmentFromPort(request.environment),
      title: request.title.startsWith(TITLE_PREFIX) ? request.title : `${TITLE_PREFIX}${request.title}`,
      pluginMetadata: { imperium: { ...request.metadata } },
      ...(request.reasoningLevel === undefined ? {} : { reasoningLevel: request.reasoningLevel }),
      ...(request.permissionMode !== undefined && isPermissionMode(request.permissionMode) ? { permissionMode: request.permissionMode } : {}),
      ...(request.parentThreadId === undefined ? {} : { parentThreadId: request.parentThreadId }),
      ...(request.lifecycleOwnerThreadId === undefined ? {} : { lifecycleOwnerThreadId: request.lifecycleOwnerThreadId }),
    };
  }

  /** Родитель и владелец жизненного цикла — только треды этого сервера (инвариант 5): тред, которого хост не знает, отклоняется до создания. */
  async function checkLocalLink(threadId: string, field: string, signal: AbortSignal): Promise<AdapterResult<null>> {
    if (signal.aborted) return fail(adapterError("AdapterUnavailable", "host call aborted"));
    try {
      await threads.get({ threadId, signal });
      return succeed(null);
    } catch (e) {
      const error = classifyHostError(e, READ);
      if (error.reason === "thread_not_found") {
        return fail(adapterError("AdapterRejected", `${field} is not a thread of this server`, { beforeCreation: true, reason: "local_parent_only" }));
      }
      return fail({ ...error, beforeCreation: true });
    }
  }

  /**
   * Снимок строки списка (ADR-0004 §2а.5а, условия 3–4). 404 метаданных подтверждается отдельным `get`: тред подтверждённо удалён — строка
   * исключается (`null`); тред жив — метаданные читаются заново. Любой иной сбой — отказ всего списка с классифицированным кодом:
   * неполный список не выдаётся за полный, а `invalid` для сбоя чтения не используется.
   */
  async function listedSnapshot(row: HostThreadRow, signal: AbortSignal): Promise<AdapterResult<ThreadSnapshot | null>> {
    let imperium: ImperiumMetadata;
    try {
      imperium = await metadataOf(row, signal);
    } catch (e) {
      if (e instanceof CallStopped) throw e;
      const error = classifyHostError(e, READ);
      if (error.reason !== "thread_not_found") return fail(error);
      try {
        proceed(signal);
        await threads.get({ threadId: row.id, signal });
      } catch (g) {
        if (g instanceof CallStopped) throw g;
        const confirm = classifyHostError(g, READ);
        return confirm.reason === "thread_not_found" ? succeed(null) : fail(confirm);
      }
      try {
        imperium = await metadataOf(row, signal);
      } catch (again) {
        if (again instanceof CallStopped) throw again;
        const second = classifyHostError(again, READ);
        return second.reason === "thread_not_found"
          ? fail(adapterError("AdapterUnavailable", "thread metadata is unreadable while the thread exists", { ...(second.originalDetail === undefined ? {} : { originalDetail: second.originalDetail }) }))
          : fail(second);
      }
    }
    return checked(snapshotFromHost(row, { imperium, model: null }));
  }

  return {
    async spawnThread(request, options) {
      const envType: unknown = typeof request.environment === "object" && request.environment !== null ? Reflect.get(request.environment, "type") : undefined;
      if (envType === "provider") {
        return fail(adapterError("AdapterUnsupported", "environment variant is not supported: provider", { beforeCreation: true }));
      }
      const bad = invalidSpawnField(request);
      if (bad !== null) return invalidSpawn(bad);
      // Предпроверки (родитель, владелец) — чтения вне изменяющей гонки: их таймаут, отмена или отказ — определённый отказ до создания
      // (`beforeCreation=true`), а `AdapterUnknownOutcome` возможен только с момента вызова `spawn` (ADR-0004 §2а.5а).
      const started = Date.now();
      const preflight = request.parentThreadId !== undefined || request.lifecycleOwnerThreadId !== undefined;
      if (preflight) {
        const links = await run(READ, options, async (signal) => {
          if (request.parentThreadId !== undefined) {
            const link = await checkLocalLink(request.parentThreadId, "parentThreadId", signal);
            if (!link.ok) return link;
          }
          if (request.lifecycleOwnerThreadId !== undefined) return checkLocalLink(request.lifecycleOwnerThreadId, "lifecycleOwnerThreadId", signal);
          return succeed(null);
        });
        if (!links.ok) return fail({ ...links.error, beforeCreation: true });
      }
      const remaining = timeoutOf(options) - (Date.now() - started);
      if (preflight && remaining < MIN_MUTATING_REMAINING_MS) {
        return fail(adapterError("AdapterTimeout", `time budget left for spawn is ${Math.max(0, remaining)} ms, less than ${MIN_MUTATING_REMAINING_MS} ms`, { beforeCreation: true }));
      }
      const rest: CallOptions = { ...(options?.signal === undefined ? {} : { signal: options.signal }), timeoutMs: remaining };
      return run(MUTATE_SPAWN, rest, async (signal) => {
        const created = await threads.spawn(spawnArgs(request));
        // С этого места тред существует: любой сбой дальше — неопределённость для ядра, не отказ и не успех (сверка найдёт тред).
        try {
          proceed(signal);
          const snapshot = await snapshotOf(created, signal);
          return snapshot.ok ? snapshot : fail(adapterError("AdapterUnknownOutcome", "thread was created but its snapshot is unreadable", snapshot.error.originalDetail === undefined ? {} : { originalDetail: snapshot.error.originalDetail }));
        } catch (e) {
          if (e instanceof CallStopped) return fail(adapterError("AdapterUnknownOutcome", "thread may have been created; the call already returned"));
          const detail = classifyHostError(e, READ).originalDetail;
          return fail(adapterError("AdapterUnknownOutcome", "thread was created but could not be read back", detail === undefined ? {} : { originalDetail: detail }));
        }
      });
    },

    getThread(request, options) {
      return run(READ, options, async (signal) => {
        proceed(signal);
        return snapshotOf(await threads.get({ threadId: request.threadId, signal }), signal);
      });
    },

    listThreads(filter, options) {
      return run(READ, options, async (signal) => {
        const rows = new Map<string, Awaited<ReturnType<Threads["list"]>>[number]>();
        for (let page = 0; ; page++) {
          proceed(signal);
          if (page >= MAX_LIST_PAGES) return fail(adapterError("AdapterUnavailable", "host list did not end"));
          const chunk = await threads.list(listArgs(filter, page * LIST_PAGE_SIZE, signal));
          for (const row of chunk) rows.set(row.id, row);
          if (chunk.length < LIST_PAGE_SIZE) break;
        }
        const all = [...rows.values()];
        const out: ThreadSnapshot[] = [];
        for (let i = 0; i < all.length; i += METADATA_CONCURRENCY) {
          proceed(signal);
          // Строка списка модель не несёт: `model: null`; наблюдаемую модель читает `getThread` (сверка — P3D-02).
          const batch = await Promise.all(all.slice(i, i + METADATA_CONCURRENCY).map((row) => listedSnapshot(row, signal)));
          for (const item of batch) {
            if (!item.ok) return item;
            if (item.value !== null) out.push(item.value);
          }
        }
        return succeed<readonly ThreadSnapshot[]>(out);
      });
    },

    listThreadEvents(request, options) {
      const limit = request.limit ?? EVENTS_PAGE_MAX;
      if (!Number.isInteger(limit) || limit < 1 || limit > EVENTS_PAGE_MAX) {
        return Promise.resolve(fail(adapterError("AdapterRejected", "invalid events request: limit", { reason: "invalid_request" })));
      }
      return run(READ, options, async (signal) => {
        proceed(signal);
        const rows = await threads.events.list(eventsArgs(request, limit, signal));
        const events = rows.map(eventFromHost);
        const last = events.at(-1);
        const page: ThreadEventsPage = { events, nextAfterSeq: last !== undefined && events.length === limit ? last.seq : null };
        return succeed(page);
      });
    },

    listQueuedMessages(request, options) {
      return run(READ, options, async (signal) => (proceed(signal), succeed((await threads.queue.list({ threadId: request.threadId, signal })).map(queuedMessageFromHost))));
    },

    getThreadMetadata(request, options) {
      return run(READ, options, async (signal) => {
        proceed(signal);
        const [raw, row] = await Promise.all([threads.getPluginMetadata({ threadId: request.threadId, signal }), threads.get({ threadId: request.threadId, signal })]);
        return succeed(ImperiumMetadataFromHostSchema.parse({ pluginMetadata: raw, providerId: row.providerId ?? null }));
      });
    },

    async sendToThread(request, options) {
      // Маркер корреляции кладёт вызывающий (в порте нет идентификатора сообщения); адаптер проверяет «ровно один» и не дописывает свой (ADR-0003 §4).
      if ((request.text.match(MESSAGE_MARKER) ?? []).length !== 1) {
        return fail(adapterError("AdapterRejected", "message text must carry exactly one ⟦imperium:msg:<id>⟧ marker", { beforeCreation: true, reason: "invalid_request" }));
      }
      return run(MUTATE_THREAD, options, async () => {
        // ASSUMPTION (P3C-07, ADR4:A-5): режим `queue-if-active` не проверялся на живом агенте; идущий ход не прерывается.
        const sent = await threads.send({ threadId: request.threadId, input: [{ type: "text", text: request.text, mentions: [] }], mode: "queue-if-active" });
        const result: SendToThreadResult =
          sent.delivery === "sent"
            ? { delivery: "sent", messageSequence: sent.messageSequence }
            : { delivery: "queued", queuedMessageId: sent.queuedMessage.id };
        return succeed(result);
      });
    },

    stopThread(request, options) {
      return run(MUTATE_THREAD, options, async () => {
        const stopped = await threads.stop({ threadId: request.threadId });
        return succeed({ status: threadStatusFromHost(stopped.status) });
      });
    },

    archiveThread(request, options) {
      return run(MUTATE_THREAD, options, async () => {
        const archived = await threads.archive({ threadId: request.threadId });
        return succeed({ archived: archived.archivedThreadIds.includes(request.threadId) });
      });
    },
  };
}

function listArgs(filter: ThreadListFilter, offset: number, signal: AbortSignal): ListArgs {
  return {
    limit: LIST_PAGE_SIZE,
    offset,
    signal,
    ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
    ...(filter.hostId === undefined ? {} : { hostId: filter.hostId }),
    ...(filter.originPluginId === undefined ? {} : { originPluginId: filter.originPluginId }),
    ...(filter.parentThreadId === undefined ? {} : { parentThreadId: filter.parentThreadId }),
    ...(filter.sourceThreadId === undefined ? {} : { sourceThreadId: filter.sourceThreadId }),
    ...(filter.includeHidden === undefined ? {} : { includeHidden: filter.includeHidden }),
    ...(filter.archived === undefined ? {} : { archived: filter.archived }),
    ...(filter.threadIds === undefined ? {} : { threadIds: filter.threadIds }),
  };
}

type EventTypes = NonNullable<EventsArgs["types"]>;

/** Форма фильтра: непустой список непустых строк. Принадлежность значения к перечню SDK проверяет хост (неизвестный тип → 400 → `invalid_request`). */
function isEventTypes(types: readonly string[]): types is EventTypes {
  return types.length > 0 && types.every((t) => t.length > 0);
}

function eventsArgs(request: ThreadEventsRequest, limit: number, signal: AbortSignal): EventsArgs {
  const types = request.types ?? [];
  return {
    threadId: request.threadId,
    limit,
    signal,
    ...(request.afterSeq === undefined ? {} : { afterSeq: request.afterSeq }),
    ...(isEventTypes(types) ? { types } : {}),
  };
}
