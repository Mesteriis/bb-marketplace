// P3C-06: двойник SDK для транспортов. RPC проверяет вход и выход по схемам контракта, как хост; инструменты разбирают
// аргументы своей схемой. Хранилище переживает перезагрузки, хуки `onDispose` — на каждый запуск свои (LIFO, по одному).
import { cliDouble } from "./transport-surfaces.ts";
import { acceptToolSchema } from "./tool-schema.ts";
import type { BbPluginApi, PluginAgentConfigurationContext, StandardSchemaV1 } from "@get-bb/plugin-sdk";
import type { RepoFactsBb } from "../../src/adapters/bb/projects-repo-facts.ts";
import { createFakeBb } from "./fake-bb.ts";
import { createStorageHost, retainForWorker, type StorageHost } from "./fake-storage-host.ts";

interface Method {
  readonly input: StandardSchemaV1;
  readonly output: StandardSchemaV1;
}
type Handler = (input: unknown, context: unknown) => unknown;
export interface RegisteredTool {
  readonly name: string;
  readonly description: string;
  /** Схема zod — хост разбирает аргументы сам; объект JSON Schema — отдаёт их как есть. */
  readonly parameters: { readonly parse?: (input: unknown) => unknown };
  readonly execute: (params: unknown, context: { threadId: string; projectId: string; signal: AbortSignal }) => unknown;
}
export interface SeenThread {
  /** Плагин, создавший тред: хост ставит при создании и не меняет. */
  readonly pluginId: string | null;
  readonly projectId: string;
  readonly pluginMetadata: PluginAgentConfigurationContext["pluginMetadata"];
  readonly parentThreadId: string | null;
  readonly sourceThreadId: string | null;
}
export type Configuration = { readonly tools: readonly string[]; readonly skills: readonly string[]; readonly instructions?: string };

async function checked(schema: StandardSchemaV1, value: unknown, side: string): Promise<unknown> {
  const result = await schema["~standard"].validate(value);
  if (result.issues !== undefined) throw new Error(`invalid ${side}: ${result.issues.map((issue) => issue.message).join("; ")}`);
  return result.value;
}

/** RPC хоста: одно имя — одна регистрация; вызов проверяет вход и выход по схемам и сериализует строгим JSON. */
function rpcDouble() {
  const methods = new Map<string, { readonly method: Method; readonly handler: Handler }>();
  return {
    names: (): string[] => [...methods.keys()].sort(),
    api: {
      register: (contract: Record<string, Method>, handlers: Record<string, Handler>) => {
        if (Object.keys(contract).sort().join() !== Object.keys(handlers).sort().join()) throw new Error("rpc contract and handlers differ");
        for (const name of Object.keys(contract)) {
          if (methods.has(name)) throw new Error(`rpc method "${name}" is already registered`);
          methods.set(name, { method: contract[name]!, handler: handlers[name]! });
        }
      },
    },
    /** `caller` — кто зовёт: панель и CLI пользователя (`client`) либо другой плагин; `null` — хост его не передал. */
    async call(
      name: string, input: unknown, caller: { kind: string; pluginId?: string } | null = { kind: "client" },
      signal: AbortSignal = new AbortController().signal,
    ): Promise<any> {
      const found = methods.get(name);
      if (found === undefined) throw new Error(`unknown rpc method "${name}"`);
      const parsed = await checked(found.method.input, input, "input");
      const output = await checked(found.method.output, await found.handler(parsed, { ...(caller === null ? {} : { experimental_caller: caller }), experimental_signal: signal }), "output");
      return JSON.parse(JSON.stringify(output));
    },
  };
}

/** Инструменты и их выдача тредам. */
function agentsDouble() {
  const tools = new Map<string, RegisteredTool>();
  let configure: ((context: PluginAgentConfigurationContext) => Configuration) | undefined;
  return {
    names: (): string[] => [...tools.keys()].sort(),
    /** Описание инструмента, как его получает провайдер. */
    schema: (name: string): unknown => tools.get(name)?.parameters,
    description: (name: string): string => tools.get(name)?.description ?? "",
    api: {
      registerTool: (tool: RegisteredTool) => {
        acceptToolSchema(tool);
        if (!/^[a-zA-Z0-9_-]+$/.test(tool.name) || tools.has(tool.name)) throw new Error(`tool name ${tool.name}`);
        tools.set(tool.name, tool);
      },
      configure: (provider: (context: PluginAgentConfigurationContext) => Configuration) => {
        if (configure !== undefined) throw new Error("configure is already registered");
        configure = provider;
      },
    },
    /** Вызов инструмента как у провайдера: разбор схемой, затем исполнение. */
    async call(name: string, input: unknown, context: { threadId: string; projectId?: string; signal?: AbortSignal }): Promise<any> {
      const tool = tools.get(name);
      if (tool === undefined) throw new Error(`unknown tool "${name}"`);
      return tool.execute(tool.parameters.parse === undefined ? input : tool.parameters.parse(input), { threadId: context.threadId, projectId: context.projectId ?? "p1", signal: context.signal ?? new AbortController().signal });
    },
    /** Контекст, который хост даёт о треде; без `seen` — тред, не созданный плагином. */
    configure(threadId: string, providerId: string, seen: Partial<SeenThread> = {}): Configuration {
      if (configure === undefined) throw new Error("configure is not registered");
      const { pluginId = null, projectId = "", pluginMetadata = {}, parentThreadId = null, sourceThreadId = null } = seen;
      return configure({
        thread: { id: threadId, parentThreadId, sourceThreadId }, provider: { id: providerId }, project: { id: projectId }, origin: { kind: null, pluginId }, pluginMetadata,
      } as PluginAgentConfigurationContext);
    },
  };
}

export interface TransportsHostOptions {
  /** Двойник источника фактов репозитория (`bbOfSource`): проекты и host BB и host-часть плагина. */
  readonly repo?: RepoFactsBb;
  /** Подмена чтения треда поверх настоящего ответа двойника: провайдер, ошибка, отмена, чужой тред. */
  readonly getThread?: (read: () => Promise<object>) => Promise<unknown>;
  /** Подмена запуска треда поверх двойника: что происходит, пока ответ `spawn` не вернулся. */
  readonly spawn?: (args: Parameters<Fake["sdk"]["threads"]["spawn"]>[0], run: () => Promise<{ id: string }>) => Promise<unknown>;
  /** Области `bb.sdk` сверх тредов: чтения хоста пуска и проверки. Методы добавляются к уже имеющимся. */
  readonly areas?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

type Fake = ReturnType<typeof createFakeBb>;

function threadsArea(fake: Fake, { getThread, spawn }: TransportsHostOptions) {
  if (getThread === undefined && spawn === undefined) return fake.sdk.threads;
  return {
    ...fake.sdk.threads,
    ...(getThread === undefined ? {} : { get: (args: Parameters<typeof fake.sdk.threads.get>[0]) => getThread(() => fake.sdk.threads.get(args)) }),
    ...(spawn === undefined ? {} : { spawn: (args: Parameters<typeof fake.sdk.threads.spawn>[0]) => spawn(args, () => fake.sdk.threads.spawn(args)) }),
  };
}

/** `bb.sdk` и host-часть: без источника фактов — только треды и один host. */
function baseSdk(fake: Fake, options: TransportsHostOptions) {
  const { repo } = options;
  const sdk = {
    threads: threadsArea(fake, options), system: { config: async () => ({ serverId: "s1" }) }, hosts: { list: async () => [{ id: "h1" }] },
  };
  return repo === undefined ? { sdk } : { sdk: { ...sdk, hosts: repo.sdk.hosts, projects: repo.sdk.projects }, hosts: repo.hosts };
}

function sdkOf(fake: Fake, options: TransportsHostOptions) {
  const base = baseSdk(fake, options);
  const sdk: Record<string, unknown> = { ...base.sdk };
  for (const [area, methods] of Object.entries(options.areas ?? {})) sdk[area] = { ...(sdk[area] as object | undefined), ...methods };
  return { ...base, sdk };
}

export function createTransportsHost(storageHost: StorageHost = createStorageHost(), options: TransportsHostOptions = {}) {
  const fake = createFakeBb({ clockStart: 100_000 });
  const disposers: (() => void | Promise<void>)[] = [];
  const logs: string[] = [];
  const log = (level: string) => (message: string) => void logs.push(`${level}:${message}`);
  const rpc = rpcDouble();
  const cli = cliDouble();
  const agents = agentsDouble();
  const settledHandlers: ((payload: unknown) => unknown)[] = [];
  const listeners = new Map<string, ((payload: unknown) => unknown)[]>();
  const signals: { channel: string; payload: unknown }[] = [];
  const events = {
    on: (name: Parameters<typeof fake.bbEvents.on>[0], handler: Parameters<typeof fake.bbEvents.on>[1]) => {
      listeners.set(name, [...(listeners.get(name) ?? []), handler as (payload: unknown) => unknown]);
      if ((name as string) === "experimental_thread.settled") settledHandlers.push(handler as (payload: unknown) => unknown);
      return fake.bbEvents.on(name, handler);
    },
  };
  const bb = {
    pluginId: "imperium",
    storage: storageHost.storage,
    settings: { define: () => storageHost.settings },
    log: { error: log("error"), warn: log("warn"), info: log("info"), debug: log("debug") },
    ...sdkOf(fake, options),
    events,
    realtime: { publish: (channel: string, payload: unknown) => void signals.push({ channel, payload }) },
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook),
    rpc: rpc.api,
    cli: cli.api,
    agents: agents.api,
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, fake, logs, storageHost,
    rpcNames: rpc.names,
    toolNames: agents.names,
    toolSchema: agents.schema,
    toolDescription: agents.description,
    callRpc: rpc.call,
    cliInfo: cli.info,
    callCli: cli.call,
    callTool: agents.call,
    /** Конец хода треда в форме SDK (своего такого события двойник не шлёт): по нему плагин перечитывает тред. */
    async threadSettled(threadId: string): Promise<void> {
      const thread = await fake.sdk.threads.get({ threadId });
      for (const handler of settledHandlers) await handler({ thread, outcome: "completed" });
    },
    configure: agents.configure,
    /** Сигналы окну (`bb.realtime.publish`). */
    signals,
    /** Событие хоста в форме SDK всем подписчикам имени (своих событий такой формы двойник не шлёт). */
    async emit(name: string, payload: unknown): Promise<void> {
      for (const handler of listeners.get(name) ?? []) await handler(payload);
    },
    async unload(): Promise<void> {
      for (const hook of disposers.splice(0).reverse()) await hook();
    },
    reload(next: TransportsHostOptions = options) {
      return createTransportsHost(storageHost, next);
    },
  };
}

export type TransportsHost = ReturnType<typeof createTransportsHost>;
