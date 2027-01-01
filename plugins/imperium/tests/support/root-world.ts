// Настоящий корень плагина на двойнике BB с настроенным ключом владельца и посевом под пуск: общий мир сквозных тестов
// приёмки (`composition-acceptance.test.ts`) и окна (`ui-shell/step-app.test.tsx`).
import { acceptToolSchema } from "./tool-schema.ts";
import { createHash } from "node:crypto";
import { expect } from "vitest";
import type { PluginAgentConfigurationContext, BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakeBb, FakeBbConnectionLost, FakeBbHttpError, PLUGIN_ID } from "./fake-bb.ts";
import { createStorageHost, retainForWorker, type StorageHost, type StorageHostOptions } from "./fake-storage-host.ts";
import { journal, seedAssignedTask } from "./launch-world.ts";
import { cliDouble, transportSurfaces } from "./transport-surfaces.ts";
import { publishedRevision, seedProfile, seedRevision } from "./profile-kit.ts";
import { buildProof, KDF, ownerKey, type Env } from "./assurance-kit.ts";
import { createFakeCrypto } from "./fake-crypto.ts";
import { ownerSubject } from "../../src/composition/owner-wiring.ts";
import { imperiumParts } from "../../src/composition/root.ts";
import { startImperium, type OperationsContext } from "../../src/adapters/bb/imperium-start.ts";
import { createHostSql } from "../../src/adapters/bb/storage.ts";
import type { CryptoPort, KdfParams } from "../../src/core/application/assurance/crypto-port.ts";
import { giveOwnerKey } from "./owner-key.ts";
import type { CommandEnvelope } from "../../src/core/application/envelope.ts";
import type { Application } from "../../src/core/application/execute.ts";
import type { SubjectBoundary } from "../../src/core/application/transports/actor-resolution.ts";
import { launchAttestedProviders } from "../../src/core/application/team/team-limits.ts";
import { executorActorId } from "../../src/core/orchestration/assignment/executor-identity.ts";

export const REPORT = "/w/t1/REPORT.md";

/** Проекты BB мира: каждый — папка на host `h1` с обычным репозиторием (T1550: привязка с пустого узла). */
export type BbProjects = readonly { readonly id: string; readonly name: string }[];

function repositories(projects: BbProjects) {
  const listed = projects.map(({ id, name }) => ({ id, name, sources: [{ id: `src-${id}`, type: "local_path", hostId: "h1", path: `/w/${id}`, isDefault: true }] }));
  const facts = { ok: true, objectFormat: "sha1", headCommit: "c".repeat(40), roots: ["1".repeat(40)], incomplete: false, sourceRef: null };
  return {
    sdk: { projects: { list: async () => listed, get: async ({ projectId }: { projectId: string }) => listed.find((one) => one.id === projectId) } },
    /** Каталог моделей узла: по нему окно выбирает модель нового исполнителя. */
    executionOptions: async ({ providerId }: { providerId?: string } = {}) => ({
      providers: [{ id: "claude-code", available: true }], modelLoadError: null,
      models: providerId === "claude-code" ? [{ id: "claude-sonnet-5-5", model: "claude-sonnet-5-5" }] : [],
    }),
    hosts: {
      experimental_client: () => ({
        call: async (method: string) => {
          if (method !== "collectRepoFacts") throw new Error("не подставлено");
          return facts;
        },
      }),
    },
  };
}

/** Отказы хоста, которые тест включает на ходу. */
interface ThreadFaults {
  queueDeleteRefused?: boolean;
  model?: string;
  stopRefused?: boolean;
  /** Сколько следующих остановок хост отклонит временным отказом. */
  stopUnavailable?: number;
  /** Чем кончится следующее сообщение в тред: временный отказ, определённый отказ, доставлено с потерянным ответом. */
  sendOnce?: "unavailable" | "refused" | "reply_lost";
  /** Следующий ответ о треде снят сразу, а отдан, когда тест отпустит: чтение «в пути». */
  holdGet?: Promise<void>;
  /** Тред, чьё чтение хост не отдаёт. */
  unreadable?: string;
  /** Пуск главного треда заявки: BB отказал, тред не создан; либо связь оборвалась и исход неизвестен. */
  mainSpawn?: "refused" | "lost";
  loseExecutorSpawn?: boolean;
  /** Ответ на пуск главного треда ушёл: дальше BB готовит копию. */
  prepared?: (threadId: string) => void;
  /** Следующая остановка ждёт этого: пока она идёт, выдача занята ею. */
  stopGate?: Promise<void>;
  /** Тред, чей агент в ошибке. */
  errored?: string;
  backgroundAgent?: string;
  rateLimit?: { thread: string; resetAt: number };
  /** Тред, чей ход прерван перезапуском BB: последним в его журнале стоит это событие. */
  restarted?: string;
  /** Тред с запросом разрешения, на который не ответили. */
  asking?: string;
  interactions?: (threadId: string) => unknown[];
  resolveInteraction?: (args: unknown) => unknown;
  listInteractions?: (threadId: string) => unknown[] | Promise<unknown[]>;
  readInteraction?: (threadId: string, interactionId: string) => unknown;
  /** Сохранённые запросы хода для проверки канонического приёма сообщений. */
  turnRequests?: (threadId: string, afterSeq: number | undefined) => unknown[];
  /** Последний ответ любого треда: двойник BB не читает события с конца. */
  said?: string;
  /** Тред, чьи метаданные плагина хост не отдаёт: без них не читается и строка списка. */
  unreadableMetadata?: string;
  /** Своё окружение у каждого треда; без него все — в `env1`. */
  environmentOf?: (threadId: string) => string;
}

async function threadGot(fake: ReturnType<typeof createFakeBb>, faults: ThreadFaults, args: Parameters<ReturnType<typeof createFakeBb>["sdk"]["threads"]["get"]>[0]) {
  if (faults.unreadable === args.threadId) throw new FakeBbHttpError(500, "internal", "read failed");
  // Чей вызов раньше, тот и ждёт: помощник `settle` читает тред до того, как тест включил задержку.
  const hold = faults.holdGet;
  delete faults.holdGet;
  const seen = { ...await fake.sdk.threads.get(args), environmentId: faults.environmentOf?.(args.threadId) ?? "env1" };
  if (faults.backgroundAgent === args.threadId) seen.activeBackgroundAgentCount = 1;
  await hold;
  return faults.errored === args.threadId ? { ...seen, status: "error" as const } : seen;
}

async function threadSpawned(fake: ReturnType<typeof createFakeBb>, faults: ThreadFaults, args: Parameters<ReturnType<typeof createFakeBb>["sdk"]["threads"]["spawn"]>[0]) {
  const main = (args.pluginMetadata?.["imperium"] as { kind?: unknown } | undefined)?.kind === "main";
  if (main && faults.mainSpawn === "refused") throw new FakeBbHttpError(502, "dispatch_hook_failed", "refused");
  if (main && faults.mainSpawn === "lost") throw new FakeBbConnectionLost();
  const made = await fake.sdk.threads.spawn(args);
  if (main) faults.prepared?.(made.id);
  if (!main && faults.loseExecutorSpawn) {
    faults.loseExecutorSpawn = false;
    throw new FakeBbConnectionLost();
  }
  return made;
}

async function metadataGot(fake: ReturnType<typeof createFakeBb>, faults: ThreadFaults, args: Parameters<ReturnType<typeof createFakeBb>["sdk"]["threads"]["getPluginMetadata"]>[0]) {
  if (faults.unreadableMetadata === args.threadId) throw new FakeBbHttpError(500, "internal", "metadata failed");
  return fake.sdk.threads.getPluginMetadata(args);
}

const interactionsOf = (faults: ThreadFaults, threadId: string): unknown[] =>
  faults.asking === threadId ? [{ status: "pending", createdAt: 1, payload: { kind: "approval" } }] : [];

function providerEvents(faults: ThreadFaults, threadId: string, types: readonly string[] | undefined) {
  const limit = faults.rateLimit;
  if (limit?.thread === threadId && types?.includes("provider/error")) {
    return [
      { type: "provider/error", data: { errorInfo: { category: "rate-limit" } } },
      { type: "provider/rateLimits/updated", data: { rateLimits: { status: "blocked", windows: [{ status: "blocked", resetsAtMs: limit.resetAt }] } } },
    ];
  }
  return undefined;
}

async function eventsListed(fake: ReturnType<typeof createFakeBb>, faults: ThreadFaults, args: Parameters<ReturnType<typeof createFakeBb>["sdk"]["threads"]["events"]["list"]>[0]) {
  if (faults.restarted === args.threadId && (args.types as readonly string[] | undefined)?.includes("system/thread/interrupted")) {
    return [{ type: "system/thread/interrupted", data: { reason: "host-daemon-restarted" }, createdAt: Date.now() }];
  }
  const provider = providerEvents(faults, args.threadId, args.types);
  if (provider !== undefined) return provider;
  if (faults.turnRequests && args.types?.length === 1 && args.types[0] === "client/turn/requested") {
    return faults.turnRequests(args.threadId, args.afterSeq === undefined ? undefined : Number(args.afterSeq));
  }
  if (args.order !== "desc" || faults.said === undefined) return fake.sdk.threads.events.list(args);
  return [{ type: "item/completed", data: { item: { type: "agentMessage", text: faults.said } } }];
}

/** Событие хоста своим подписчикам, по очереди. */
async function emit(handlers: readonly ((payload: unknown) => unknown)[] | undefined, payload: unknown): Promise<void> {
  for (const handler of handlers ?? []) await handler(payload);
}

/** Что подменить у двойника BB: настоящий хост-вход, проекты, рабочие копии и модели машины. */
export interface WorldOver {
  readonly hosts?: unknown;
  readonly projects?: unknown;
  readonly environments?: unknown;
  readonly executionOptions?: unknown;
  readonly primaryHostId?: string;
  readonly providers?: unknown;
  readonly skills?: unknown;
  readonly plugins?: unknown;
  readonly storage?: StorageHostOptions;
  /** Подменённые части сборки: подставная проверка присутствия владельца. */
  readonly parts?: Partial<typeof imperiumParts>;
}

/** Хост BB, переживающий перезапуск плагина: те же треды и те же отказы. */
type Survivor = { readonly fake: ReturnType<typeof createFakeBb>; readonly faults: ThreadFaults };

/** Области `bb.sdk` мира: треды двойника с отказами теста, остальное — неизменные ответы. */
async function sendGot(fake: ReturnType<typeof createFakeBb>, faults: ThreadFaults, args: Parameters<ReturnType<typeof createFakeBb>["sdk"]["threads"]["send"]>[0]) {
  const fault = faults.sendOnce;
  delete faults.sendOnce;
  if (fault === "refused") throw new FakeBbHttpError(409, "conflict", "thread is busy");
  if (fault === "unavailable") throw new FakeBbHttpError(503, "unavailable", "temporarily unavailable");
  const sent = await fake.sdk.threads.send(args);
  if (fault === "reply_lost") throw new FakeBbHttpError(503, "unavailable", "temporarily unavailable");
  return sent;
}

function sdkDouble(fake: ReturnType<typeof createFakeBb>, faults: ThreadFaults, files: Record<string, string>, primaryHostId?: string) {
  return {
    threads: {
      ...fake.sdk.threads,
      // Узел этого мира — h1, а двойник держит треды на своём: фильтр по узлу спрашивает о них же.
      list: async (args: Parameters<typeof fake.sdk.threads.list>[0]) => fake.sdk.threads.list(args?.hostId === "h1" ? { ...args, hostId: "host_fake" } : args),
      defaultExecutionOptions: async (args: Parameters<typeof fake.sdk.threads.defaultExecutionOptions>[0]) => {
        const options = await fake.sdk.threads.defaultExecutionOptions(args);
        return faults.model === undefined || options === null ? options : { ...options, model: faults.model };
      },
      send: async (args: Parameters<typeof fake.sdk.threads.send>[0]) => sendGot(fake, faults, args),
      stop: async (args: Parameters<typeof fake.sdk.threads.stop>[0]) => {
        const gate = faults.stopGate;
        delete faults.stopGate;
        await gate;
        if (faults.stopRefused === true) throw new FakeBbHttpError(403, "forbidden", "stop refused");
        if ((faults.stopUnavailable ?? 0) > 0) {
          faults.stopUnavailable! -= 1;
          throw new FakeBbHttpError(503, "unavailable", "temporarily unavailable");
        }
        return fake.sdk.threads.stop(args);
      },
      queuedMessages: {
        delete: async (args: Parameters<typeof fake.sdk.threads.queuedMessages.delete>[0]) => {
          if (faults.queueDeleteRefused) throw new FakeBbHttpError(403, "forbidden", "queue delete refused");
          return fake.sdk.threads.queuedMessages.delete(args);
        },
      },
      get: async (args: Parameters<typeof fake.sdk.threads.get>[0]) => threadGot(fake, faults, args),
      spawn: async (args: Parameters<typeof fake.sdk.threads.spawn>[0]) => threadSpawned(fake, faults, args),
      getPluginMetadata: async (args: Parameters<typeof fake.sdk.threads.getPluginMetadata>[0]) => metadataGot(fake, faults, args),
      interactions: {
        list: async ({ threadId }: { threadId: string }) => faults.listInteractions?.(threadId) ?? faults.interactions?.(threadId) ?? interactionsOf(faults, threadId),
        get: async ({ threadId, interactionId }: { threadId: string; interactionId: string }) =>
          faults.readInteraction
            ? faults.readInteraction(threadId, interactionId)
            : faults.interactions?.(threadId).find(row => (row as { id?: string }).id === interactionId),
        resolve: async (args: unknown) => faults.resolveInteraction?.(args),
      },
      events: { ...fake.sdk.threads.events, list: async (args: Parameters<typeof fake.sdk.threads.events.list>[0]) => eventsListed(fake, faults, args) } },
    environments: { get: async () => ({ hostId: "h1", path: "/w/t1" }) },
    files: {
      read: async ({ path }: { path: string }) => {
        const content = files[path];
        if (content === undefined) throw Object.assign(new Error("not found"), { status: 404, code: "ENOENT" });
        const bytes = Buffer.from(content, "utf8");
        return { path, content, contentEncoding: "utf8", sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length };
      },
    },
    system: { config: async () => ({ serverId: "s1", primaryHostId }), version: async () => ({ currentVersion: "0.52.0" }) },
    hosts: {
      list: async () => [{ id: "h1" }], get: async () => ({ id: "h1", os: { version: "15.0" } }),
      pathsExist: async ({ paths }: { paths: string[] }) => ({ existence: Object.fromEntries(paths.map((path) => [path, true])) }),
      providerCliStatus: async () => ({ "claude-code": { installed: true } }),
    },
    providers: { list: async () => [{ id: "claude-code", available: true }], models: async () => ({ models: [{ model: "claude-sonnet-5-5" }], modelLoadError: null }) },
    skills: { list: async () => ({ skills: [] }) },
  };
}

/** `bb.sdk` и host-часть с подменами мира: источник репозиториев, затем названное тестом. */
function surfaces(sdk: ReturnType<typeof sdkDouble>, repo: ReturnType<typeof repositories> | undefined, over: WorldOver) {
  const own = repo === undefined ? sdk : { ...sdk, ...repo.sdk, system: { ...sdk.system, executionOptions: repo.executionOptions } };
  const named = {
    projects: over.projects, environments: over.environments, providers: over.providers, skills: over.skills, plugins: over.plugins,
    system: over.executionOptions === undefined ? undefined : { ...sdk.system, executionOptions: over.executionOptions },
  };
  const hosts = over.hosts ?? repo?.hosts;
  return {
    ...(hosts === undefined ? {} : { hosts }),
    sdk: { ...own, ...Object.fromEntries(Object.entries(named).filter(([, value]) => value !== undefined)) },
  };
}

type Configure = (context: PluginAgentConfigurationContext) => { readonly tools: readonly string[]; readonly instructions?: string };

function createHost(storageHost: StorageHost, files: Record<string, string>, bbProjects?: BbProjects, over: WorldOver = {}, survivor?: Survivor) {
  const fake = survivor?.fake ?? createFakeBb({ clockStart: 100_000 });
  const disposers: (() => void | Promise<void>)[] = [];
  const rpc: Record<string, (input: unknown, context: unknown) => unknown> = {};
  /** Отказы хоста, которые тест включает на ходу: чужая модель треда и отказ в остановке. */
  const faults: ThreadFaults = survivor?.faults ?? {};
  const sdk = sdkDouble(fake, faults, files, over.primaryHostId);
  const heard = new Map<string, ((payload: unknown) => unknown)[]>();
  const subscriptions: (() => void)[] = [];
  const events = {
    on: (name: Parameters<typeof fake.bbEvents.on>[0], handler: Parameters<typeof fake.bbEvents.on>[1]) => {
      heard.set(name, [...(heard.get(name) ?? []), handler as (payload: unknown) => unknown]);
      const off = fake.bbEvents.on(name, handler);
      subscriptions.push(off);
      return off;
    },
  };
  /** Настройка агента, которую зарегистрировал плагин: тест спрашивает её о треде. */
  let configure: Configure | undefined;
  /** Событие конца хода, которого двойник BB не умеет слать сам. */
  const settle = async (threadId: string) => emit(heard.get("experimental_thread.settled"), { thread: await sdk.threads.get({ threadId }), outcome: "completed" });
  /** `thread.idle` в форме SDK: двойник BB шлёт свои события в другой, и плагин их не читает. */
  const idle = async (threadId: string) => emit(heard.get("thread.idle"), { thread: await sdk.threads.get({ threadId }) });
  const created = async (threadId: string) => emit(heard.get("thread.created"), { thread: await sdk.threads.get({ threadId }) });
  const dispatchQueued = async (threadId: string) => {
    await emit(heard.get("message.dispatched"), { entry: fake.controls.dispatchQueued(threadId) });
    fake.controls.activateThread(threadId);
    await emit(heard.get("thread.active"), { thread: await sdk.threads.get({ threadId }) });
  };
  const repo = bbProjects === undefined ? undefined : repositories(bbProjects);
  /** Инструменты исполнителей: тест зовёт их тем же путём, что и тред. */
  const tools = new Map<string, (params: unknown, context: unknown) => Promise<{ content: { text: string }[] }>>();
  const agents = { registerTool: (tool: { name: string; parameters?: unknown; execute: (params: unknown, context: unknown) => Promise<{ content: { text: string }[] }> }) => { acceptToolSchema(tool); tools.set(tool.name, tool.execute); }, configure: (provider: Configure) => void (configure = provider) };
  const callTool = (name: string, params: unknown, threadId: string, projectId?: string) => tools.get(name)!(params,
    { threadId, ...(projectId === undefined ? {} : { projectId }), signal: new AbortController().signal });
  const cli = cliDouble();
  const bb = {
    pluginId: PLUGIN_ID,
    storage: storageHost.storage, settings: { define: () => storageHost.settings },
    log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    ...surfaces(sdk, repo, over), events, onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(), agents,
    rpc: { register: (_contract: unknown, handlers: typeof rpc) => void Object.assign(rpc, handlers) }, cli: cli.api,
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  /** Подписки выгруженного запуска хост снимает: иначе пережившие перезапуск треды будят и его. */
  const detach = () => subscriptions.splice(0).forEach((off) => off());
  return { bb, fake, faults, settle, idle, created, dispatchQueued, detach, storageHost, rpc, callTool, callCli: cli.call, configure: (context: PluginAgentConfigurationContext) => configure!(context), async unload() { for (const hook of disposers.splice(0).reverse()) await hook(); } };
}

const running: ReturnType<typeof createHost>[] = [];
/** Выгрузка всех поднятых миров: зовётся из `afterEach` теста. */
export async function unloadWorlds(): Promise<void> {
  for (const h of running.splice(0)) await h.unload();
}

/** Ключ владельца мира: по умолчанию подставная криптография; окно подписывает настоящей, поэтому называет свою. */
export interface Keys {
  readonly crypto: CryptoPort;
  readonly phrase: string;
  readonly kdf: KdfParams;
}

/**
 * Настоящий корень с настроенным ключом владельца; подписывает команды тест. `installed` — плагин как после установки:
 * настройки никто не трогал, ключ владельца есть только при `ownerKey`.
 */
export async function booted(keys?: Keys, bbProjects?: BbProjects, installed?: { readonly ownerKey: boolean }, over?: WorldOver) {
  const files: Record<string, string> = { [REPORT]: "Готово: отчёт" };
  const storageHost = createStorageHost(over?.storage);
  const first = createHost(storageHost, files, bbProjects, over);
  let boundary: SubjectBoundary | undefined;
  let storage: OperationsContext["storage"] | undefined;
  let application: Application | undefined;
  const probe = {
    section: "probe", operations: (ctx: OperationsContext) => void (storage = ctx.storage),
    transports: (ctx: { application: Application; boundary?: SubjectBoundary }) => ((application = ctx.application), void (boundary = ctx.boundary)),
  };
  await startImperium(first.bb, { ...imperiumParts, participants: [...imperiumParts.participants, probe] });
  const port = createHostSql(storageHost.storage).port;
  let seq = 0;
  const env: Env = {
    st: { port } as Env["st"], uow: storage!.uow, crypto: (keys?.crypto ?? createFakeCrypto()) as Env["crypto"],
    clock: { now: Date.now() }, envMode: "P", seq: 0, newId: () => `own-${++seq}`, keys: new Map(),
  };
  const kdf = keys?.kdf ?? KDF;
  const key = ownerKey(env, keys?.phrase, kdf);
  const nodeId = port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
  const cluster = port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'instance_uuid'")!.value;
  const channel = (bound: SubjectBoundary) => (kind: "rpc" | "tool", context: object = {}) => {
    const issued = bound.evidence(kind, context);
    if (!issued.ok) throw new Error(issued.error.code);
    return issued.evidence;
  };
  if (installed?.ownerKey !== false) {
    giveOwnerKey(env.uow, key.public_key, kdf, env.clock.now);
  }
  await first.unload();

  const run = async (survivor?: Survivor) => {
    const host = createHost(storageHost, files, bbProjects, over, survivor);
    running.push(host);
    const started = await startImperium(host.bb, {
      ...imperiumParts, ...over?.parts, participants: [...(over?.parts?.participants ?? imperiumParts.participants), probe],
      subject: ownerSubject({ crypto: env.crypto, actorIdOf: executorActorId, attestedProviders: launchAttestedProviders }),
    });
    return { host, started };
  };
  let live = await run();
  /** Перезагрузка плагина: та же база, новый запуск — удержание эффектов снова включено. `threads` — BB жив, треды на месте. */
  const reload = async (keep?: "threads") => {
    await live.host.unload();
    if (keep === "threads") live.host.detach();
    live = await run(keep === "threads" ? live.host : undefined);
  };
  const credentialId = () => port.get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL")!.id;
  let commands = 0;
  let nonce = 0;
  const envelope = (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => ({
    command_id: `01930000-0000-7000-8000-${String(++commands).padStart(12, "0")}`, name, scope: { task: "t1", project: "p1", campaign: "c1" },
    payload, issued_at: env.clock.now, correlation_id: "c", ...over,
  });
  /** Подпись владельца под командой: для вызова панели через RPC. */
  const proof = (body: ReturnType<typeof envelope>) => buildProof(env, key, body as unknown as CommandEnvelope, { credentialId: credentialId(), cluster, node: nodeId, nonce: `n-${++nonce}` });
  const signed = (body: ReturnType<typeof envelope>) => channel(boundary!)("rpc", { proof: proof(body) });
  const tool = (threadId: string) => channel(boundary!)("tool", {
    threadId, provider: "claude-code", model: live.host.fake.controls.threadModel(threadId),
  });
  const rev = () => port.get<{ rev: number }>("SELECT rev FROM task WHERE id = 't1'")!.rev;
  const phase = () => port.get<{ phase: string }>("SELECT phase FROM task WHERE id = 't1'")!.phase;
  return { get h() { return live.host; }, get imperium() { return live.started; }, reload, files, port, nodeId, storage: () => storage!, application: () => application!, envelope, proof, signed, tool, rev, phase };
}

export type World = Awaited<ReturnType<typeof booted>>;

export function seed(t: World): void {
  const revision = publishedRevision("pr-live", "prof-live", ["result.report", "task.update", "review.request"], {
    "model.provider_id": "claude-code", "execution.hosts": ["h1"], "knowledge.limits.brief_chars": 20_000,
  });
  seedProfile(t.port, "prof-live");
  seedRevision(t.port, revision);
  const done = t.storage().uow.run((tx) => {
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'web', 1, 1, 'seed')");
    tx.run("INSERT INTO campaign (id, project_id, title, state, contract_rev_id, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'Выгрузка', 'active', 'contract-1', 1, 1, 'seed')");
    tx.run("INSERT INTO requirement (id, campaign_id, code, text, status, contract_rev_id, created_at, updated_at, created_by) VALUES ('rq1', 'c1', 'R-1', 'Выгрузка не теряет строк', 'active', 'contract-1', 1, 1, 'seed')");
    tx.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b1', 'p1', ?, 'bbp1', 'active', 1, 1, 'seed')", [t.nodeId]);
    journal(tx, "ev-bind-b1", "project.bind", [{ type: "project_binding", id: "b1", rev: 1 }]);
    seedAssignedTask(tx, { node: t.nodeId, revision: "pr-live" });
    // Опубликованная ревизия профиля: по ней окно предлагает пары назначения.
    tx.run("UPDATE agent_profile SET current_published_rev = 'pr-live' WHERE id = 'prof-live'");
    for (const [key, value] of [["launch.allowed_projects", ["bbp1"]], ["launch.attested_providers", ["claude-code"]]] as const) {
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key, JSON.stringify(value)]);
    }
  });
  expect(done).toMatchObject({ ok: true });
}
