// Тестовый двойник ХОСТА BB (`bb.sdk.*`, `bb.events`), а не интеграция с BB (P3C-01).
// Объекты уровня SDK типизированы против типов `@get-bb/plugin-sdk` 0.6.255 (те же, что использует адаптер):
// двойник не выдаёт значений и форм, которых нет у хоста. Поведение, подтверждённое зондом T009 (ADR-0004 §3.3),
// не помечено; всё остальное помечено словом ASSUMPTION и ссылкой на живую проверку P3C-07 в той же строке (ADR4:A-1…A-5).
// Не импортируется из src/**: в продуктовую сборку не попадает (tests/support/ports-contract.test.ts).
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { AdapterError, AdapterResult, ClockPort, HostsPort, ProjectsPort, ProvidersPort, SkillsPort } from "../../src/core/ports/index.ts";

export const PLUGIN_ID = "imperium";
const HOST_ID = "host_fake";
const PAGE_SIZE = 50;
const EVENTS_PAGE_SIZE = 100;

type Threads = PluginBbSdk["threads"];
type SpawnArgs = Parameters<Threads["spawn"]>[0];
type ThreadResponse = Awaited<ReturnType<Threads["get"]>>;
type ListRow = Awaited<ReturnType<Threads["list"]>>[number];
type EventRow = Awaited<ReturnType<Threads["events"]["list"]>>[number];
type QueueRow = Awaited<ReturnType<Threads["queue"]["list"]>>[number];
type SendResult = Awaited<ReturnType<Threads["send"]>>;
type JsonObject = Awaited<ReturnType<Threads["getPluginMetadata"]>>;
type HostStatus = ThreadResponse["status"];

export type SpawnFault =
  | "lose-response" // тред создан, ответ потерян
  | "hang" // тред не создан, ответ не приходит
  | "hang-after-create" // тред создан, ответ не приходит
  | "hang-create-later" // ответ не приходит; тред появится при controls.completeLateCreations()
  | "hook-failed"; // 502 dispatch_hook_failed, фантомный тред
export type FakeEventName = "thread.created" | "thread.active" | "thread.idle" | "thread.failed" | "thread.archived" | "thread.unarchived" | "thread.deleted";

/**
 * Ошибка HTTP хоста: `body` — оригинал ответа без изменений.
 * ASSUMPTION (P3C-07, A-2/A-3/A-5): форма тела ошибки для 404 и 502 не наблюдалась запуском; для 400 `invalid_request` — T009 п.2.
 */
export class FakeBbHttpError extends Error {
  readonly body: string;
  constructor(readonly status: number, readonly code: string, readonly detail: string) {
    super(`${status} ${code}: ${detail}`);
    this.name = "FakeBbHttpError";
    this.body = JSON.stringify({ status, code, message: detail });
  }
}

/** ASSUMPTION (P3C-07, A-2): форма ошибки обрыва связи после создания треда не наблюдалась. */
export class FakeBbConnectionLost extends Error {
  constructor() {
    super("connection lost: ECONNRESET");
    this.name = "FakeBbConnectionLost";
  }
}

export interface FakeBbOptions {
  clockStart?: number;
  /** Провайдеры, которые `providers.list` показывает как available:true, но ход отклоняется (T009 п.6). */
  unlaunchableProviders?: readonly string[];
  /** ASSUMPTION (P3C-07, A-4): порядок «thread.created» и ответа `spawn` не установлен — задаётся переключателем. */
  createdEvent?: "before-response" | "after-response";
}

interface StoredEvent {
  seq: number;
  at: number;
  kind: "provisioning" | "requested" | "rejected";
  via?: "spawn" | "tell";
  text?: string;
  model?: string;
  reason?: string;
  message?: string;
}

interface Stored {
  id: string;
  projectId: string;
  originPluginId: string | null;
  providerId: string;
  model: string | null;
  title: string;
  status: HostStatus;
  failedTurn: ThreadResponse["failedTurn"];
  parentThreadId: string | null;
  lifecycleOwnerThreadId: string | null;
  visibility: "hidden" | "visible";
  archivedAt: number | null;
  deletedAt: number | null;
  createdAt: number;
  updatedAt: number;
  metadata: JsonObject;
  events: StoredEvent[];
  queued: Array<{ id: string; text: string; createdAt: number }>;
  rejectsLater: boolean;
}

type HostEventHandler = (event: { name: FakeEventName; threadId: string; at: number }) => void;

const abortError = () => new DOMException("The operation was aborted", "AbortError");

function neverUntilAbort(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (signal?.aborted) return reject(abortError());
    signal?.addEventListener("abort", () => reject(abortError()), { once: true });
  });
}

export function createFakeBb(options: FakeBbOptions = {}) {
  let now = options.clockStart ?? 0;
  let nextId = 1;
  let nextQueueId = 1;
  let loaded = true;
  let spawnFaults: SpawnFault[] = [];
  let dropped = new Set<string>();
  let duplicated = new Set<string>();
  let reverseList = false;
  let afterListPage: (() => void) | null = null;
  let queueSends = false;
  let lateCreations: Array<() => void> = [];
  let pendingEvents: Array<() => void> = [];
  const threads = new Map<string, Stored>();
  let handlers = new Map<string, Set<HostEventHandler>>();
  const calls: Array<{ method: string; args: unknown }> = [];
  const unlaunchable = new Set(options.unlaunchableProviders ?? []);

  const clock: ClockPort & { advance(ms: number): void; set(ms: number): void } = {
    now: () => now,
    advance: (ms) => void (now += ms),
    set: (ms) => void (now = ms),
  };
  const record = (method: string, args: unknown) => void calls.push({ method, args });

  // События: потеря и дубликаты задаются заранее; при выгруженном плагине события теряются без повтора (T009 п.4).
  function deliver(name: FakeEventName, threadId: string): void {
    if (!loaded || dropped.has(name)) return;
    const times = duplicated.has(name) ? 2 : 1;
    for (let i = 0; i < times; i++) for (const h of handlers.get(name) ?? []) h({ name, threadId, at: now });
  }

  function addEvent(s: Stored, event: Omit<StoredEvent, "seq" | "at">): void {
    s.events.push({ ...event, seq: s.events.length + 1, at: now });
  }

  function create(args: { projectId: string; providerId?: string; model?: string; title?: string; parentThreadId?: string | null; prompt?: string }, origin: string | null, metadata: JsonObject): Stored {
    const s: Stored = {
      id: `thr_fake_${nextId++}`,
      projectId: args.projectId,
      originPluginId: origin,
      // ASSUMPTION (P3C-07, A-1): без providerId/model хост подставляет «remembered defaults» (T001); значения условные.
      providerId: args.providerId ?? "codex",
      model: args.model ?? null,
      title: args.title ?? "",
      status: "starting",
      failedTurn: null,
      parentThreadId: args.parentThreadId ?? null,
      lifecycleOwnerThreadId: null,
      visibility: "visible",
      archivedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      metadata,
      events: [],
      queued: [],
      rejectsLater: unlaunchable.has(args.providerId ?? ""),
    };
    threads.set(s.id, s);
    addEvent(s, { kind: "provisioning" });
    addEvent(s, { kind: "requested", via: "spawn", text: args.prompt ?? "", ...(s.model === null ? {} : { model: s.model }) });
    if (options.createdEvent === "after-response") pendingEvents.push(() => deliver("thread.created", s.id));
    else deliver("thread.created", s.id);
    return s;
  }

  function mustGet(id: string): Stored {
    const s = threads.get(id);
    // ASSUMPTION (P3C-07, A-3/A-5): удалённый или неизвестный тред даёт HTTP 404 not_found (форма из donor-кода firstmate, запуском не проверена).
    if (!s || s.deletedAt !== null) throw new FakeBbHttpError(404, "not_found", `thread ${id} not found`);
    return s;
  }

  const runtimeStatus = (s: Stored): ThreadResponse["runtime"]["displayStatus"] => s.status;

  function toResponse(s: Stored): ThreadResponse {
    return {
      activeBackgroundAgentCount: 0,
      archivedAt: s.archivedAt,
      canEditMessages: false,
      canRestoreEnvironment: false,
      canSpawnChild: true,
      createdAt: s.createdAt,
      deletedAt: s.deletedAt,
      environmentId: null,
      failedTurn: s.failedTurn,
      id: s.id,
      lastReadAt: null,
      latestAttentionAt: s.updatedAt,
      lifecycleOwnerThreadId: s.lifecycleOwnerThreadId,
      originKind: null,
      originPluginId: s.originPluginId,
      parentNotifications: "auto",
      parentThreadId: s.parentThreadId,
      pinnedAt: null,
      projectId: s.projectId,
      providerId: s.providerId,
      queuedMessageCount: s.queued.length,
      runtime: { displayStatus: runtimeStatus(s), failure: null },
      sectionId: null,
      sourceThreadId: null,
      status: s.status,
      title: s.title,
      titleFallback: null,
      updatedAt: s.updatedAt,
      visibility: s.visibility,
      workEnvironmentIds: [],
    };
  }

  function toListRow(s: Stored): ListRow {
    return {
      activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
      archivedAt: s.archivedAt,
      createdAt: s.createdAt,
      deletedAt: s.deletedAt,
      environmentBranchName: null,
      environmentHostId: HOST_ID,
      environmentHostLifecycle: null,
      environmentId: null,
      environmentIsWorktree: null,
      environmentName: null,
      environmentPath: null,
      environmentProviderId: null,
      environmentStatus: null,
      environmentWorkspaceDisplayKind: "other",
      hasPendingInteraction: false,
      id: s.id,
      lastReadAt: null,
      latestAttentionAt: s.updatedAt,
      lifecycleOwnerThreadId: s.lifecycleOwnerThreadId,
      originKind: null,
      originPluginId: s.originPluginId,
      parentNotifications: "auto",
      parentThreadId: s.parentThreadId,
      pinSortKey: null,
      pinnedAt: null,
      projectId: s.projectId,
      providerId: s.providerId,
      queuedWork: "none",
      runtime: { displayStatus: runtimeStatus(s), failure: null },
      sectionId: null,
      sourceThreadId: null,
      status: s.status,
      statusChangedAt: s.updatedAt,
      title: s.title,
      titleFallback: null,
      updatedAt: s.updatedAt,
      visibility: s.visibility,
      workEnvironmentIds: [],
    };
  }

  const eventType = (e: StoredEvent): string =>
    e.kind === "provisioning" ? "system/thread-provisioning" : e.kind === "rejected" ? "client/turn/rejected" : "client/turn/requested";

  function toEventRow(s: Stored, e: StoredEvent): EventRow {
    const base = { id: `${s.id}:${e.seq}`, scope: { kind: "thread" as const }, threadId: s.id, seq: e.seq, createdAt: e.at };
    if (e.kind === "provisioning") {
      return { ...base, type: "system/thread-provisioning", data: { entries: [], status: "completed", environmentId: "env_fake", provisioningId: `prov_${s.id}` } };
    }
    if (e.kind === "rejected") {
      return { ...base, type: "client/turn/rejected", data: { reason: e.reason ?? "", message: e.message ?? "", requestId: `req_${s.id}` } };
    }
    return {
      ...base,
      type: "client/turn/requested",
      data: {
        direction: "outbound",
        initiator: "agent",
        input: [{ type: "text", text: e.text ?? "", mentions: [] }],
        inputGroups: [],
        source: e.via ?? "tell",
        senderThreadId: null,
        target: { kind: "new-turn" },
        request: { method: "turn/start", params: {} },
        requestId: `req_${s.id}_${e.seq}`,
        execution: { model: e.model ?? "", permissionMode: "auto", reasoningLevel: "medium", serviceTier: "default", source: "client/turn/requested" },
      },
    };
  }

  function toQueueRow(s: Stored, q: Stored["queued"][number]): QueueRow {
    return {
      content: [{ type: "text", text: q.text, mentions: [] }],
      createdAt: q.createdAt,
      editable: true,
      failureReason: null,
      groupWithNext: false,
      id: q.id,
      initiator: "agent",
      model: s.model ?? "",
      origin: "plugin",
      originPluginId: PLUGIN_ID,
      payload: { kind: "inline" },
      permissionMode: "auto",
      reasoningLevel: "medium",
      sendAt: null,
      senderThreadId: null,
      serviceTier: "default",
      state: "queued",
      systemNotice: null,
      threadId: s.id,
      updatedAt: q.createdAt,
      waitingOn: null,
    };
  }

  /** Фильтры `list`. ASSUMPTION (P3C-07, A-3): удалённые не отдаются; скрытые — только с includeHidden; архивные остаются (T009 evidence 22). */
  function matches(s: Stored, f: Parameters<Threads["list"]>[0]): boolean {
    if (s.deletedAt !== null) return false;
    if (s.visibility === "hidden" && !f.includeHidden) return false;
    if (f.projectId !== undefined && s.projectId !== f.projectId) return false;
    if (f.hostId !== undefined && f.hostId !== HOST_ID) return false;
    if (f.originPluginId !== undefined && s.originPluginId !== f.originPluginId) return false;
    if (f.parentThreadId !== undefined && s.parentThreadId !== f.parentThreadId) return false;
    if (f.sourceThreadId !== undefined) return false; // ASSUMPTION (P3C-07): двойник не создаёт форки; sourceThreadId всегда null (P3C-07, A-3).
    if (f.archived !== undefined && (s.archivedAt !== null) !== f.archived) return false;
    if (f.threadIds && !f.threadIds.includes(s.id)) return false;
    return true;
  }

  const threadsArea = {
    async spawn(args: SpawnArgs): Promise<ThreadResponse> {
      record("threads.spawn", args);
      const env = args.environment;
      if (env === undefined) throw new FakeBbHttpError(400, "invalid_request", "environment is required");
      const prompt = args.prompt;
      const withInput = args.input;
      if (prompt === undefined && withInput === undefined) throw new FakeBbHttpError(400, "invalid_request", "prompt or input is required");
      const fault = spawnFaults.shift();
      const pm = args.pluginMetadata ?? {};
      const base = {
        projectId: args.projectId,
        ...(args.providerId === undefined ? {} : { providerId: args.providerId }),
        ...(args.model === undefined ? {} : { model: args.model }),
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.parentThreadId === undefined ? {} : { parentThreadId: args.parentThreadId }),
        ...(prompt === undefined ? {} : { prompt }),
      };
      if (fault === "hang") return neverUntilAbort(undefined);
      if (fault === "hang-create-later") {
        lateCreations.push(() => void create(base, PLUGIN_ID, pm));
        return neverUntilAbort(undefined);
      }
      if (fault === "hook-failed") {
        // Тред создан и тут же удалён, в ту же миллисекунду; метаданные не сохраняются (T009 п.3).
        const phantom = create(base, PLUGIN_ID, {});
        phantom.deletedAt = now;
        deliver("thread.deleted", phantom.id);
        throw new FakeBbHttpError(502, "dispatch_hook_failed", "message.dispatch hook returned an invalid decision");
      }
      // originPluginId ставит сервер (T009 п.2).
      const s = create(base, PLUGIN_ID, pm);
      if (fault === "lose-response") throw new FakeBbConnectionLost();
      if (fault === "hang-after-create") return neverUntilAbort(undefined);
      return toResponse(s);
    },

    async get(args: Parameters<Threads["get"]>[0]): Promise<ThreadResponse> {
      record("threads.get", args);
      return toResponse(mustGet(args.threadId));
    },

    async list(args: Parameters<Threads["list"]>[0]): Promise<ListRow[]> {
      record("threads.list", args);
      // ASSUMPTION (P3C-07, A-3): предел `threadIds` ≤ 200 (из текста SDK) отказывается как 400 invalid_request.
      if (args.threadIds && args.threadIds.length > 200) throw new FakeBbHttpError(400, "invalid_request", "threadIds: at most 200");
      let all = [...threads.values()].filter((s) => matches(s, args));
      // ASSUMPTION (P3C-07, A-3): порядок контрактом не обещан; по умолчанию — порядок вставки, `reorderList` разворачивает.
      if (reverseList) all = all.reverse();
      // ASSUMPTION (P3C-07, A-3): страница хоста — не больше 50 (ADR-0004 §2а.2).
      const limit = Math.min(args.limit, PAGE_SIZE);
      const offset = args.offset ?? 0;
      const page = all.slice(offset, offset + limit).map(toListRow);
      const hook = afterListPage;
      afterListPage = null;
      hook?.();
      return page;
    },

    async getPluginMetadata(args: Parameters<Threads["getPluginMetadata"]>[0]): Promise<JsonObject> {
      record("threads.getPluginMetadata", args);
      // ASSUMPTION (P3C-07, A-2): у треда без метаданных или несуществующего хост отдаёт пустой объект (тип SDK не допускает null).
      return threads.get(args.threadId)?.metadata ?? {};
    },

    async send(args: Parameters<Threads["send"]>[0]): Promise<SendResult> {
      record("threads.send", args);
      const s = mustGet(args.threadId);
      const text = args.input.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
      // ASSUMPTION (P3C-07, A-5): `send` на живом агенте не проверялся; формы ответа — из типов SDK (ThreadSendResult), момент и выбор sent/queued — условные.
      if (queueSends) {
        const q = { id: `q_fake_${nextQueueId++}`, text, createdAt: now };
        s.queued.push(q);
        return { ok: true, delivery: "queued", queuedMessage: toQueueRow(s, q) };
      }
      addEvent(s, { kind: "requested", text });
      return { ok: true, delivery: "sent", messageSequence: s.events.length };
    },

    /** ASSUMPTION (P3C-07, A-5): `stop` отвечает `stopping` сразу; подтверждение (idle) — через controls.confirmStop. */
    async stop(args: Parameters<Threads["stop"]>[0]): Promise<Awaited<ReturnType<Threads["stop"]>>> {
      record("threads.stop", args);
      const s = mustGet(args.threadId);
      s.status = "stopping";
      s.updatedAt = now;
      // ASSUMPTION (P3C-07, A-5): поле progress ответа stop при status=stopping — "in-progress"; зондом не наблюдалось.
      return { ok: true, progress: "in-progress", status: "stopping" };
    },

    async archive(args: Parameters<Threads["archive"]>[0]): Promise<Awaited<ReturnType<Threads["archive"]>>> {
      record("threads.archive", args);
      const s = mustGet(args.threadId);
      s.archivedAt = now;
      s.updatedAt = now;
      deliver("thread.archived", s.id);
      return { ok: true, archivedThreadIds: [s.id] };
    },

    events: {
      async list(args: Parameters<Threads["events"]["list"]>[0]): Promise<EventRow[]> {
        record("threads.events.list", args);
        const s = mustGet(args.threadId);
        const limit = Number(args.limit ?? EVENTS_PAGE_SIZE);
        // Страница ≤ 100, больше — отказ (текст SDK, ThreadEventsListArgs); форма отказа — ASSUMPTION (P3C-07).
        if (limit < 1 || limit > EVENTS_PAGE_SIZE) throw new FakeBbHttpError(400, "invalid_request", "limit: 1 to 100");
        // ASSUMPTION (P3C-07, A-3): order/beforeSeq двойник не моделирует и отказывает (HTTP 501), чтобы адаптер не прошёл тест на неподдержанном аргументе.
        if (args.order === "desc" || args.beforeSeq !== undefined) throw new FakeBbHttpError(501, "not_implemented", "order/beforeSeq are not modelled");
        const after = Number(args.afterSeq ?? 0);
        const types = args.types;
        return s.events.filter((e) => e.seq > after && (types === undefined || types.some((t) => t === eventType(e)))).slice(0, limit).map((e) => toEventRow(s, e));
      },
    },

    queue: {
      async list(args?: Parameters<Threads["queue"]["list"]>[0]): Promise<QueueRow[]> {
        record("threads.queue.list", args);
        // Без threadId SDK отдаёт все ожидающие строки рабочего пространства (текст ThreadQueueArea); удалённые треды не учитываются.
        const wanted = args?.threadId === undefined ? [...threads.values()].filter((t) => t.deletedAt === null) : [mustGet(args.threadId)];
        return wanted.flatMap((s) => s.queued.map((q) => toQueueRow(s, q)));
      },
    },

    /** Модель исполнения читается отсюда и из события `client/turn/requested` (ADR4:A-1, T009 п.2). */
    async defaultExecutionOptions(args: Parameters<Threads["defaultExecutionOptions"]>[0]): Promise<Awaited<ReturnType<Threads["defaultExecutionOptions"]>>> {
      record("threads.defaultExecutionOptions", args);
      const s = mustGet(args.threadId);
      if (s.model === null) return null;
      return { model: s.model, permissionMode: "auto", reasoningLevel: "medium", serviceTier: "default", source: "client/turn/requested" };
    },
  } satisfies Pick<Threads, "spawn" | "get" | "list" | "getPluginMetadata" | "send" | "stop" | "archive" | "defaultExecutionOptions"> & {
    events: Pick<Threads["events"], "list">;
    queue: Pick<Threads["queue"], "list">;
  };

  const sdk = {
    threads: threadsArea,
    providers: {
      /** `available:true` и у провайдеров, чей запуск падает (T009 п.6). Список условный. */
      async list(): Promise<Array<{ id: string; available: boolean }>> {
        record("providers.list", undefined);
        return ["claude-code", "codex", "pi", "acp"].map((id) => ({ id, available: true }));
      },
      // ASSUMPTION (P3C-07, P3C-05): состав и форма providers.list/models условные, не типизированы против SDK; ProvidersPort расширяет P3C-05.
      async models(providerId: string): Promise<string[]> {
        record("providers.models", providerId);
        return providerId === "claude-code" ? ["claude-sonnet-5-5", "claude-opus-5-5"] : ["gpt-x"];
      },
    },
  };

  const bbEvents = {
    on(name: FakeEventName, handler: HostEventHandler): () => void {
      const set = handlers.get(name) ?? new Set();
      set.add(handler);
      handlers.set(name, set);
      return () => void set.delete(handler);
    },
  };

  const faults = {
    /** Один вызов `spawn`; очередь. */
    nextSpawn(kind: SpawnFault): void {
      spawnFaults.push(kind);
    },
    dropEvents(names: readonly FakeEventName[]): void {
      dropped = new Set(names);
    },
    duplicateEvents(names: readonly FakeEventName[]): void {
      duplicated = new Set(names);
    },
    /** Порядок `list` меняется на обратный (контрактом порядок не обещан, ADR-0005 §2 п.1). */
    reorderList(on: boolean): void {
      reverseList = on;
    },
    /** После ближайшего вызова `list` выполняется `mutate` (вставка/удаление между страницами). */
    mutateBetweenPages(mutate: () => void): void {
      afterListPage = mutate;
    },
    /** `send` ставит сообщение в очередь вместо немедленной отправки. */
    queueSends(on: boolean): void {
      queueSends = on;
    },
  };

  const controls = {
    /** Выгрузка плагина: подписки (память плагина) и несостоявшиеся события теряются; треды живут (T009, таблица reload). */
    unloadPlugin(): void {
      loaded = false;
      handlers = new Map();
      pendingEvents = [];
    },
    loadPlugin: () => void (loaded = true),
    /** Доставляет события, отложенные переключателем `createdEvent: "after-response"`. */
    flushPendingEvents(): void {
      const run = pendingEvents;
      pendingEvents = [];
      for (const f of run) f();
    },
    /** Создаёт треды, чей `spawn` завис и был отменён (ADR-0004 §2а.6 п.4). */
    completeLateCreations(): void {
      const run = lateCreations;
      lateCreations = [];
      for (const f of run) f();
    },
    /** Отклоняет ход у тредов недоступных провайдеров: событие `client/turn/rejected` с причиной (T009 п.6). */
    settleTurns(): void {
      for (const s of threads.values()) {
        if (!s.rejectsLater || s.status === "error") continue;
        s.status = "error";
        s.updatedAt = now;
        s.failedTurn = { inputAccepted: false, retryQueued: false, turnRequestId: `req_${s.id}` };
        addEvent(s, { kind: "rejected", reason: "command_failed", message: "bb could not find the Claude Code CLI" });
        deliver("thread.failed", s.id);
      }
    },
    /** Тред становится активным (для проверок сверки). */
    activateThread(id: string): void {
      const s = mustGet(id);
      s.status = "active";
      s.updatedAt = now;
      // ASSUMPTION (P3C-07, A-4/A-5): события thread.active и thread.idle зондом T009 не наблюдались (§3.3 п.10); момент и порядок условные.
      deliver("thread.active", id);
    },
    confirmStop(id: string): void {
      const s = mustGet(id);
      s.status = "idle";
      s.updatedAt = now;
      // ASSUMPTION (P3C-07, A-5): подтверждение остановки приходит событием thread.idle; зондом не наблюдалось (§3.3 п.10).
      deliver("thread.idle", id);
    },
    archiveThread(id: string): void {
      const s = mustGet(id);
      s.archivedAt = now;
      s.updatedAt = now;
      deliver("thread.archived", id);
    },
    hideThread: (id: string) => void (mustGet(id).visibility = "hidden"),
    /** Чужой тред без метаданных Империума. */
    seedForeignThread(input: { projectId: string; originPluginId: string | null; parentThreadId?: string; providerId?: string }): string {
      return create({ projectId: input.projectId, providerId: input.providerId ?? "codex", model: "gpt-x", parentThreadId: input.parentThreadId ?? null }, input.originPluginId, {}).id;
    },
    /** Метаданные Империума, записанные «вручную» (подделка, зеркало, мусор). */
    setPluginMetadata(id: string, metadata: JsonObject): void {
      mustGet(id).metadata = metadata;
    },
    deleteThread(id: string): void {
      const s = mustGet(id);
      s.deletedAt = now;
      deliver("thread.deleted", id);
    },
    sentMessages: (id: string): readonly string[] =>
      mustGet(id).events.filter((e) => e.kind === "requested").map((e) => e.text ?? "").slice(1),
  };

  // ── P3C-05: поверхность бэкенда `bb` для зонда и фейки портов ProvidersPort/HostsPort/ProjectsPort/SkillsPort (C-PORTS-1 1.3). ──
  // ASSUMPTION (P3C-07, ADR4:P-1): состав членов `bb.*` ниже — перечень B1–B22 ADR-0004 §3, а не снимок реального хоста; функции-пустышки
  // не типизированы против SDK (зонд проверяет только наличие, `typeof`), каждый вызов пишется в `calls` как `surface:<путь>`:
  // зонд, который вызвал такую функцию, нарушает «только чтение, без запусков».
  let hostSdkVersion: string | null = "0.6.255";
  const portFaults = new Map<string, AdapterError>();
  const executableMissing = new Set<string>(options.unlaunchableProviders ?? []);
  type SurfaceNode = { [key: string]: SurfaceNode | (() => void) };
  const surfaceRoot: SurfaceNode = {};
  const isNode = (v: SurfaceNode | (() => void) | undefined): v is SurfaceNode => typeof v === "object";
  /** Каталог-родитель члена по пути; недостающие каталоги создаёт при `create`. */
  const parentOf = (parts: readonly string[], create: boolean): SurfaceNode | null => {
    let node: SurfaceNode = surfaceRoot;
    for (const p of parts.slice(0, -1)) {
      let next = node[p];
      if (next === undefined && create) next = node[p] = {};
      if (!isNode(next)) return null;
      node = next;
    }
    return node;
  };
  const addSurface = (path: string, kind: "fn" | "obj"): void => {
    const parts = path.split(".");
    const node = parentOf(parts, true);
    const last = parts[parts.length - 1] ?? path;
    if (!node) return;
    if (kind === "obj") node[last] ??= {};
    else node[last] = () => void record(`surface:${path}`, undefined);
  };
  for (const p of [
    "sdk.threads.spawn", "sdk.threads.get", "sdk.threads.list", "sdk.threads.events.list", "sdk.threads.timeline", "sdk.threads.count",
    "sdk.threads.getPluginMetadata", "sdk.threads.updatePluginMetadata", "sdk.threads.experimental_listPluginMetadata",
    "sdk.threads.send", "sdk.threads.stop", "sdk.threads.queue.list", "events.on", "experimental_hooks.on",
    "storage.database", "storage.migrate", "storage.experimental_directory", "http.route", "cli.register",
    "agents.registerTool", "agents.configure", "agents.contributeInstructions", "agents.experimental_contributeMcpServers",
    "sdk.providers.list", "sdk.providers.models", "sdk.hosts.list", "sdk.projects.list", "sdk.skills.list", "sdk.skills.getContent",
    "sdk.skills.listFiles", "providers.register",
  ]) addSurface(p, "fn");
  for (const p of ["storage.kv", "rpc", "hosts.experimental_client", "settings", "log", "experimental_serverAccess"]) addSurface(p, "obj");

  const gate = <T>(name: string, value: T): AdapterResult<T> => {
    record(`port:${name}`, undefined);
    const fault = portFaults.get(name);
    return fault ? { ok: false, error: fault } : { ok: true, value };
  };
  const ports = {
    providers: {
      async listProviders() {
        return gate("providers.listProviders", ["claude-code", "codex", "pi", "acp"].map((id) => ({ id, reportedAvailable: true })));
      },
      async listModels(providerId: string) {
        return gate("providers.listModels", providerId === "claude-code" ? ["claude-sonnet-5-5", "claude-opus-5-5"] : ["gpt-x"]);
      },
      async checkExecutablePresent(providerId: string) {
        return gate("providers.checkExecutablePresent", !executableMissing.has(providerId));
      },
    } satisfies ProvidersPort,
    hosts: {
      async listHosts() {
        return gate("hosts.listHosts", [{ id: HOST_ID, name: "fake", osFamily: "linux" as const, connected: true }]);
      },
    } satisfies HostsPort,
    projects: {
      async listProjects() {
        return gate("projects.listProjects", [{ id: "p1", name: "Проект 1" }]);
      },
      async getProject(projectId: string) {
        return gate("projects.getProject", projectId === "p1" ? { id: "p1", name: "Проект 1" } : null);
      },
    } satisfies ProjectsPort,
    skills: {
      async listSkills() {
        return gate("skills.listSkills", [{ id: "s1", name: "Навык 1" }]);
      },
      async listSkillFiles(skillId: string) {
        return gate("skills.listSkillFiles", skillId === "s1" ? { files: ["SKILL.md"], truncated: false } : { files: [], truncated: false });
      },
      async getSkillContent(skillId: string) {
        return gate("skills.getSkillContent", `содержимое ${skillId}`);
      },
    } satisfies SkillsPort,
  };
  const surfaceControls = {
    /** Убирает член поверхности (`agents.experimental_contributeMcpServers`): хост без него. */
    removeSurface(path: string): void {
      const parts = path.split(".");
      const node = parentOf(parts, false);
      if (node) delete node[parts[parts.length - 1] ?? ""];
    },
    /** Член есть, но это не функция (объект на месте функции): зонд обязан считать функцию отсутствующей. */
    setSurfaceNonFunction(path: string): void {
      const parts = path.split(".");
      const node = parentOf(parts, false);
      if (node) node[parts[parts.length - 1] ?? ""] = {};
    },
    /** Хост, у которого чтение члена бросает (геттер). */
    throwOnSurface(path: string): void {
      const parts = path.split(".");
      const node = parentOf(parts, false);
      if (node) Object.defineProperty(node, parts[parts.length - 1] ?? "", { get: () => { throw new Error("S3CR3T-host-detail"); }, configurable: true, enumerable: true });
    },
    setHostSdkVersion: (v: string | null) => void (hostSdkVersion = v),
    setExecutablePresent: (providerId: string, present: boolean) => void (present ? executableMissing.delete(providerId) : executableMissing.add(providerId)),
    failPort: (name: string, error: AdapterError) => void portFaults.set(name, error),
  };
  return {
    sdk, bbEvents, clock, faults, controls: { ...controls, ...surfaceControls }, calls, ports,
    /** Корень `bb` для зонда (B1–B22). */
    bb: surfaceRoot,
    /** Источник версии хост-SDK. В типах SDK 0.6.255 `status.get` версии не несёт (см. отчёт P3C-05). */
    hostVersion: async (): Promise<string | null> => hostSdkVersion,
  };
}

export type FakeBb = ReturnType<typeof createFakeBb>;
