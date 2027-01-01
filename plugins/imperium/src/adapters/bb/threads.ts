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
//  - ответ создания и чтения треда не того вида — `invalid_response`: у `spawn` это `AdapterUnknownOutcome`, у чтения `AdapterRejected` (P3C-02e);
//  - сырые DTO наружу не отдаются, метаданные плагина — недоверенный ввод (разбирает ImperiumMetadataFromHostSchema).
import type { ProfileTrial } from "../../core/domain/profile-trial.ts";
import { createHash } from "node:crypto";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  ImperiumMetadataFromHostSchema,
  SpawnMetadataSchema,
  ThreadEnvironmentSchema,
  ThreadSnapshotSchema,
  adapterError,
  threadStatusFromHost,
  type AdapterError,
  type AdapterErrorExtras,
  type AdapterResult,
  type CallOptions,
  type ImperiumMetadata,
  type SendToThreadResult,
  type SpawnRequest,
  type SpawnThreadRequest,
  type StopThreadRequest,
  type ThreadEventsPage,
  type ThreadEventsRequest,
  type ThreadListFilter,
  type ThreadSnapshot,
  type ThreadsPort,
} from "../../core/ports/index.ts";
import { PARENT_CLOSED, PARENT_UNREADABLE, TOOLSET_BUSY } from "../../core/ports/threads.ts";
import {
  classifyHostError,
  eventFromHost,
  hostEnvironmentFromPort,
  queuedMessageFromHost,
  snapshotFromHost,
  type HostErrorContext,
  type HostThreadRow,
} from "./dto-mapping.ts";
import type { createRoleToolsetLaunch } from "./role-toolset-launch.ts";
import { queuedFromPlugin } from "./queued-messages.ts";

type Threads = PluginBbSdk["threads"];

/** Подмножество `bb.sdk.threads`, которое использует адаптер (плагинная привязка SDK 0.6.255). */
export type ThreadsSdk = Pick<Threads, "spawn" | "get" | "list" | "getPluginMetadata" | "send" | "stop" | "archive" | "defaultExecutionOptions"> &
  Partial<Pick<Threads, "count" | "experimental_listPluginMetadata">> & {
  readonly events: Pick<Threads["events"], "list">;
  readonly queue: Pick<Threads["queue"], "list">;
  readonly queuedMessages?: Pick<Threads["queuedMessages"], "delete">;
};

export interface ThreadsAdapterDeps {
  readonly threads: ThreadsSdk;
  /** Предел времени вызова по умолчанию; `CallOptions.timeoutMs` его перекрывает. */
  readonly defaultTimeoutMs?: number;
}

/** Столько ждут одно чтение родителя. */
const PARENT_READ_MS = 5_000;

const DEFAULT_TIMEOUT_MS = 30_000;
const QUEUE_CLEANUP_MS = 1_000;
/** Меньший остаток бюджета после предпроверок — `spawn` не вызывается (расчётное значение до живых измерений A-2, ADR-0004 §2а.5а условие 2). */
export const MIN_MUTATING_REMAINING_MS = 1000;
const TITLE_PREFIX = "🦅 ";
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

/** Ответ SDK не того вида: отказ формирует сам адаптер, хост об ошибке не сообщал (P3C-02e). */
class InvalidReply extends Error {}

const ThreadRowReply = z.object({ id: z.string().min(1) });
const ListReply = z.array(z.unknown());
const MetadataReply = z.record(z.string(), z.unknown());

/** Вид ответа проверяется до чтения любого поля; сам ответ возвращается без преобразования. */
function expectReply<T>(schema: z.ZodType, reply: T): T {
  if (!schema.safeParse(reply).success) throw new InvalidReply("host reply has an unexpected shape");
  return reply;
}

/** Брошенное при вызове хоста: негодный ответ — по таблице P3C-02e, остальное — `classifyHostError`. */
function classify(error: unknown, ctx: HostErrorContext): AdapterError {
  if (error instanceof ProjectReadError) return error.failure;
  if (!(error instanceof InvalidReply)) return classifyHostError(error, ctx);
  return adapterError(ctx.mutating ? "AdapterUnknownOutcome" : "AdapterRejected", error.message, { reason: "invalid_response" });
}

/** Окружение варианта `provider` адаптер не поддерживает: такой запрос отказывается до создания треда. */
const isProviderEnvironment = (request: SpawnRequest): boolean => {
  const envType: unknown = typeof request.environment === "object" && request.environment !== null ? Reflect.get(request.environment, "type") : undefined;
  return envType === "provider";
};

/** Опции вызова `spawn`: сигнал вызывающего сохраняется, предел времени — остаток бюджета. */
const spawnCallOptions = (options: CallOptions | undefined, timeoutMs: number): CallOptions => ({
  ...(options?.signal === undefined ? {} : { signal: options.signal }),
  timeoutMs,
});

/** Хост адаптера: `bb.sdk.threads` и предел времени по умолчанию (из `ThreadsAdapterDeps`). */
interface Host {
  readonly threads: ThreadsSdk;
  readonly defaultTimeoutMs: number;
  readonly pluginId?: string | undefined;
  readonly tidyArchive?: TidyArchiveCheck | undefined;
  readonly prepareToolset?: ReturnType<typeof createRoleToolsetLaunch>["prepare"] | undefined;
  readonly usageArchive?: ((threadId: string, signal: AbortSignal) => Promise<"keep" | "retry" | "archive">) | undefined;
}

export type TidyArchiveCheck = (campaignId: string, threadId: string, signal: AbortSignal) => Promise<"archive" | "keep" | "retry">;

export function createThreadsAdapter(deps: ThreadsAdapterDeps, tidyArchive?: TidyArchiveCheck, pluginId?: string, usageArchive?: Host["usageArchive"], prepareToolset?: Host["prepareToolset"]): ThreadsPort {
  const h: Host = { threads: deps.threads, defaultTimeoutMs: deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS, tidyArchive, pluginId, usageArchive, prepareToolset };
  return {
    spawnThread: (request, options) => spawnThread(h, request, options),
    getThread: (request, options) => getThread(h, request, options),
    listThreads: (filter, options) => listThreads(h, filter, options),
    listThreadEvents: (request, options) => listThreadEvents(h, request, options),
    listQueuedMessages: (request, options) => listQueuedMessages(h, request, options),
    getThreadMetadata: (request, options) => getThreadMetadata(h, request, options),
    sendToThread: (request, options) => sendToThread(h, request, options),
    stopThread: (request, options) => stopThread(h, request, options),
    archiveThread: (request, options) => archiveThread(h, request, options),
  };
}

/** Явное удаление заявки предварительно проверило её тред и каскад. */
export async function archiveSettledRequestThread(sdk: PluginBbSdk, threadId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  return sdk.threads.archive({ threadId, signal });
}

export async function restoreArchivedRequestThread(sdk: PluginBbSdk, threadId: string, signal: AbortSignal): Promise<boolean> {
  const result = await sdk.threads.unarchive({ threadId, signal });
  return result.ok && result.progress === "complete";
}

/** Проба роли запускается в личном проекте вне выдачи попыток заявки. */
export function createTrialThreadsAdapter(deps: ThreadsAdapterDeps) {
  const h: Host = { threads: deps.threads, defaultTimeoutMs: deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS };
  return {
    launch: (trial: ProfileTrial, prompt: string) => spawnThread(h, {
      projectId: trial.projectId, title: "Проба роли", prompt, providerId: trial.providerId, model: trial.modelId,
      environment: { type: "host", hostId: trial.hostId, workspace: { type: "personal" } },
      permissionMode: "accept-edits", metadata: { kind: "trial", trialId: trial.id },
    }, undefined),
    getThread: (request: { threadId: string }) => getThread(h, request, undefined),
    listThreads: (filter: Parameters<ThreadsPort["listThreads"]>[0]) => listThreads(h, filter, undefined),
    listQueuedMessages: (request: { threadId: string }) => listQueuedMessages(h, request, undefined),
    stopTrial: (threadId: string) => stopThread(h, { threadId, firstTurnOnly: true }, undefined),
    archiveTrial: (threadId: string) => archiveThread(h, { threadId }, undefined),
  };
}

/** Последний ответ агента треда (К8, вопрос о молчании): только чтение, одна страница с конца. */
export async function lastAgentText(sdk: PluginBbSdk, threadId: string, signal: AbortSignal): Promise<string | undefined> {
  const rows: readonly unknown[] = await sdk.threads.events.list({ threadId, types: ["item/completed"], order: "desc", limit: 100, signal });
  for (const row of rows) {
    const item = (row as { data?: { item?: { type?: unknown; text?: unknown } } }).data?.item;
    if (item?.type === "agentMessage" && typeof item.text === "string" && item.text.trim() !== "") return item.text.trim();
  }
  return undefined;
}

/**
 * Идёт ли у треда фоновая работа после конца хода: команды, субагенты, процессы. Счётчики несёт только список, а список
 * сужается окружением треда.
 */
export async function backgroundWork(sdk: PluginBbSdk, environmentId: string, threadId: string, signal: AbortSignal, requireThread = false, archived = false): Promise<boolean> {
  const rows = await sdk.threads.list({ environmentId, threadIds: [threadId], includeHidden: true, limit: 1, signal, ...(archived ? { archived } : {}) });
  const found = rows.find((row) => row.id === threadId);
  if (requireThread && found === undefined) throw new Error("Состояние фоновой работы треда не прочитано.");
  return hasBackgroundActivity(found?.activity);
}

function hasBackgroundActivity(activity: { activeBackgroundCommandCount?: number; activeBackgroundAgentCount?: number; activeWorkflowCount?: number } | undefined): boolean {
  return [activity?.activeBackgroundCommandCount, activity?.activeBackgroundAgentCount, activity?.activeWorkflowCount]
    .some((count) => typeof count === "number" && count > 0);
}

/** У архивного треда одиночное чтение может отказать; список всё ещё даёт состояние и счётчики. */
export async function archivedSeat(sdk: PluginBbSdk, threadId: string, signal: AbortSignal): Promise<"busy" | "idle" | "unknown"> {
  const rows = await sdk.threads.list({ threadIds: [threadId], includeHidden: true, archived: true, limit: 1, signal });
  const row = rows.find((item) => item.id === threadId);
  if (!row?.activity) return "unknown";
  return (row.status === "idle" || row.status === "error") && row.queuedWork === "none" && !hasBackgroundActivity(row.activity) ? "idle" : "busy";
}

interface ProviderFailure {
  readonly failure?: string;
  readonly retryAt?: number;
}

const END_OF_TURN = ["turn/completed", "turn/started", "client/turn/requested"] as const;
type HostEvent = Awaited<ReturnType<PluginBbSdk["threads"]["events"]["list"]>>[number];

function earlier(row: HostEvent): boolean {
  if (row.type === "turn/started" || row.type === "client/turn/requested") return true;
  return row.type === "turn/completed" && (row.data.status === "completed" || row.data.status === "interrupted");
}

function categoryOf(row: HostEvent): string | undefined {
  if (row.type === "provider/error") return row.data.errorInfo?.category;
  if (row.type !== "turn/completed") return undefined;
  const error = row.data.error as { errorInfo?: { category?: unknown } } | undefined;
  return typeof error?.errorInfo?.category === "string" ? error.errorInfo.category : undefined;
}

function blockedUntil(row: Extract<HostEvent, { type: "provider/rateLimits/updated" }>): number | undefined {
  const limits = row.data.rateLimits;
  if (limits?.status !== "blocked") return undefined;
  const times = limits.windows.flatMap(({ status, resetsAtMs }) =>
    status === "blocked" && Number.isFinite(resetsAtMs) ? [resetsAtMs!] : []);
  return times.length === 0 ? undefined : Math.max(...times);
}

/** Ошибка текущего хода и последнее ограничение, сообщённое провайдером в этом ходе. */
export async function currentFailure(sdk: PluginBbSdk, threadId: string, signal: AbortSignal): Promise<ProviderFailure> {
  const types = ["provider/error", ...END_OF_TURN, "provider/rateLimits/updated"] as const;
  const rows = await sdk.threads.events.list({ threadId, types: [...types], order: "desc", limit: 20, signal });
  const boundary = rows.findIndex(earlier);
  const turn = boundary < 0 ? rows : rows.slice(0, boundary);
  const failure = turn.map(categoryOf).find((category) => typeof category === "string");
  if (failure === undefined) return {};
  const limits = turn.find((row) => row.type === "provider/rateLimits/updated");
  const retryAt = failure === "rate-limit" && limits !== undefined ? blockedUntil(limits) : undefined;
  return { failure, ...(retryAt === undefined ? {} : { retryAt }) };
}

/** Причины прерывания хода, когда перезапустился сам BB (сервер либо служба машины): исполнитель ни при чём. */
const RESTARTS: ReadonlySet<unknown> = new Set(["host-daemon-restarted", "server-restarted"]);

/** Ход треда прерван перезапуском BB и с тех пор не начинался: только чтение, одна строка с конца. */
export async function cutByRestart(sdk: PluginBbSdk, threadId: string, signal: AbortSignal): Promise<boolean> {
  const types = ["system/thread/interrupted", "turn/started", "client/turn/requested"] as const;
  const [last]: readonly unknown[] = await sdk.threads.events.list({ threadId, types: [...types], order: "desc", limit: 1, signal });
  const row = last as { type?: unknown; data?: { reason?: unknown } } | undefined;
  return row?.type === "system/thread/interrupted" && RESTARTS.has(row.data?.reason);
}

/** Когда у треда было последнее событие: только чтение, одна строка с конца. */
export async function lastEventAt(sdk: PluginBbSdk, threadId: string, signal: AbortSignal): Promise<number | undefined> {
  const [last]: readonly unknown[] = await sdk.threads.events.list({ threadId, order: "desc", limit: 1, signal });
  const at = (last as { createdAt?: unknown } | undefined)?.createdAt;
  return typeof at === "number" ? at : undefined;
}

type Interactions = PluginBbSdk["threads"]["interactions"];
export type ThreadInteraction = Awaited<ReturnType<Interactions["get"]>>;
export type ThreadInteractionResolution = Parameters<Interactions["resolve"]>[0]["resolution"];

/** Проба архивирует только себя: ответ о каскаде с чужим тредом закрывает автоматическую уборку. */
export async function archiveOnlyThisThread(sdk: PluginBbSdk, threadId: string, signal: AbortSignal): Promise<boolean> {
  const inspected = await sdk.threads.experimental_listCascade({ threadIds: [threadId], action: "archive", signal });
  return inspected.threads.length === 1 && inspected.threads[0]!.threadId === threadId
    && inspected.threads[0]!.cascadeThreadIds.every((id) => id === threadId);
}

/** Чтение запросов треда для надзора и карточки. */
export const listInteractions = (sdk: PluginBbSdk, threadId: string, signal: AbortSignal) =>
  sdk.threads.interactions.list({ threadId, signal });

export const getInteraction = (sdk: PluginBbSdk, input: Parameters<Interactions["get"]>[0]) =>
  sdk.threads.interactions.get(input);

/** Допуск и принадлежность запроса проверяет обработчик ответа карточки. */
export const resolveCardInteraction = (sdk: PluginBbSdk, input: Parameters<Interactions["resolve"]>[0]) =>
  sdk.threads.interactions.resolve(input);

const timeoutOf = (h: Host, options: CallOptions | undefined): number =>
  options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : h.defaultTimeoutMs;

/**
 * Выполняет вызов с пределом времени и отменой. Брошенное значение классифицирует `classifyHostError`.
 * Таймаут и отмена: изменяющий вызов → UnknownOutcome, чтение → Timeout / Unavailable.
 */
async function run<T>(
  h: Host,
  ctx: HostErrorContext,
  options: CallOptions | undefined,
  call: (signal: AbortSignal) => Promise<AdapterResult<T>>,
): Promise<AdapterResult<T>> {
  const external = options?.signal;
  if (external?.aborted) {
    return fail(adapterError("AdapterUnavailable", "call aborted before it was sent", ctx.mutating ? { beforeCreation: true } : {}));
  }
  const ms = timeoutOf(h, options);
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
    const work = call(controller.signal).catch((e: unknown): AdapterResult<T> => fail(classify(e, ctx)));
    return await Promise.race([work, guard]);
  } finally {
    controller.abort(); // начатые чтения прекращаются, новых хостовых вызовов не будет
    if (timer !== undefined) clearTimeout(timer);
    if (external && onAbort) external.removeEventListener("abort", onAbort);
  }
}

async function readThread(h: Host, threadId: string, signal: AbortSignal): Promise<HostThreadRow> {
  return expectReply(ThreadRowReply, await h.threads.get({ threadId, signal }));
}

async function readMetadata(h: Host, threadId: string, signal: AbortSignal): Promise<unknown> {
  return expectReply(MetadataReply, await h.threads.getPluginMetadata({ threadId, signal }));
}

/** Метаданные и снимок строки. Модель — из `defaultExecutionOptions` (строка треда её не несёт, ADR-0004 §2а.2); сбой её чтения не ломает снимок. */
async function metadataOf(h: Host, row: HostThreadRow, signal: AbortSignal): Promise<ImperiumMetadata> {
  proceed(signal);
  const raw = await readMetadata(h, row.id, signal);
  return ImperiumMetadataFromHostSchema.parse({ pluginMetadata: raw, providerId: row.providerId ?? null });
}

async function modelOf(h: Host, threadId: string, signal: AbortSignal): Promise<string | null> {
  proceed(signal);
  try {
    const options = await h.threads.defaultExecutionOptions({ threadId, signal });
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

async function snapshotOf(h: Host, row: HostThreadRow, signal: AbortSignal): Promise<AdapterResult<ThreadSnapshot>> {
  proceed(signal);
  const [imperium, model] = await Promise.all([metadataOf(h, row, signal), modelOf(h, row.id, signal)]);
  return checked(snapshotFromHost(row, { imperium, model }));
}

function invalidSpawn(field: string): AdapterResult<never> {
  return fail(adapterError("AdapterRejected", `invalid spawn request: ${field}`, { beforeCreation: true, reason: "invalid_request" }));
}

/** Первое неверное поле запроса `spawnThread` — до обращения к хосту. */
function invalidSpawnField(request: SpawnRequest): string | null {
  const nonEmpty = (v: unknown) => typeof v === "string" && v.length > 0;
  if (!nonEmpty(request.projectId)) return "projectId";
  if (!nonEmpty(request.prompt)) return "prompt";
  if (!nonEmpty(request.providerId)) return "providerId";
  if (!nonEmpty(request.model)) return "model";
  if (!ThreadEnvironmentSchema.safeParse(request.environment).success) return "environment";
  if (typeof request.title !== "string") return "title";
  if (!SpawnMetadataSchema.safeParse(request.metadata).success) return "metadata";
  if (request.permissionMode !== undefined && !isPermissionMode(request.permissionMode)) return "permissionMode";
  return null;
}

/** Родитель, владелец жизненного цикла и уведомления — у главного треда их нет. */
function linksOf(request: SpawnRequest): Pick<SpawnArgs, "parentThreadId" | "lifecycleOwnerThreadId" | "parentNotifications"> {
  const { parentThreadId, lifecycleOwnerThreadId, parentNotifications } = request as SpawnThreadRequest;
  return {
    ...(parentThreadId === undefined ? {} : { parentThreadId }),
    ...(lifecycleOwnerThreadId === undefined ? {} : { lifecycleOwnerThreadId }),
    ...(parentNotifications === undefined ? {} : { parentNotifications }),
  };
}

function spawnArgs(request: SpawnRequest): SpawnArgs {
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
    ...linksOf(request),
  };
}

/** Родитель и владелец жизненного цикла — только треды этого сервера (инвариант 5): тред, которого хост не знает, отклоняется до создания. */
async function checkLocalLink(h: Host, threadId: string, field: string, signal: AbortSignal): Promise<AdapterResult<null>> {
  if (signal.aborted) return fail(adapterError("AdapterUnavailable", "host call aborted"));
  try {
    await readThread(h, threadId, signal);
    return succeed(null);
  } catch (e) {
    const error = classify(e, READ);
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
async function listedSnapshot(h: Host, row: HostThreadRow, signal: AbortSignal): Promise<AdapterResult<ThreadSnapshot | null>> {
  let imperium: ImperiumMetadata;
  try {
    imperium = await metadataOf(h, row, signal);
  } catch (e) {
    if (e instanceof CallStopped) throw e;
    const error = classify(e, READ);
    if (error.reason !== "thread_not_found") return fail(error);
    return listedAfterMissingMetadata(h, row, signal);
  }
  return checked(snapshotFromHost(row, { imperium, model: null }));
}

/** 404 метаданных: `get` подтверждает удаление треда (строка пропускается) или жизнь треда (метаданные читаются заново). */
async function listedAfterMissingMetadata(h: Host, row: HostThreadRow, signal: AbortSignal): Promise<AdapterResult<ThreadSnapshot | null>> {
  try {
    proceed(signal);
    await readThread(h, row.id, signal);
  } catch (g) {
    if (g instanceof CallStopped) throw g;
    const confirm = classify(g, READ);
    return confirm.reason === "thread_not_found" ? succeed(null) : fail(confirm);
  }
  return listedRereadMetadata(h, row, signal);
}

/** Тред жив: метаданные читаются повторно; сбой, кроме отсутствия треда, отказывает весь список. */
async function listedRereadMetadata(h: Host, row: HostThreadRow, signal: AbortSignal): Promise<AdapterResult<ThreadSnapshot | null>> {
  let imperium: ImperiumMetadata;
  try {
    imperium = await metadataOf(h, row, signal);
  } catch (again) {
    if (again instanceof CallStopped) throw again;
    const second = classify(again, READ);
    return second.reason === "thread_not_found"
      ? fail(adapterError("AdapterUnavailable", "thread metadata is unreadable while the thread exists", { ...(second.originalDetail === undefined ? {} : { originalDetail: second.originalDetail }) }))
      : fail(second);
  }
  return checked(snapshotFromHost(row, { imperium, model: null }));
}

/** Предпроверки `spawn`: родитель, затем владелец. Отказ здесь — определённый, до создания треда. */
function checkSpawnLinks(h: Host, request: SpawnRequest, options: CallOptions | undefined, parentChecked: boolean): Promise<AdapterResult<null>> {
  return run(h, READ, options, async (signal) => {
    const { parentThreadId, lifecycleOwnerThreadId } = linksOf(request);
    if (!parentChecked && parentThreadId !== undefined) {
      const link = await checkLocalLink(h, parentThreadId, "parentThreadId", signal);
      if (!link.ok) return link;
    }
    if (lifecycleOwnerThreadId !== undefined) return checkLocalLink(h, lifecycleOwnerThreadId, "lifecycleOwnerThreadId", signal);
    return succeed(null);
  });
}

/** Тред создан, снимок не прочитан: переносятся оригинал хоста и причина «ответ не того вида», прочие причины чтения — нет. */
function readBackExtras({ originalDetail, reason }: AdapterError): AdapterErrorExtras {
  return { ...(originalDetail === undefined ? {} : { originalDetail }), ...(reason === "invalid_response" ? { reason } : {}) };
}

/** Снимок созданного треда. С этого места тред существует: любой сбой — неопределённость для ядра, не отказ и не успех (сверка найдёт тред). */
async function snapshotAfterSpawn(h: Host, created: HostThreadRow, signal: AbortSignal): Promise<AdapterResult<ThreadSnapshot>> {
  try {
    proceed(signal);
    const snapshot = await snapshotOf(h, created, signal);
    return snapshot.ok ? snapshot : fail(adapterError("AdapterUnknownOutcome", "thread was created but its snapshot is unreadable", snapshot.error.originalDetail === undefined ? {} : { originalDetail: snapshot.error.originalDetail }));
  } catch (e) {
    if (e instanceof CallStopped) return fail(adapterError("AdapterUnknownOutcome", "thread may have been created; the call already returned"));
    return fail(adapterError("AdapterUnknownOutcome", "thread was created but could not be read back", readBackExtras(classify(e, READ))));
  }
}

type Parent = "live" | "closed" | "unread";

/** Один взгляд на родителя: `closed` — только по явному ответу BB (удалён, в архиве, не найден). */
async function parentNow(h: Host, threadId: string, options: CallOptions | undefined): Promise<Parent> {
  const budget = Math.min(timeoutOf(h, options), PARENT_READ_MS);
  const read = await run(h, READ, spawnCallOptions(options, budget), async (signal) => succeed(await readThread(h, threadId, signal)));
  if (!read.ok) return read.error.reason === "thread_not_found" ? "closed" : "unread";
  return read.value.deletedAt == null && read.value.archivedAt == null ? "live" : "closed";
}

const parentClosed = (): AdapterResult<never> =>
  fail(adapterError("AdapterRejected", `${PARENT_CLOSED}: parent thread is archived or deleted`, { beforeCreation: true, reason: "local_parent_only" }));

/** Закрытый главный требует замены. Непрочитанный главный сначала задерживает пуск. */
async function spawnThread(h: Host, request: SpawnRequest, options: CallOptions | undefined): Promise<AdapterResult<ThreadSnapshot>> {
  const { parentOptional, parentThreadId, allowUnreadParent } = request as SpawnThreadRequest;
  if (parentOptional !== true || parentThreadId === undefined) return spawnAsAsked(h, request, options);
  const parent = await parentNow(h, parentThreadId, options);
  if (parent === "closed") return parentClosed();
  if (parent === "unread") {
    if (allowUnreadParent !== true) return fail(adapterError("AdapterUnavailable", PARENT_UNREADABLE, { beforeCreation: true }));
    const { parentThreadId: _parent, parentNotifications: _notifications, ...standalone } = request as SpawnThreadRequest;
    return spawnAsAsked(h, standalone, options);
  }
  const spawned = await spawnAsAsked(h, request, options, true);
  // Только определённый отказ: при неизвестном исходе тред, может быть, уже создан.
  if (spawned.ok || spawned.error.code !== "AdapterRejected") return spawned;
  return (await parentNow(h, parentThreadId, options)) === "closed" ? parentClosed() : spawned;
}

/** Дольше этого пуск остановку не ждёт: подтверждает и повторяет её очередь. */
const STOP_AT_ONCE_MS = 5_000;

/** Тред уже есть, поэтому неудача остановки пуск не отменяет. */
async function stopAtOnce(h: Host, threadId: string): Promise<void> {
  await h.threads.stop({ threadId, signal: AbortSignal.timeout(STOP_AT_ONCE_MS) }).catch(() => undefined);
}

/** Владелец уже писал в тред: в истории второй запрос либо его сообщение ждёт в очереди поверх первого. */
export async function ownerWrote(sdk: { readonly threads: Pick<ThreadsSdk, "get" | "events"> }, threadId: string, signal?: AbortSignal): Promise<boolean> {
  const { threads } = sdk;
  const asked = await threads.events.list({ threadId, types: ["client/turn/requested"], limit: "2", ...(signal === undefined ? {} : { signal }) });
  if (asked.length !== 1) return asked.length > 1;
  return (await threads.get({ threadId, ...(signal === undefined ? {} : { signal }) })).queuedMessageCount > 0;
}

async function spawnAsAsked(h: Host, request: SpawnRequest, options: CallOptions | undefined, parentChecked = false): Promise<AdapterResult<ThreadSnapshot>> {
  if (isProviderEnvironment(request)) {
    return fail(adapterError("AdapterUnsupported", "environment variant is not supported: provider", { beforeCreation: true }));
  }
  const bad = invalidSpawnField(request);
  if (bad !== null) return invalidSpawn(bad);
  // Предпроверки (родитель, владелец) — чтения вне изменяющей гонки: их таймаут, отмена или отказ — определённый отказ до создания
  // (`beforeCreation=true`), а `AdapterUnknownOutcome` возможен только с момента вызова `spawn` (ADR-0004 §2а.5а).
  const started = Date.now();
  const preflight = Object.keys(linksOf(request)).length > 0;
  if (preflight) {
    const links = await checkSpawnLinks(h, request, options, parentChecked);
    if (!links.ok) return fail({ ...links.error, beforeCreation: true });
  }
  const remaining = timeoutOf(h, options) - (Date.now() - started);
  if (preflight && remaining < MIN_MUTATING_REMAINING_MS) {
    return fail(adapterError("AdapterTimeout", `time budget left for spawn is ${Math.max(0, remaining)} ms, less than ${MIN_MUTATING_REMAINING_MS} ms`, { beforeCreation: true }));
  }
  return run(h, MUTATE_SPAWN, spawnCallOptions(options, remaining), async (signal) => {
    const budget = Math.min(options?.toolsetBudget?.() ?? 8000, remaining - MIN_MUTATING_REMAINING_MS);
    let release: (() => void) | undefined;
    let spawning: (() => void) | undefined;
    let created;
    try {
      const limit = budget > 0 ? AbortSignal.any([signal, AbortSignal.timeout(budget)]) : AbortSignal.abort();
      options?.onToolsetPreparation?.(Boolean(h.prepareToolset && budget > 0));
      const prepared = await h.prepareToolset?.(request, limit, (done, start) => { release = done; spawning = start; }, signal, options?.intentId)
        .finally(() => options?.onToolsetPreparation?.(false));
      proceed(signal);
      if (prepared === "busy") return fail(adapterError("AdapterUnavailable", TOOLSET_BUSY, { beforeCreation: true }));
      if (prepared === "occupied") return fail(adapterError("AdapterUnknownOutcome", "prepared environment already has a thread"));
      // Отметка раньше взятия намерения: её сбой возвращает пуск в очередь, а не в неопределённый исход.
      try { spawning?.(); }
      catch { return fail(adapterError("AdapterUnavailable", TOOLSET_BUSY, { beforeCreation: true })); }
      const refused = options?.refuseAfterPreparation?.();
      if (refused) return fail(adapterError("AdapterRejected", refused, { beforeCreation: true }));
      const args = spawnArgs(prepared ? { ...request, environment: prepared } : request);
      created = expectReply(ThreadRowReply, await h.threads.spawn(args));
    } finally { release?.(); }
    // До чтения снимка: копия готовится секунды, и остановка должна прийти раньше первого хода.
    if ("stopAtOnce" in request) await stopAtOnce(h, created.id);
    return snapshotAfterSpawn(h, created, signal);
  });

}

function getThread(h: Host, request: { threadId: string }, options: CallOptions | undefined): Promise<AdapterResult<ThreadSnapshot>> {
  return run(h, READ, options, async (signal) => {
    proceed(signal);
    return snapshotOf(h, await readThread(h, request.threadId, signal), signal);
  });
}

function listThreads(h: Host, filter: ThreadListFilter, options: CallOptions | undefined): Promise<AdapterResult<readonly ThreadSnapshot[]>> {
  return run(h, READ, options, async (signal) => {
    const rows = new Map<string, Awaited<ReturnType<Threads["list"]>>[number]>();
    for (let page = 0; ; page++) {
      proceed(signal);
      if (page >= MAX_LIST_PAGES) return fail(adapterError("AdapterUnavailable", "host list did not end"));
      const chunk = expectReply(ListReply, await h.threads.list(listArgs(filter, page * LIST_PAGE_SIZE, signal)));
      for (const row of chunk) rows.set(expectReply(ThreadRowReply, row).id, row);
      if (chunk.length < LIST_PAGE_SIZE) break;
    }
    const all = [...rows.values()];
    const out: ThreadSnapshot[] = [];
    for (let i = 0; i < all.length; i += METADATA_CONCURRENCY) {
      proceed(signal);
      // Строка списка модель не несёт: `model: null`; наблюдаемую модель читает `getThread` (сверка — P3D-02).
      const batch = await Promise.all(all.slice(i, i + METADATA_CONCURRENCY).map((row) => listedSnapshot(h, row, signal)));
      for (const item of batch) {
        if (!item.ok) return item;
        if (item.value !== null) out.push(item.value);
      }
    }
    return succeed<readonly ThreadSnapshot[]>(out);
  });
}

/** Общий предел для списка, метаданных, контрольных и адресных чтений сверки. */
const shared = new WeakMap<ThreadsSdk, ThreadsSdk>();

export function reconciliationSdk({ threads: sdk }: ThreadsAdapterDeps): ThreadsSdk {
  const previous = shared.get(sdk);
  if (previous !== undefined) return previous;
  let active = 0;
  const waiting: (() => void)[] = [];
  const limit = <A extends { signal?: AbortSignal } | undefined, T>(call: (arg: A) => Promise<T>) => async (arg: A): Promise<T> => {
    if (active >= 4) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try {
      arg?.signal?.throwIfAborted();
      return await call(arg);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
  const methods = ["list", "get", "getPluginMetadata", "defaultExecutionOptions", "count", "experimental_listPluginMetadata"] as const;
  const limited = Object.create(sdk) as ThreadsSdk;
  for (const name of methods) {
    if (typeof sdk[name] !== "function") continue;
    Object.defineProperty(limited, name, { value: limit((arg: never) => Reflect.apply(sdk[name]!, sdk, [arg]) as Promise<unknown>) });
  }
  if (sdk.events?.list) {
    Object.defineProperty(limited, "events", { value: {
      ...sdk.events, list: limit((arg: Parameters<ThreadsSdk["events"]["list"]>[0]) => sdk.events.list(arg)),
    } });
  }
  shared.set(sdk, limited);
  return limited;
}

const PROJECT_READ_MS = 180_000;
class ProjectReadError extends Error {
  constructor(readonly failure: AdapterError) { super(failure.message); }
}

async function projectRequest<T>(h: Host, signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const result = await run(h, READ, { signal, timeoutMs: Math.min(h.defaultTimeoutMs, 20_000) },
    async inside => succeed(await read(inside)));
  if (!result.ok) throw new ProjectReadError(result.error);
  return result.value;
}

type ProjectThreadRow = Awaited<ReturnType<Threads["list"]>>[number];

/** Стык страниц подтверждается последним ID предыдущей страницы. */
async function projectRows(h: Host, projectId: string, signal: AbortSignal) {
  const filter = { projectId, includeHidden: true };
  const rows = new Map<string, ProjectThreadRow>();
  let last: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    proceed(signal);
    const chunk = expectReply(ListReply, await projectRequest(h, signal, inside => h.threads.list(listArgs(filter, Math.max(0, rows.size - 1), inside))));
    if (last !== undefined && chunk[0]?.id !== last) return { rows, complete: false };
    const next = last === undefined ? chunk : chunk.slice(1);
    if (next.length === 0) {
      proceed(signal);
      const count = h.threads.count;
      const total = count && (await projectRequest(h, signal, inside => count({ ...filter, includeArchived: true, signal: inside }))).total;
      return { rows, complete: total === undefined || total === rows.size };
    }
    for (const raw of next) {
      const row = expectReply(ThreadRowReply, raw);
      if (row.projectId !== projectId || row.deletedAt !== null || rows.has(row.id)) return { rows, complete: false };
      rows.set(row.id, row);
      last = row.id;
    }
  }
  return { rows, complete: false };
}

async function projectControl(h: Host, ids: ReadonlySet<string>, rows: ReadonlyMap<string, ProjectThreadRow>,
  projectId: string, pluginId: string, signal: AbortSignal, probe?: string) {
  const sources = [...(probe === undefined ? ids : new Set([...ids, probe]))];
  const visible = (id: string) => rows.get(id)?.originPluginId === pluginId;
  for (const id of [...sources.filter(visible), ...sources.filter(id => !visible(id))]) {
    try {
      proceed(signal);
      const control = await projectRequest(h, signal, inside => readThread(h, id, inside));
      if (control.deletedAt !== null || control.projectId !== projectId) continue;
      const listed = rows.get(id);
      if (listed?.originPluginId === pluginId) return { canRetry: true, incomplete: false };
      if (listed === undefined && (ids.has(id) || ("originPluginId" in control && control.originPluginId === pluginId))) {
        return { canRetry: false, incomplete: true };
      }
    } catch (error) {
      if (classify(error, READ).reason !== "thread_not_found") throw error;
    }
  }
  return { canRetry: false, incomplete: false };
}

/** Полный список делят все записи проекта. Сдвиг страниц требует нового чтения. */
export function listProjectCandidates(deps: ThreadsAdapterDeps, pluginId: string, projectId: string, controls: ReadonlySet<string>,
  known: ReadonlySet<string>, signal: CallOptions["signal"], probe?: string, budgetMs = PROJECT_READ_MS) {
  const h: Host = { threads: deps.threads, defaultTimeoutMs: deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS };
  return run(h, READ, { signal, timeoutMs: budgetMs }, async (inside) => {
    let { rows, complete } = await projectRows(h, projectId, inside);
    if (!complete) ({ rows, complete } = await projectRows(h, projectId, inside));
    if (!complete) return succeed({ threads: [], canRetry: false, incomplete: true, fingerprint: undefined });
    const control = await projectControl(h, controls, rows, projectId, pluginId, inside, probe);
    const candidates = [...rows.values()].filter(row => row.originPluginId === pluginId);
    const snapshots = await candidateMetadata(h, candidates, inside, known);
    if (!snapshots.ok) return snapshots;
    return succeed({ threads: snapshots.value, ...control,
      ...(!control.canRetry && !control.incomplete ? { fingerprint: createHash("sha256").update(JSON.stringify([...rows.keys()].sort())).digest("hex") } : {}) });
  });
}

async function candidateMetadata(h: Host, candidates: readonly HostThreadRow[], signal: AbortSignal, known: ReadonlySet<string>): Promise<AdapterResult<ThreadSnapshot[]>> {
  const out: ThreadSnapshot[] = [];
  for (let offset = 0; offset < candidates.length; offset += 200) {
    const batch = candidates.slice(offset, offset + 200);
    proceed(signal);
    const bulk = h.threads.experimental_listPluginMetadata;
    const found = bulk ? await projectRequest(h, signal, inside => bulk({ threadIds: batch.map(row => row.id), signal: inside })) : undefined;
    const byId = new Map(found?.threads.map(row => [row.threadId, row.metadata]));
    const fallback = batch.filter(row => !byId.has(row.id));
    const individual = new Map<string, ThreadSnapshot>();
    for (let index = 0; index < fallback.length; index += 4) {
      proceed(signal);
      const items = await Promise.all(fallback.slice(index, index + 4)
        .map(row => projectRequest(h, signal, inside => listedSnapshot(h, row, inside))));
      for (const item of items) {
        if (!item.ok) return item;
        if (item.value !== null) individual.set(item.value.id, item.value);
      }
    }
    for (const row of batch) {
      let snapshot = individual.get(row.id);
      if (byId.has(row.id)) {
        const imperium = ImperiumMetadataFromHostSchema.parse({ pluginMetadata: byId.get(row.id), providerId: row.providerId ?? null });
        const item = checked(snapshotFromHost(row, { imperium, model: null }));
        if (!item.ok) return item;
        snapshot = item.value ?? undefined;
      }
      if (snapshot && (!known.has(snapshot.id) || snapshot.imperium.state === "dispatch" || snapshot.imperium.state === "invalid")) out.push(snapshot);
    }
  }
  return succeed(out);
}

function listThreadEvents(h: Host, request: ThreadEventsRequest, options: CallOptions | undefined): Promise<AdapterResult<ThreadEventsPage>> {
  const limit = request.limit ?? EVENTS_PAGE_MAX;
  if (!Number.isInteger(limit) || limit < 1 || limit > EVENTS_PAGE_MAX) {
    return Promise.resolve(fail(adapterError("AdapterRejected", "invalid events request: limit", { reason: "invalid_request" })));
  }
  return run(h, READ, options, async (signal) => {
    proceed(signal);
    const rows = await h.threads.events.list(eventsArgs(request, limit, signal));
    const events = rows.map(eventFromHost);
    const last = events.at(-1);
    const page: ThreadEventsPage = { events, nextAfterSeq: last !== undefined && events.length === limit ? last.seq : null };
    return succeed(page);
  });
}

function listQueuedMessages(h: Host, request: { threadId: string }, options: CallOptions | undefined): ReturnType<ThreadsPort["listQueuedMessages"]> {
  return run(h, READ, options, async (signal) => (proceed(signal), succeed((await h.threads.queue.list({ threadId: request.threadId, signal })).map(queuedMessageFromHost))));
}

function getThreadMetadata(h: Host, request: { threadId: string }, options: CallOptions | undefined): ReturnType<ThreadsPort["getThreadMetadata"]> {
  return run(h, READ, options, async (signal) => {
    proceed(signal);
    const [raw, row] = await Promise.all([readMetadata(h, request.threadId, signal), readThread(h, request.threadId, signal)]);
    return succeed(ImperiumMetadataFromHostSchema.parse({ pluginMetadata: raw, providerId: row.providerId ?? null }));
  });
}

async function sendToThread(h: Host, request: Parameters<ThreadsPort["sendToThread"]>[0], options: CallOptions | undefined): ReturnType<ThreadsPort["sendToThread"]> {
  // Маркер корреляции кладёт вызывающий (в порте нет идентификатора сообщения); адаптер проверяет «ровно один» и не дописывает свой (ADR-0003 §4).
  if ((request.text.match(MESSAGE_MARKER) ?? []).length !== 1) {
    return fail(adapterError("AdapterRejected", "message text must carry exactly one ⟦imperium:msg:<id>⟧ marker", { beforeCreation: true, reason: "invalid_request" }));
  }
  return run(h, MUTATE_THREAD, options, async () => {
    // ASSUMPTION (P3C-07, ADR4:A-5): режим `queue-if-active` не проверялся на живом агенте; идущий ход не прерывается.
    const sent = await h.threads.send({ threadId: request.threadId, input: [{ type: "text", text: request.text, mentions: [] }], mode: "queue-if-active" });
    const result: SendToThreadResult =
      sent.delivery === "sent"
        ? { delivery: "sent", messageSequence: sent.messageSequence }
        : { delivery: "queued", queuedMessageId: sent.queuedMessage.id };
    return succeed(result);
  });
}

/** Очистка перед остановкой по возможности, со своим коротким сроком: отказ не должен задержать саму остановку. */
async function removeOwnQueued(h: Host, threadId: string, signal: AbortSignal): Promise<void> {
  const { pluginId, threads } = h;
  const queuedMessages = threads.queuedMessages;
  if (!pluginId || queuedMessages === undefined) return;
  await run(h, MUTATE_THREAD, { signal, timeoutMs: QUEUE_CLEANUP_MS }, async (cleanup) => {
    const rows = await threads.queue.list({ threadId, signal: cleanup });
    for (const row of rows.filter((entry) => queuedFromPlugin(entry, pluginId))) {
      proceed(cleanup);
      await queuedMessages.delete({ threadId, queuedMessageId: row.id }).catch(() => undefined);
    }
    return succeed(true);
  });
}

function stopThread(h: Host, request: StopThreadRequest, options: CallOptions | undefined): ReturnType<ThreadsPort["stopThread"]> {
  return run(h, MUTATE_THREAD, options, async (signal) => {
    if (options?.refuseBeforeStop?.()) return succeed({ status: "unknown" as const });
    if (request.firstTurnOnly === true && await ownerWrote(h, request.threadId, signal)) return succeed({ status: "unknown" as const });
    if (request.firstTurnOnly !== true) await removeOwnQueued(h, request.threadId, signal);
    proceed(signal);
    if (options?.refuseBeforeStop?.()) return succeed({ status: "unknown" as const });
    const stopped = await h.threads.stop({ threadId: request.threadId });
    return succeed({ status: threadStatusFromHost(stopped.status) });
  });
}

function archiveThread(h: Host, { threadId, campaignId }: Parameters<ThreadsPort["archiveThread"]>[0], options: CallOptions | undefined): ReturnType<ThreadsPort["archiveThread"]> {
  return run(h, MUTATE_THREAD, options, async (signal) => {
    const tidy = campaignId === undefined ? await (h.usageArchive?.(threadId, signal) ?? "archive") : await h.tidyArchive?.(campaignId, threadId, signal);
    if (tidy === "keep") return succeed({ archived: false });
    if (tidy !== "archive" || signal.aborted) {
      const beforeCreation = campaignId !== undefined || tidy !== "retry";
      return fail(adapterError("AdapterUnavailable", "Уборка треда отложена.", { beforeCreation }));
    }
    if (options?.refuseBeforeStop?.()) return succeed({ archived: false });
    const archived = await h.threads.archive({ threadId, ...(campaignId === undefined ? {} : { signal }) });
    const moved = archived.archivedThreadIds.includes(threadId);
    if (!moved && campaignId !== undefined) return fail(adapterError("AdapterUnknownOutcome", "BB не подтвердил архивирование треда."));
    return succeed({ archived: moved });
  });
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
