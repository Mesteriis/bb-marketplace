// Тестовый двойник ХОСТА BB (`bb.sdk.*`, `bb.events`), а не интеграция с BB (P3C-01).
// Объекты уровня SDK типизированы против типов `@get-bb/plugin-sdk` 0.6.255 (те же, что использует адаптер):
// двойник не выдаёт значений и форм, которых нет у хоста. Поведение, подтверждённое зондом T009 (ADR-0004 §3.3),
// не помечено; всё остальное помечено словом ASSUMPTION и ссылкой на живую проверку P3C-07 в той же строке (ADR4:A-1…A-5).
// Не импортируется из src/**: в продуктовую сборку не попадает (tests/support/ports-contract.test.ts).
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { adapterError } from "../../src/core/ports/index.ts";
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
  | "none"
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
  initiator?: "user";
  text?: string;
  model?: string;
  reason?: string;
  message?: string;
}

interface Stored {
  /** Источник ответвления — только у посеянных форков. */
  sourceThreadId?: string;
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
  queued: Array<{ id: string; text: string; createdAt: number; owner?: true; waitingOn?: QueueRow["waitingOn"] }>;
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

/** Всё изменяемое состояние одного двойника; области ниже читают и пишут только его. */
interface State {
  readonly options: FakeBbOptions;
  now: number;
  nextId: number;
  nextQueueId: number;
  loaded: boolean;
  spawnFaults: SpawnFault[];
  dropped: Set<string>;
  duplicated: Set<string>;
  reverseList: boolean;
  afterListPage: (() => void) | null;
  queueSends: boolean;
  lateCreations: Array<() => void>;
  pendingEvents: Array<() => void>;
  readonly threads: Map<string, Stored>;
  handlers: Map<string, Set<HostEventHandler>>;
  readonly calls: Array<{ method: string; args: unknown }>;
  readonly unlaunchable: Set<string>;
  hostSdkVersion: string | null;
  readonly portFaults: Map<string, AdapterError>;
  readonly executableMissing: Set<string>;
}

function createState(options: FakeBbOptions): State {
  return {
    options, now: options.clockStart ?? 0, nextId: 1, nextQueueId: 1, loaded: true, spawnFaults: [], dropped: new Set<string>(),
    duplicated: new Set<string>(), reverseList: false, afterListPage: null, queueSends: false, lateCreations: [], pendingEvents: [],
    threads: new Map<string, Stored>(), handlers: new Map<string, Set<HostEventHandler>>(), calls: [],
    unlaunchable: new Set(options.unlaunchableProviders ?? []), hostSdkVersion: "0.6.255", portFaults: new Map<string, AdapterError>(),
    executableMissing: new Set<string>(options.unlaunchableProviders ?? []),
  };
}

const record = (state: State, method: string, args: unknown) => void state.calls.push({ method, args });

// ── События хоста и хранение тредов. ──

// События: потеря и дубликаты задаются заранее; при выгруженном плагине события теряются без повтора (T009 п.4).
function deliver(state: State, name: FakeEventName, threadId: string): void {
  if (!state.loaded || state.dropped.has(name)) return;
  const times = state.duplicated.has(name) ? 2 : 1;
  for (let i = 0; i < times; i++) for (const h of state.handlers.get(name) ?? []) h({ name, threadId, at: state.now });
}

function addEvent(state: State, s: Stored, event: Omit<StoredEvent, "seq" | "at">): void {
  s.events.push({ ...event, seq: s.events.length + 1, at: state.now });
}

interface CreateArgs {
  projectId: string;
  providerId?: string | undefined;
  model?: string | undefined;
  title?: string | undefined;
  parentThreadId?: string | null | undefined;
  prompt?: string | undefined;
}

function newStored(state: State, args: CreateArgs, origin: string | null, metadata: JsonObject): Stored {
  return {
    id: `thr_fake_${state.nextId++}`,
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
    createdAt: state.now,
    updatedAt: state.now,
    metadata,
    events: [],
    queued: [],
    rejectsLater: state.unlaunchable.has(args.providerId ?? ""),
  };
}

function create(state: State, args: CreateArgs, origin: string | null, metadata: JsonObject): Stored {
  const s = newStored(state, args, origin, metadata);
  state.threads.set(s.id, s);
  addEvent(state, s, { kind: "provisioning" });
  addEvent(state, s, { kind: "requested", via: "spawn", text: args.prompt ?? "", ...(s.model === null ? {} : { model: s.model }) });
  if (state.options.createdEvent === "after-response") state.pendingEvents.push(() => deliver(state, "thread.created", s.id));
  else deliver(state, "thread.created", s.id);
  return s;
}

function mustGet(state: State, id: string): Stored {
  const s = state.threads.get(id);
  // ASSUMPTION (P3C-07, A-3/A-5): удалённый или неизвестный тред даёт HTTP 404 not_found (форма из donor-кода firstmate, запуском не проверена).
  if (!s || s.deletedAt !== null) throw new FakeBbHttpError(404, "not_found", `thread ${id} not found`);
  return s;
}

// ── Формы ответов SDK. ──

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
    sourceThreadId: s.sourceThreadId ?? null,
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
    sourceThreadId: s.sourceThreadId ?? null,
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

const eventBase = (s: Stored, e: StoredEvent) =>
  ({ id: `${s.id}:${e.seq}`, scope: { kind: "thread" as const }, threadId: s.id, seq: e.seq, createdAt: e.at });

function toRequestedRow(s: Stored, e: StoredEvent): EventRow {
  const base = eventBase(s, e);
  return {
    ...base,
    type: "client/turn/requested",
    data: {
      direction: "outbound",
      initiator: e.initiator ?? "agent",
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

function toEventRow(s: Stored, e: StoredEvent): EventRow {
  const base = eventBase(s, e);
  if (e.kind === "provisioning") {
    return { ...base, type: "system/thread-provisioning", data: { entries: [], status: "completed", environmentId: "env_fake", provisioningId: `prov_${s.id}` } };
  }
  if (e.kind === "rejected") {
    return { ...base, type: "client/turn/rejected", data: { reason: e.reason ?? "", message: e.message ?? "", requestId: `req_${s.id}` } };
  }
  return toRequestedRow(s, e);
}

function toQueueRow(s: Stored, q: Stored["queued"][number]): QueueRow {
  return {
    content: [{ type: "text", text: q.text, mentions: [] }],
    createdAt: q.createdAt,
    editable: true,
    failureReason: null,
    groupWithNext: false,
    id: q.id,
    initiator: q.owner ? "user" : "agent",
    model: s.model ?? "",
    origin: q.owner ? "app" : "plugin",
    originPluginId: q.owner ? null : PLUGIN_ID,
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
    waitingOn: q.waitingOn ?? null,
  };
}

type ListFilter = Parameters<Threads["list"]>[0];

/** Фильтры `list`. ASSUMPTION (P3C-07, A-3): удалённые не отдаются; скрытые — только с includeHidden; архивные остаются (T009 evidence 22). */
const LIST_FILTERS: ReadonlyArray<(s: Stored, f: ListFilter) => boolean> = [
  (s) => s.deletedAt === null,
  (s, f) => s.visibility !== "hidden" || Boolean(f.includeHidden),
  (s, f) => f.projectId === undefined || s.projectId === f.projectId,
  (_s, f) => f.hostId === undefined || f.hostId === HOST_ID,
  (s, f) => f.originPluginId === undefined || s.originPluginId === f.originPluginId,
  (s, f) => f.parentThreadId === undefined || s.parentThreadId === f.parentThreadId,
  (_s, f) => f.sourceThreadId === undefined, // ASSUMPTION (P3C-07): двойник не создаёт форки; sourceThreadId всегда null (P3C-07, A-3).
  (s, f) => f.archived === undefined || (s.archivedAt !== null) === f.archived,
  (s, f) => !f.threadIds || f.threadIds.includes(s.id),
];

const matches = (s: Stored, f: ListFilter): boolean => LIST_FILTERS.every((passes) => passes(s, f));

// ── Область `sdk.threads`. ──

function requireSpawnInput(args: SpawnArgs): void {
  if (args.environment === undefined) throw new FakeBbHttpError(400, "invalid_request", "environment is required");
  if (args.prompt === undefined && args.input === undefined) throw new FakeBbHttpError(400, "invalid_request", "prompt or input is required");
}

/** Тред создан и тут же удалён, в ту же миллисекунду; метаданные не сохраняются (T009 п.3). */
function hookFailed(state: State, base: CreateArgs): never {
  const phantom = create(state, base, PLUGIN_ID, {});
  phantom.deletedAt = state.now;
  deliver(state, "thread.deleted", phantom.id);
  throw new FakeBbHttpError(502, "dispatch_hook_failed", "message.dispatch hook returned an invalid decision");
}

async function spawnThread(state: State, args: SpawnArgs): Promise<ThreadResponse> {
  record(state, "threads.spawn", args);
  requireSpawnInput(args);
  const fault = state.spawnFaults.shift();
  const pm = args.pluginMetadata ?? {};
  const base: CreateArgs = {
    projectId: args.projectId, providerId: args.providerId, model: args.model, title: args.title,
    parentThreadId: args.parentThreadId, prompt: args.prompt,
  };
  if (fault === "hang") return neverUntilAbort(undefined);
  if (fault === "hang-create-later") {
    state.lateCreations.push(() => void create(state, base, PLUGIN_ID, pm));
    return neverUntilAbort(undefined);
  }
  if (fault === "hook-failed") return hookFailed(state, base);
  // originPluginId ставит сервер (T009 п.2).
  const s = create(state, base, PLUGIN_ID, pm);
  if (fault === "lose-response") throw new FakeBbConnectionLost();
  if (fault === "hang-after-create") return neverUntilAbort(undefined);
  return toResponse(s);
}

async function listThreads(state: State, args: ListFilter): Promise<ListRow[]> {
  record(state, "threads.list", args);
  // ASSUMPTION (P3C-07, A-3): предел `threadIds` ≤ 200 (из текста SDK) отказывается как 400 invalid_request.
  if (args.threadIds && args.threadIds.length > 200) throw new FakeBbHttpError(400, "invalid_request", "threadIds: at most 200");
  let all = [...state.threads.values()].filter((s) => matches(s, args));
  // ASSUMPTION (P3C-07, A-3): порядок контрактом не обещан; по умолчанию — порядок вставки, `reorderList` разворачивает.
  if (state.reverseList) all = all.reverse();
  // ASSUMPTION (P3C-07, A-3): страница хоста — не больше 50 (ADR-0004 §2а.2).
  const limit = Math.min(args.limit, PAGE_SIZE);
  const offset = args.offset ?? 0;
  const page = all.slice(offset, offset + limit).map(toListRow);
  const hook = state.afterListPage;
  state.afterListPage = null;
  hook?.();
  return page;
}

async function sendToThread(state: State, args: Parameters<Threads["send"]>[0]): Promise<SendResult> {
  record(state, "threads.send", args);
  const s = mustGet(state, args.threadId);
  const text = args.input.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  // ASSUMPTION (P3C-07, A-5): `send` на живом агенте не проверялся; формы ответа — из типов SDK (ThreadSendResult), момент и выбор sent/queued — условные.
  if (state.queueSends) {
    const q = { id: `q_fake_${state.nextQueueId++}`, text, createdAt: state.now };
    s.queued.push(q);
    return { ok: true, delivery: "queued", queuedMessage: toQueueRow(s, q) };
  }
  addEvent(state, s, { kind: "requested", text });
  return { ok: true, delivery: "sent", messageSequence: s.events.length };
}

/** ASSUMPTION (P3C-07, A-5): `stop` отвечает `stopping` сразу; подтверждение (idle) — через controls.confirmStop. */
async function stopThread(state: State, args: Parameters<Threads["stop"]>[0]): Promise<Awaited<ReturnType<Threads["stop"]>>> {
  record(state, "threads.stop", args);
  const s = mustGet(state, args.threadId);
  s.status = "stopping";
  s.updatedAt = state.now;
  // ASSUMPTION (P3C-07, A-5): поле progress ответа stop при status=stopping — "in-progress"; зондом не наблюдалось.
  return { ok: true, progress: "in-progress", status: "stopping" };
}

/** Пометить архивным и объявить: общее у `sdk.threads.archive` и управления хостом. */
function markArchived(state: State, s: Stored): void {
  s.archivedAt = state.now;
  s.updatedAt = state.now;
  deliver(state, "thread.archived", s.id);
}

function archiveCascade(state: State, root: Stored): Stored[] {
  const visited = new Map([[root.id, root]]);
  const frontier = [root];
  for (const owner of frontier) {
    for (const thread of state.threads.values()) {
      if (thread.lifecycleOwnerThreadId !== owner.id || thread.deletedAt !== null || visited.has(thread.id)) continue;
      visited.set(thread.id, thread);
      frontier.push(thread);
    }
  }
  return frontier.filter((thread) => thread.archivedAt === null);
}

async function archiveFromSdk(state: State, args: Parameters<Threads["archive"]>[0]): Promise<Awaited<ReturnType<Threads["archive"]>>> {
  record(state, "threads.archive", args);
  const s = mustGet(state, args.threadId);
  const cascade = archiveCascade(state, s);
  for (const thread of cascade) markArchived(state, thread);
  return { ok: true, archivedThreadIds: cascade.map((thread) => thread.id) };
}

const wantedEvent = (e: StoredEvent, after: number, types: readonly string[] | undefined): boolean =>
  e.seq > after && (types === undefined || types.some((t) => t === eventType(e)));

const eventPage = (s: Stored, after: number, types: readonly string[] | undefined, limit: number): EventRow[] =>
  s.events.filter((e) => wantedEvent(e, after, types)).slice(0, limit).map((e) => toEventRow(s, e));

async function listEvents(state: State, args: Parameters<Threads["events"]["list"]>[0]): Promise<EventRow[]> {
  record(state, "threads.events.list", args);
  const s = mustGet(state, args.threadId);
  const limit = Number(args.limit ?? EVENTS_PAGE_SIZE);
  // Страница ≤ 100, больше — отказ (текст SDK, ThreadEventsListArgs); форма отказа — ASSUMPTION (P3C-07).
  if (limit < 1 || limit > EVENTS_PAGE_SIZE) throw new FakeBbHttpError(400, "invalid_request", "limit: 1 to 100");
  // ASSUMPTION (P3C-07, A-3): order/beforeSeq двойник не моделирует и отказывает (HTTP 501), чтобы адаптер не прошёл тест на неподдержанном аргументе.
  if (args.order === "desc" || args.beforeSeq !== undefined) throw new FakeBbHttpError(501, "not_implemented", "order/beforeSeq are not modelled");
  return eventPage(s, Number(args.afterSeq ?? 0), args.types, limit);
}

async function listQueue(state: State, args?: Parameters<Threads["queue"]["list"]>[0]): Promise<QueueRow[]> {
  record(state, "threads.queue.list", args);
  // Без threadId SDK отдаёт все ожидающие строки рабочего пространства (текст ThreadQueueArea); удалённые треды не учитываются.
  const wanted = args?.threadId === undefined ? [...state.threads.values()].filter((t) => t.deletedAt === null) : [mustGet(state, args.threadId)];
  return wanted.flatMap((s) => s.queued.map((q) => toQueueRow(s, q)));
}

async function executionOptions(state: State, args: Parameters<Threads["defaultExecutionOptions"]>[0]): Promise<Awaited<ReturnType<Threads["defaultExecutionOptions"]>>> {
  record(state, "threads.defaultExecutionOptions", args);
  const s = mustGet(state, args.threadId);
  if (s.model === null) return null;
  return { model: s.model, permissionMode: "auto", reasoningLevel: "medium", serviceTier: "default", source: "client/turn/requested" };
}

async function getThread(state: State, args: Parameters<Threads["get"]>[0]): Promise<ThreadResponse> {
  record(state, "threads.get", args);
  return toResponse(mustGet(state, args.threadId));
}

async function getMetadata(state: State, args: Parameters<Threads["getPluginMetadata"]>[0]): Promise<JsonObject> {
  record(state, "threads.getPluginMetadata", args);
  // ASSUMPTION (P3C-07, A-2): у треда без метаданных или несуществующего хост отдаёт пустой объект (тип SDK не допускает null).
  return state.threads.get(args.threadId)?.metadata ?? {};
}

function createThreadsArea(state: State) {
  return {
    spawn: (args: SpawnArgs) => spawnThread(state, args),
    get: (args: Parameters<Threads["get"]>[0]) => getThread(state, args),
    list: (args: ListFilter) => listThreads(state, args),
    getPluginMetadata: (args: Parameters<Threads["getPluginMetadata"]>[0]) => getMetadata(state, args),
    send: (args: Parameters<Threads["send"]>[0]) => sendToThread(state, args),
    /** ASSUMPTION (P3C-07, A-5): `stop` отвечает `stopping` сразу; подтверждение (idle) — через controls.confirmStop. */
    stop: (args: Parameters<Threads["stop"]>[0]) => stopThread(state, args),
    experimental_listCascade: async (args: Parameters<Threads["experimental_listCascade"]>[0]) => ({
      threads: args.threadIds.flatMap((id) => {
        const root = state.threads.get(id);
        return root === undefined || root.deletedAt !== null ? []
          : [{ threadId: id, cascadeThreadIds: archiveCascade(state, root).map((thread) => thread.id) }];
      }),
    }),
    archive: (args: Parameters<Threads["archive"]>[0]) => archiveFromSdk(state, args),
    unarchive: async ({ threadId }: Parameters<Threads["unarchive"]>[0]) => {
      const row = mustGet(state, threadId);
      row.archivedAt = null;
      deliver(state, "thread.unarchived", threadId);
      return { ok: true as const, progress: "complete" as const };
    },
    events: {
      list: (args: Parameters<Threads["events"]["list"]>[0]) => listEvents(state, args),
    },
    queue: {
      list: (args?: Parameters<Threads["queue"]["list"]>[0]) => listQueue(state, args),
    },
    queuedMessages: {
      async delete({ threadId, queuedMessageId }: Parameters<Threads["queuedMessages"]["delete"]>[0]) {
        record(state, "threads.queuedMessages.delete", { threadId, queuedMessageId });
        const thread = mustGet(state, threadId);
        thread.queued = thread.queued.filter((entry) => entry.id !== queuedMessageId);
        return { ok: true, progress: "complete" };
      },
    } satisfies Pick<Threads["queuedMessages"], "delete">,
    /** Модель исполнения читается отсюда и из события `client/turn/requested` (ADR4:A-1, T009 п.2). */
    defaultExecutionOptions: (args: Parameters<Threads["defaultExecutionOptions"]>[0]) => executionOptions(state, args),
  } satisfies Pick<Threads, "spawn" | "get" | "list" | "getPluginMetadata" | "send" | "stop" | "archive" | "unarchive" | "defaultExecutionOptions" | "experimental_listCascade"> & {
    events: Pick<Threads["events"], "list">;
    queue: Pick<Threads["queue"], "list">;
    queuedMessages: Pick<Threads["queuedMessages"], "delete">;
  };
}

// ── Области `sdk.providers` и `bb.events`. ──

function createProvidersArea(state: State) {
  return {
    /** `available:true` и у провайдеров, чей запуск падает (T009 п.6). Список условный. */
    async list(): Promise<Array<{ id: string; available: boolean }>> {
      record(state, "providers.list", undefined);
      return ["claude-code", "codex", "pi", "acp"].map((id) => ({ id, available: true }));
    },
    // ASSUMPTION (P3C-07, P3C-05): состав и форма providers.list/models условные, не типизированы против SDK; ProvidersPort расширяет P3C-05.
    async models(providerId: string): Promise<string[]> {
      record(state, "providers.models", providerId);
      return providerId === "claude-code" ? ["claude-sonnet-5-5", "claude-opus-5-5"] : ["gpt-x"];
    },
  };
}

function createEventsArea(state: State) {
  return {
    on(name: FakeEventName, handler: HostEventHandler): () => void {
      const set = state.handlers.get(name) ?? new Set();
      set.add(handler);
      state.handlers.set(name, set);
      return () => void set.delete(handler);
    },
  };
}

// ── Часы, отказы и управление хостом. ──

function createClock(state: State): ClockPort & { advance(ms: number): void; set(ms: number): void } {
  return {
    now: () => state.now,
    advance: (ms) => void (state.now += ms),
    set: (ms) => void (state.now = ms),
  };
}

function createFaults(state: State) {
  return {
    /** Один вызов `spawn`; очередь. */
    nextSpawn(kind: SpawnFault): void {
      state.spawnFaults.push(kind);
    },
    dropEvents(names: readonly FakeEventName[]): void {
      state.dropped = new Set(names);
    },
    duplicateEvents(names: readonly FakeEventName[]): void {
      state.duplicated = new Set(names);
    },
    /** Порядок `list` меняется на обратный (контрактом порядок не обещан, ADR-0005 §2 п.1). */
    reorderList(on: boolean): void {
      state.reverseList = on;
    },
    /** После ближайшего вызова `list` выполняется `mutate` (вставка/удаление между страницами). */
    mutateBetweenPages(mutate: () => void): void {
      state.afterListPage = mutate;
    },
    /** `send` ставит сообщение в очередь вместо немедленной отправки. */
    queueSends(on: boolean): void {
      state.queueSends = on;
    },
  };
}

/** Выгрузка плагина: подписки (память плагина) и несостоявшиеся события теряются; треды живут (T009, таблица reload). */
function unload(state: State): void {
  state.loaded = false;
  state.handlers = new Map();
  state.pendingEvents = [];
}

function runAll(queued: ReadonlyArray<() => void>): void {
  for (const f of queued) f();
}

function flushPending(state: State): void {
  const run = state.pendingEvents;
  state.pendingEvents = [];
  runAll(run);
}

function completeLate(state: State): void {
  const run = state.lateCreations;
  state.lateCreations = [];
  runAll(run);
}

function rejectTurn(state: State, s: Stored): void {
  s.status = "error";
  s.updatedAt = state.now;
  s.failedTurn = { inputAccepted: false, retryQueued: false, turnRequestId: `req_${s.id}` };
  addEvent(state, s, { kind: "rejected", reason: "command_failed", message: "bb could not find the Claude Code CLI" });
  deliver(state, "thread.failed", s.id);
}

function settleTurns(state: State): void {
  for (const s of state.threads.values()) if (s.rejectsLater && s.status !== "error") rejectTurn(state, s);
}

/** Смена статуса треда с событием хоста. */
function moveThread(state: State, id: string, status: "active" | "idle", event: FakeEventName): void {
  const s = mustGet(state, id);
  s.status = status;
  s.updatedAt = state.now;
  deliver(state, event, id);
}

function deleteThread(state: State, id: string): void {
  const s = mustGet(state, id);
  s.deletedAt = state.now;
  deliver(state, "thread.deleted", id);
}

/** Чужой тред без метаданных Империума. */
function seedForeignThread(state: State, input: { projectId: string; originPluginId: string | null; parentThreadId?: string; sourceThreadId?: string; providerId?: string; lifecycleOwnerThreadId?: string }): string {
  const made = create(state, { projectId: input.projectId, providerId: input.providerId ?? "codex", model: "gpt-x", parentThreadId: input.parentThreadId ?? null }, input.originPluginId, {});
  // Ответвление: сам двойник форков не создаёт, источник называет посев.
  if (input.sourceThreadId !== undefined) made.sourceThreadId = input.sourceThreadId;
  if (input.lifecycleOwnerThreadId !== undefined) made.lifecycleOwnerThreadId = input.lifecycleOwnerThreadId;
  return made.id;
}

function createControls(state: State) {
  return {
    /** Выгрузка плагина: подписки (память плагина) и несостоявшиеся события теряются; треды живут (T009, таблица reload). */
    unloadPlugin: (): void => unload(state),
    loadPlugin: () => void (state.loaded = true),
    /** Доставляет события, отложенные переключателем `createdEvent: "after-response"`. */
    flushPendingEvents: (): void => flushPending(state),
    /** Создаёт треды, чей `spawn` завис и был отменён (ADR-0004 §2а.6 п.4). */
    completeLateCreations: (): void => completeLate(state),
    /** Отклоняет ход у тредов недоступных провайдеров: событие `client/turn/rejected` с причиной (T009 п.6). */
    settleTurns: (): void => settleTurns(state),
    /** Тред становится активным (для проверок сверки). */
    // ASSUMPTION (P3C-07, A-4/A-5): события thread.active и thread.idle зондом T009 не наблюдались (§3.3 п.10); момент и порядок условные.
    activateThread: (id: string): void => moveThread(state, id, "active", "thread.active"),
    /**
     * BB приготовил копию и начинает первый ход. Тред, остановленный до этого, хода не начинает (server 0.52: остановка
     * из `starting` отменяет подготовку) — `false`, агент не работал.
     */
    beginTurn: (id: string): boolean => {
      if (mustGet(state, id).status !== "starting") return false;
      moveThread(state, id, "active", "thread.active");
      return true;
    },
    // ASSUMPTION (P3C-07, A-5): подтверждение остановки приходит событием thread.idle; зондом не наблюдалось (§3.3 п.10).
    confirmStop: (id: string): void => moveThread(state, id, "idle", "thread.idle"),
    archiveThread: (id: string): void => markArchived(state, mustGet(state, id)),
    writeAsOwner: (id: string): void => addEvent(state, mustGet(state, id), { kind: "requested", via: "tell", initiator: "user", text: "Уточнение владельца" }),
    /** Владелец вернул тред из архива. */
    unarchiveThread: (id: string): void => {
      mustGet(state, id).archivedAt = null;
      deliver(state, "thread.unarchived", id);
    },
    hideThread: (id: string) => void (mustGet(state, id).visibility = "hidden"),
    /** Чужой тред без метаданных Империума. */
    seedForeignThread: (input: { projectId: string; originPluginId: string | null; parentThreadId?: string; sourceThreadId?: string; providerId?: string; lifecycleOwnerThreadId?: string }): string =>
      seedForeignThread(state, input),
    /** Метаданные Империума, записанные «вручную» (подделка, зеркало, мусор). */
    setPluginMetadata: (id: string, metadata: JsonObject): void => void (mustGet(state, id).metadata = metadata),
    threadModel: (id: string): string | null | undefined => state.threads.get(id)?.model,
    deleteThread: (id: string): void => deleteThread(state, id),
    /** Плагин Pepel держит сообщение: тред простаивает, ход ждёт места в очереди BB. */
    holdThread: (id: string): void => {
      const s = mustGet(state, id);
      s.status = "idle";
      s.queued.push({ id: `q_fake_${state.nextQueueId++}`, text: "ждёт", createdAt: state.now, waitingOn: { kind: "plugin", pluginId: "makosh-pepel", reason: "N of N subthreads running" } });
    },
    queueAsOwner: (id: string, text: string): void => {
      mustGet(state, id).queued.push({ id: `q_fake_${state.nextQueueId++}`, text, createdAt: state.now, owner: true });
    },
    dispatchQueued: (id: string): QueueRow => {
      const thread = mustGet(state, id);
      return toQueueRow(thread, thread.queued.shift()!);
    },
    /** Место освободилось: очередь пуста, ход идёт. */
    releaseThread: (id: string): void => {
      mustGet(state, id).queued = [];
      moveThread(state, id, "active", "thread.active");
    },
    sentMessages: (id: string): readonly string[] =>
      mustGet(state, id).events.filter((e) => e.kind === "requested").map((e) => e.text ?? "").slice(1),
  };
}

// ── P3C-05: поверхность бэкенда `bb` для зонда и фейки портов ProvidersPort/HostsPort/ProjectsPort/SkillsPort (C-PORTS-1 1.3). ──
// ASSUMPTION (P3C-07, ADR4:P-1): состав членов `bb.*` ниже — перечень B1–B22 ADR-0004 §3, а не снимок реального хоста; функции-пустышки
// не типизированы против SDK (зонд проверяет только наличие, `typeof`), каждый вызов пишется в `calls` как `surface:<путь>`:
// зонд, который вызвал такую функцию, нарушает «только чтение, без запусков».
type SurfaceNode = { [key: string]: SurfaceNode | (() => void) };
const isNode = (v: SurfaceNode | (() => void) | undefined): v is SurfaceNode => typeof v === "object";

const SURFACE_FUNCTIONS = [
  "sdk.threads.spawn", "sdk.threads.get", "sdk.threads.list", "sdk.threads.events.list", "sdk.threads.timeline", "sdk.threads.count",
  "sdk.threads.getPluginMetadata", "sdk.threads.updatePluginMetadata", "sdk.threads.experimental_listPluginMetadata",
  "sdk.threads.send", "sdk.threads.stop", "sdk.threads.queue.list", "events.on", "experimental_hooks.on",
  "storage.database", "storage.migrate", "storage.experimental_directory", "http.route", "cli.register",
  "agents.registerTool", "agents.configure", "agents.contributeInstructions", "agents.experimental_contributeMcpServers",
  "sdk.providers.list", "sdk.providers.models", "sdk.hosts.list", "sdk.projects.list", "sdk.skills.list", "sdk.skills.getContent",
  "sdk.skills.listFiles", "providers.register",
];
const SURFACE_OBJECTS = ["storage.kv", "rpc", "hosts.experimental_client", "settings", "log", "experimental_serverAccess"];

/** Каталог-родитель члена по пути; недостающие каталоги создаёт при `create`. */
function parentOf(root: SurfaceNode, parts: readonly string[], create: boolean): SurfaceNode | null {
  let node: SurfaceNode = root;
  for (const p of parts.slice(0, -1)) {
    let next = node[p];
    if (next === undefined && create) next = node[p] = {};
    if (!isNode(next)) return null;
    node = next;
  }
  return node;
}

function addSurface(state: State, root: SurfaceNode, path: string, kind: "fn" | "obj"): void {
  const parts = path.split(".");
  const node = parentOf(root, parts, true);
  const last = parts[parts.length - 1] ?? path;
  if (!node) return;
  if (kind === "obj") node[last] ??= {};
  else node[last] = () => void record(state, `surface:${path}`, undefined);
}

/** Родитель и имя члена по пути; недостающие каталоги не создаются. */
function member(root: SurfaceNode, path: string): { readonly node: SurfaceNode | null; readonly name: string } {
  const parts = path.split(".");
  return { node: parentOf(root, parts, false), name: parts[parts.length - 1] ?? "" };
}

/** Убирает член поверхности (`agents.experimental_contributeMcpServers`): хост без него. */
function removeSurface(root: SurfaceNode, path: string): void {
  const { node, name } = member(root, path);
  if (node) delete node[name];
}

/** Член есть, но это не функция (объект на месте функции): зонд обязан считать функцию отсутствующей. */
function setSurfaceNonFunction(root: SurfaceNode, path: string): void {
  const { node, name } = member(root, path);
  if (node) node[name] = {};
}

/** Хост, у которого чтение члена бросает (геттер). */
function throwOnSurface(root: SurfaceNode, path: string): void {
  const { node, name } = member(root, path);
  if (node) Object.defineProperty(node, name, { get: () => { throw new Error("S3CR3T-host-detail"); }, configurable: true, enumerable: true });
}

function createSurface(state: State) {
  const root: SurfaceNode = {};
  for (const p of SURFACE_FUNCTIONS) addSurface(state, root, p, "fn");
  for (const p of SURFACE_OBJECTS) addSurface(state, root, p, "obj");
  const controls = {
    removeSurface: (path: string): void => removeSurface(root, path),
    setSurfaceNonFunction: (path: string): void => setSurfaceNonFunction(root, path),
    throwOnSurface: (path: string): void => throwOnSurface(root, path),
    setHostSdkVersion: (v: string | null) => void (state.hostSdkVersion = v),
    setExecutablePresent: (providerId: string, present: boolean) => void (present ? state.executableMissing.delete(providerId) : state.executableMissing.add(providerId)),
    failPort: (name: string, error: AdapterError) => void state.portFaults.set(name, error),
  };
  return { root, controls };
}

// ── Порты. ──

function gate<T>(state: State, name: string, value: T): AdapterResult<T> {
  record(state, `port:${name}`, undefined);
  const fault = state.portFaults.get(name);
  return fault ? { ok: false, error: fault } : { ok: true, value };
}

function createProvidersPort(state: State) {
  return {
    async listProviders() {
      return gate(state, "providers.listProviders", ["claude-code", "codex", "pi", "acp"].map((id) => ({ id, reportedAvailable: true })));
    },
    async listModels(providerId: string) {
      return gate(state, "providers.listModels", providerId === "claude-code" ? ["claude-sonnet-5-5", "claude-opus-5-5"] : ["gpt-x"]);
    },
    async checkExecutablePresent(providerId: string) {
      return gate(state, "providers.checkExecutablePresent", !state.executableMissing.has(providerId));
    },
  } satisfies ProvidersPort;
}

function createHostsPort(state: State) {
  return {
    async listHosts() {
      return gate(state, "hosts.listHosts", [{ id: HOST_ID, name: "fake", osFamily: "linux" as const, connected: true }]);
    },
  } satisfies HostsPort;
}

function createProjectsPort(state: State) {
  return {
    async listProjects() {
      return gate(state, "projects.listProjects", [{ id: "p1", name: "Проект 1" }]);
    },
    async getProject(projectId: string) {
      return gate(state, "projects.getProject", projectId === "p1" ? { id: "p1", name: "Проект 1" } : null);
    },
  } satisfies ProjectsPort;
}

/** Список файлов навыка двойника: у `s1` один файл. */
const skillFileList = (skillId: string): readonly string[] => (skillId === "s1" ? ["SKILL.md"] : []);

/** Канонический путь, как у адаптера: без пустых, `.` и `..` сегментов, абсолютного пути, `\`, NUL и буквы диска. */
function canonicalSkillPath(path: string): boolean {
  if (path.length === 0 || path.startsWith("/") || /^[A-Za-z]:/.test(path) || /[\\\u0000]/.test(path)) return false;
  return path.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function createSkillsPort(state: State) {
  return {
    async listSkills() {
      return gate(state, "skills.listSkills", [{ id: "s1", name: "Навык 1" }]);
    },
    async listSkillFiles(skillId: string) {
      return gate(state, "skills.listSkillFiles", skillId === "s1" ? { files: ["SKILL.md"], truncated: false } : { files: [], truncated: false });
    },
    async getSkillContent(skillId: string) {
      return gate(state, "skills.getSkillContent", `содержимое ${skillId}`);
    },
    async getSkillFileContent(skillId: string, path: string) {
      // Отказы как у хоста (T1314): путь не канонический или не из списка файлов навыка — AdapterRejected без содержимого.
      if (!canonicalSkillPath(path) || !skillFileList(skillId).includes(path)) {
        record(state, "port:skills.getSkillFileContent", undefined);
        return { ok: false as const, error: adapterError("AdapterRejected", "invalid request: path", { beforeCreation: true, reason: "invalid_request" }) };
      }
      return gate(state, "skills.getSkillFileContent", { content: `содержимое ${skillId}:${path}`, truncated: false });
    },
  } satisfies SkillsPort;
}

const createPorts = (state: State) => ({
  providers: createProvidersPort(state),
  hosts: createHostsPort(state),
  projects: createProjectsPort(state),
  skills: createSkillsPort(state),
});

export function createFakeBb(options: FakeBbOptions = {}) {
  const state = createState(options);
  const surface = createSurface(state);
  return {
    sdk: { threads: createThreadsArea(state), providers: createProvidersArea(state) },
    bbEvents: createEventsArea(state), clock: createClock(state), faults: createFaults(state),
    controls: { ...createControls(state), ...surface.controls }, calls: state.calls, ports: createPorts(state),
    /** Корень `bb` для зонда (B1–B22). */
    bb: surface.root,
    /** Источник версии хост-SDK. В типах SDK 0.6.255 `status.get` версии не несёт (см. отчёт P3C-05). */
    hostVersion: async (): Promise<string | null> => state.hostSdkVersion,
  };
}

export type FakeBb = ReturnType<typeof createFakeBb>;
