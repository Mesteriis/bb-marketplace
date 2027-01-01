// Порт потоков BB (B1–B4). Форма — ADR-0004 §2а (C-PORTS-1 1.0). Типы; схемы; чистые тотальные функции значений (`threadStatusFromHost`) — по формуле C-PORTS-1;
// реализация — adapters/bb/threads.ts. Мутирующие методы названы уникально (ADR-0007 §3 п.4 (i)):
// spawnThread, sendToThread, stopThread, archiveThread.
//
// Идентификаторы (`id`, `projectId`, `parentThreadId`, …) — ЛОКАЛЬНЫЕ ID узла. Квалификацию
// `makeBBRef(nodeId, localId)` делает вызывающий (инвариант 5; data-schema.md «Соглашения»).
import { z } from "zod";
import type { AdapterResult, CallOptions } from "./errors.ts";

/** Корректные метаданные попытки (ADR-0005 §1 п.4). */
export const ImperiumThreadMetadataSchema = z
  .object({
    clusterId: z.string().min(1),
    dispatchId: z.string().min(1),
    assignmentId: z.string().min(1),
    attemptId: z.string().min(1),
    epoch: z.number().int().nonnegative(),
    fence: z.number().int().nonnegative(),
    payloadHash: z.string().min(1),
  })
  .strict();
export type ImperiumThreadMetadata = z.infer<typeof ImperiumThreadMetadataSchema>;

/** Главный тред заявки: запуска и задачи у него нет, есть только заявка (`runId` — идентификатор кампании). */
export const ImperiumMainMetadataSchema = z.object({ kind: z.literal("main"), clusterId: z.string().min(1), runId: z.string().min(1) }).strict();
export type ImperiumMainMetadata = z.infer<typeof ImperiumMainMetadataSchema>;
export const ImperiumTrialMetadataSchema = z.strictObject({ kind: z.literal("trial"), trialId: z.string().min(1) });
export type ImperiumTrialMetadata = z.infer<typeof ImperiumTrialMetadataSchema>;
export const SpawnMetadataSchema = z.union([ImperiumThreadMetadataSchema, ImperiumMainMetadataSchema, ImperiumTrialMetadataSchema]);

/**
 * Метаданные Империума в снимке — ДОМЕННАЯ схема (идемпотентна: повторный разбор готового значения его не меняет).
 * Сырые метаданные хоста разбирает отдельная схема ImperiumMetadataFromHostSchema (ADR-0004 §2а.4).
 */
export const ImperiumMetadataSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("absent") }).strict(),
  z.object({ state: z.literal("dispatch"), value: ImperiumThreadMetadataSchema }).strict(),
  z.object({ state: z.literal("mirror") }).strict(),
  z.object({ state: z.literal("trial"), trialId: z.string().min(1) }).strict(),
  z.object({ state: z.literal("main"), runId: z.string() }).strict(),
  z.object({ state: z.literal("invalid"), raw: z.unknown() }).strict(),
]);
export type ImperiumMetadata = z.infer<typeof ImperiumMetadataSchema>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Провайдер тредов-зеркал (ADR-0005 §2 п.1а). */
const MIRROR_PROVIDER_ID = "imperium-mirror";

const DISPATCH_KEYS = ["clusterId", "dispatchId", "assignmentId", "attemptId", "epoch", "fence", "payloadHash"] as const;

/**
 * Разбор недоверенного ввода хоста (пишет любой клиент, ADR-0005 §4): метаданные плагина и providerId треда.
 * Не бросает на мусоре. `mirror` — только `kind="mirror"` без ключей dispatch и с `providerId=imperium-mirror`,
 * иначе `invalid`. Вызывает адаптер до сборки снимка.
 */
export const ImperiumMetadataFromHostSchema = z
  .object({ pluginMetadata: z.unknown(), providerId: z.string().nullable() })
  .transform(({ pluginMetadata, providerId }): ImperiumMetadata => {
    if (pluginMetadata === null || pluginMetadata === undefined) return { state: "absent" };
    if (!isObject(pluginMetadata)) return { state: "invalid", raw: pluginMetadata };
    if (!("imperium" in pluginMetadata)) return { state: "absent" };
    const own = pluginMetadata["imperium"];
    if (isObject(own) && own["kind"] === "main") {
      const main = ImperiumMainMetadataSchema.safeParse(own);
      return main.success ? { state: "main", runId: main.data.runId } : { state: "invalid", raw: own };
    }
    if (isObject(own) && own["kind"] === "trial") {
      const trial = ImperiumTrialMetadataSchema.safeParse(own);
      return trial.success ? { state: "trial", trialId: trial.data.trialId } : { state: "invalid", raw: own };
    }
    if (isObject(own) && own["kind"] === "mirror") {
      const hasDispatchKey = DISPATCH_KEYS.some((k) => k in own);
      return !hasDispatchKey && providerId === MIRROR_PROVIDER_ID ? { state: "mirror" } : { state: "invalid", raw: own };
    }
    const parsed = ImperiumThreadMetadataSchema.safeParse(own);
    return parsed.success ? { state: "dispatch", value: parsed.data } : { state: "invalid", raw: own };
  });

/** Статусы порта: значения хоста как есть плюс `unknown` (ADR-0004 §2а.1). Значения `failed` нет. */
export const THREAD_STATUSES = ["active", "error", "idle", "pending", "starting", "stopping", "unknown"] as const;
export const ThreadStatusSchema = z.enum(THREAD_STATUSES);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;

const HOST_STATUSES: ReadonlySet<string> = new Set(["active", "error", "idle", "pending", "starting", "stopping"]);

/** Отображение хост → порт: шесть значений как есть, любое другое — `unknown`, без исключения. */
export function threadStatusFromHost(value: unknown): ThreadStatus {
  return typeof value === "string" && HOST_STATUSES.has(value) ? (value as ThreadStatus) : "unknown";
}

/** Тред в терминах домена. `hostId` сюда не входит: в ответе хоста его нет (ADR-0004 §2а.2). */
export const ThreadSnapshotSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    parentThreadId: z.string().nullable(),
    lifecycleOwnerThreadId: z.string().nullable(),
    providerId: z.string().nullable(),
    /**
     * Наблюдаемая модель. Строка треда её не несёт: источник — `threads.defaultExecutionOptions` или событие
     * `client/turn/requested` (ADR-0004 §2а.2); `null`, если хост её не отдал. В снимке `listThreads` всегда `null` —
     * модель читает `getThread`; сверка с запрошенной моделью — у потребителя (P3D-02).
     */
    model: z.string().nullable(),
    status: ThreadStatusSchema,
    failedTurn: z
      .object({ inputAccepted: z.boolean(), retryQueued: z.boolean(), turnRequestId: z.string() })
      .strict()
      .nullable(),
    title: z.string().nullable(),
    visibility: z.enum(["hidden", "visible"]),
    environmentId: z.string().nullable(),
    archivedAt: z.number().nullable(),
    deletedAt: z.number().nullable(),
    imperium: ImperiumMetadataSchema,
  })
  .strict();
export type ThreadSnapshot = z.infer<typeof ThreadSnapshotSchema>;

export const ThreadEventSchema = z
  .object({
    seq: z.number().int(),
    type: z.string(),
    at: z.number(),
    /** Текст сообщения пользователя — для поиска маркера `⟦imperium:msg:<id>⟧` (ADR-0003 §4). */
    text: z.string().nullable(),
    /** Причина отказа хода, напр. `command_failed: …` (источник `block_reason=model_unavailable`). */
    detail: z.string().nullable(),
  })
  .strict();
export type ThreadEvent = z.infer<typeof ThreadEventSchema>;

const WorkspaceSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("managed-worktree"),
      baseBranch: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("default") }).strict(),
        z.object({ kind: z.literal("named"), name: z.string() }).strict(),
      ]),
    })
    .strict(),
  z
    .object({
      type: z.literal("unmanaged"),
      path: z.string().nullable(),
      branch: z
        .discriminatedUnion("kind", [
          z.object({ kind: z.literal("existing"), name: z.string() }).strict(),
          z.object({ kind: z.literal("new"), baseBranch: z.string() }).strict(),
        ])
        .optional(),
    })
    .strict(),
  z.object({ type: z.literal("personal") }).strict(),
]);

/**
 * Окружение запуска — подмножество `CreateThreadRequest.environment` SDK 0.6.255 (ADR-0004 §2а.2): `project-default`,
 * `reuse`, `host`. Вариант SDK `provider` в v1 не поддерживается; `worktree` в SDK нет. `hostId` в порте обязателен
 * (в SDK необязателен): Империум всегда передаёт выбранную пару nodeId+hostId.
 */
export const ThreadEnvironmentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("project-default") }).strict(),
  z.object({ type: z.literal("reuse"), environmentId: z.string().refine((v) => v.trim().length > 0, "environmentId must not be blank") }).strict(),
  z.object({ type: z.literal("host"), hostId: z.string().min(1), workspace: WorkspaceSchema }).strict(),
]);
export type ThreadEnvironment = z.infer<typeof ThreadEnvironmentSchema>;

export interface SpawnThreadRequest {
  readonly projectId: string;
  readonly prompt: string;
  readonly providerId: string;
  readonly model: string;
  readonly environment: ThreadEnvironment;
  /** Без префикса «🦅 »: его добавляет адаптер. */
  readonly title: string;
  readonly metadata: ImperiumThreadMetadata;
  readonly reasoningLevel?: string;
  readonly permissionMode?: string;
  /** Только тред того же сервера (инвариант 5). */
  readonly parentThreadId?: string;
  readonly lifecycleOwnerThreadId?: string;
  /** Исходы подтреда родителя не будят: иначе тот тратит лимит на каждый. */
  readonly parentNotifications?: "off";
  /** Перед пуском карточки проверяют главный тред заявки. */
  readonly parentOptional?: true;
  /** Диспетчер подтвердил два предыдущих отказа чтения того же главного треда. */
  readonly allowUnreadParent?: true;
}

/**
 * Метка отказа пуска: названный родитель удалён или в архиве. Для подтреда главного это не сбой — главный только что
 * закрыли, и пуск ждёт нового.
 */
export const PARENT_CLOSED = "parent_closed";
/** Главный тред карточки сейчас не читается. Пуск можно повторить без счёта сбоев. */
export const PARENT_UNREADABLE = "parent_unreadable";

/** Копия занята до пуска, поэтому намерение можно повторить без сверки тредов. */
export const TOOLSET_BUSY = "toolset_busy";
export const SPAWN_DEFERRED = "spawn_deferred";
export const SPAWN_RECHECK = "spawn_recheck";
export const SPAWN_RETRY_BLOCKED = "spawn_retry_blocked";

/** Пуск главного треда заявки: задачи за ним нет. */
export type SpawnMainRequest = Omit<SpawnThreadRequest, "metadata" | "parentThreadId" | "lifecycleOwnerThreadId" | "parentNotifications" | "parentOptional"> & {
  readonly metadata: ImperiumMainMetadata;
  /**
   * Первый ход не нужен: тот же вызов пуска останавливает тред, пока BB готовит ему копию. `prompt` остаётся в истории.
   * Неудача остановки пуск не отменяет.
   */
  readonly stopAtOnce: true;
};

export type SpawnTrialRequest = Omit<SpawnThreadRequest, "metadata" | "parentThreadId" | "lifecycleOwnerThreadId" | "parentNotifications" | "parentOptional"> & {
  readonly metadata: ImperiumTrialMetadata;
};

export type SpawnRequest = SpawnThreadRequest | SpawnMainRequest | SpawnTrialRequest;

export interface StopThreadRequest {
  readonly threadId: string;
  readonly firstTurnOnly?: true;
}

export interface ThreadListFilter {
  readonly projectId?: string;
  /** Только фильтр: в снимок треда `hostId` не входит. */
  readonly hostId?: string;
  readonly originPluginId?: string;
  readonly parentThreadId?: string;
  readonly sourceThreadId?: string;
  readonly includeHidden?: boolean;
  readonly archived?: boolean;
  /** Не больше 200. */
  readonly threadIds?: readonly string[];
}

export interface ThreadEventsRequest {
  readonly threadId: string;
  readonly afterSeq?: number;
  /** 1…100; по умолчанию 100. */
  readonly limit?: number;
  readonly types?: readonly string[];
}

/** Одна страница ≤ 100 событий; вызывающий листает, пока `nextAfterSeq` не станет `null`. */
export interface ThreadEventsPage {
  readonly events: readonly ThreadEvent[];
  readonly nextAfterSeq: number | null;
}

export interface QueuedMessage {
  readonly id: string;
  readonly text: string;
  readonly state: string;
}

export type SendToThreadResult =
  | { readonly delivery: "sent"; readonly messageSequence: number | null }
  | { readonly delivery: "queued"; readonly queuedMessageId: string };

export interface ThreadsPort {
  /**
   * Мутирующий. Сигнала отмены у хоста нет: отмена — только ожидания адаптера, тред может появиться позже.
   * С предпроверками (родитель `parentThreadId` и владелец `lifecycleOwnerThreadId` — чтения до создания) остаток бюджета
   * времени после них должен быть не меньше `MIN_MUTATING_REMAINING_MS`, иначе `AdapterTimeout` с `beforeCreation=true`
   * до создания (ADR-0004 §2а.5а условие 2). Сбой, таймаут и отмена предпроверок — тоже определённый отказ до создания.
   */
  spawnThread(request: SpawnRequest, options?: CallOptions): Promise<AdapterResult<ThreadSnapshot>>;
  getThread(request: { readonly threadId: string }, options?: CallOptions): Promise<AdapterResult<ThreadSnapshot>>;
  /**
   * Все страницы выборки (хост отдаёт по 50); порядок не обещан (ADR-0005 §2 п.1). В снимке списка `model=null`
   * и `failedTurn=null`: строка списка их не несёт, подробности читает `getThread`. Список целиком или отказ целиком:
   * строка исключается только при подтверждённом `getThread`→404; иной сбой чтения метаданных — отказ всего списка,
   * `route_not_found` — `AdapterUnsupported` (ADR-0004 §2а.5а условия 3–4).
   */
  listThreads(filter: ThreadListFilter, options?: CallOptions): Promise<AdapterResult<readonly ThreadSnapshot[]>>;
  /** Одна страница; остальные — повторным вызовом с `nextAfterSeq`. */
  listThreadEvents(request: ThreadEventsRequest, options?: CallOptions): Promise<AdapterResult<ThreadEventsPage>>;
  listQueuedMessages(request: { readonly threadId: string }, options?: CallOptions): Promise<AdapterResult<readonly QueuedMessage[]>>;
  getThreadMetadata(request: { readonly threadId: string }, options?: CallOptions): Promise<AdapterResult<ImperiumMetadata>>;
  /**
   * Мутирующий. Предусловие: в `text` ровно один маркер `⟦imperium:msg:<id>⟧` (его строит вызывающий из `outbox.id`);
   * иначе `AdapterRejected reason=invalid_request`, `beforeCreation=true`, хост не вызывается. Режим хоста —
   * `queue-if-active`: на `idle` `delivery="sent"`, на `active` `delivery="queued"`; идущий ход не прерывается.
   */
  sendToThread(request: { readonly threadId: string; readonly text: string }, options?: CallOptions): Promise<AdapterResult<SendToThreadResult>>;
  /** Мутирующий. Ответ `stopping` — не подтверждение остановки. */
  /**
   * `firstTurnOnly` — только пока в треде одно сообщение: владелец написал второе — остановки нет, ответ `unknown`.
   */
  stopThread(request: StopThreadRequest, options?: CallOptions): Promise<AdapterResult<{ readonly status: ThreadStatus }>>;
  /** Мутирующий. Нужен стражу дубликатов (ADR-0005 §2 п.3). */
  archiveThread(request: { readonly threadId: string; readonly campaignId?: string }, options?: CallOptions): Promise<AdapterResult<{ readonly archived: boolean }>>;
}

/**
 * Только чтение потоков (R-11): сверка не вызывает изменяющих методов (ADR-0001 п.4), поэтому типизируется этим узким интерфейсом, а не
 * полным портом; изменения — намерения outbox, исполняет диспетчер.
 */
export type ThreadReadPort = Pick<ThreadsPort, "getThread" | "listThreads" | "listThreadEvents" | "listQueuedMessages">;
