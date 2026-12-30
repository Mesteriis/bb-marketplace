// QD-08: входы сравнения старой и новой версии `listedSnapshot` и `spawnThread` (src/adapters/bb/threads.ts).
// Сценарии — данные: заглушки хоста отвечают по списку исходов, журнал вызовов и часы управляются явно.
// Эталон (qd-08.golden.json) записан с базы 32b0eb9e4 до правок; новая версия обязана дать тот же результат,
// журнал вызовов (порядок и аргументы) и наибольшее число одновременных запросов метаданных.
import { createFakeBb, FakeBbHttpError } from "../support/fake-bb.ts";
import { createThreadsAdapter, type ThreadsSdk } from "../../src/adapters/bb/threads.ts";
import type { SpawnThreadRequest, ThreadsPort } from "../../src/core/ports/index.ts";

export type MetaOutcome = "ok" | "404" | "500" | "400" | "shape" | "throw";
export type GetOutcome = "ok" | "404" | "500" | "400" | "throw";
type SpawnMode = "ok" | "500" | "route404" | "hang" | "delayed" | "throwSync" | "emptyId" | "nullRow";
/** Методы порта, которые не покрывают сценарии спавна и списка (T1315-r1: каждый метод — свой эталон). */
export type CallKind = "list" | "spawn" | "getThread" | "events" | "queued" | "metadata" | "send" | "stop" | "archive";

export interface Script {
  /** Строки списка с возможными повторами id; без него — строки r0…r(total-1). */
  ids?: string[];
  total?: number;
  /** Очереди исходов `getPluginMetadata` по id (расходуются по порядку вызовов). */
  meta?: Record<string, MetaOutcome[]>;
  /** Исход метаданных для id вне очередей (для нового треда после спавна). */
  metaDefault?: MetaOutcome;
  /** Очереди исходов `threads.get` по id. */
  get?: Record<string, GetOutcome[]>;
  /** Сдвиг часов (мс) при вызове `threads.get` по id. */
  advance?: Record<string, number>;
  spawn?: SpawnMode;
  modelFail?: boolean;
  /** Исходы методов, которые не участвуют в списке и спавне (см. `CallKind`). */
  events?: "ok" | "500";
  queue?: "ok" | "500";
  send?: "sent" | "queued" | "500";
  stop?: "ok" | "404" | "501" | "500";
  archive?: "ok" | "500";
}

export interface Case {
  name: string;
  call: CallKind;
  /** Аргументы метода порта для всех видов, кроме `list` и `spawn`. */
  args?: Record<string, unknown>;
  script: Script;
  request?: SpawnThreadRequest;
  options?: { timeoutMs?: number; aborted?: boolean };
  /** Ожидание после ответа, чтобы дозавершились отменённые ветви. */
  settleMs?: number;
}

export interface Recorded {
  name: string;
  result: unknown;
  log: unknown[];
  maxInFlight: number;
  /** Причины необработанных отклонений промисов за время сценария (прежнее поведение закреплено эталоном). */
  unhandled: string[];
}

const METADATA = {
  clusterId: "c1",
  dispatchId: "d1",
  assignmentId: "a1",
  attemptId: "t1",
  epoch: 3,
  fence: 1,
  payloadHash: "h1",
};

const VALID: SpawnThreadRequest = {
  projectId: "p1",
  prompt: "do it",
  providerId: "claude-code",
  model: "claude-sonnet-5-5",
  environment: { type: "project-default" },
  title: "task",
  metadata: METADATA,
} as SpawnThreadRequest;

const TEMPLATE_ARGS = {
  projectId: "p1",
  prompt: "template",
  providerId: "claude-code",
  model: "claude-sonnet-5-5",
  environment: { type: "project-default" },
  title: "template",
  pluginMetadata: { imperium: METADATA },
} as unknown as Parameters<ThreadsSdk["spawn"]>[0];

const START = 1_000_000;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const never = () => new Promise<never>(() => undefined);

function failWith(out: string): Error {
  if (out === "404") return new FakeBbHttpError(404, "not_found", "thread is gone");
  if (out === "500") return new FakeBbHttpError(500, "internal", "host failed");
  if (out === "400") return new FakeBbHttpError(400, "bad_request", "bad input");
  return new Error("socket reset");
}

function take<T>(queue: Record<string, T[]>, key: string): T | undefined {
  return queue[key]?.shift();
}

export function request(patch: Record<string, unknown> = {}): SpawnThreadRequest {
  return { ...VALID, ...patch } as SpawnThreadRequest;
}

type SpawnArgs = Parameters<ThreadsSdk["spawn"]>[0];
type Row = Awaited<ReturnType<ThreadsSdk["spawn"]>>;

/** Состояние одного прогона: журнал вызовов, часы, очереди исходов и счётчик одновременных запросов метаданных. */
interface World {
  readonly c: Case;
  readonly base: ThreadsSdk;
  readonly template: Row;
  readonly validMeta: unknown;
  readonly log: unknown[];
  readonly clock: { now: number };
  readonly metaQueue: Record<string, MetaOutcome[]>;
  readonly getQueue: Record<string, GetOutcome[]>;
  readonly flight: { now: number; max: number };
}

const rangeIds = (offset: number, limit: number, total: number): string[] =>
  Array.from({ length: Math.max(0, Math.min(total, offset + limit) - offset) }, (_, i) => `r${offset + i}`);

async function listStub(w: World, args: { limit: number; offset: number }): Promise<Row[]> {
  w.log.push(["list", args.offset, args.limit]);
  const ids = w.c.script.ids ? w.c.script.ids.slice(args.offset, args.offset + args.limit) : rangeIds(args.offset, args.limit, w.c.script.total ?? 0);
  return ids.map((id) => ({ ...w.template, id }));
}

async function metaStub(w: World, threadId: string): Promise<unknown> {
  w.log.push(["meta", threadId]);
  w.flight.now += 1;
  w.flight.max = Math.max(w.flight.max, w.flight.now);
  await tick();
  w.flight.now -= 1;
  const out = take(w.metaQueue, threadId) ?? w.c.script.metaDefault ?? "ok";
  if (out === "ok") return w.validMeta;
  if (out === "shape") return {};
  throw failWith(out);
}

async function getStub(w: World, threadId: string): Promise<Row> {
  w.log.push(["get", threadId]);
  w.clock.now += w.c.script.advance?.[threadId] ?? 0;
  const out = take(w.getQueue, threadId) ?? "ok";
  if (out === "ok") return { ...w.template, id: threadId };
  throw failWith(out);
}

async function spawnStub(w: World, args: SpawnArgs): Promise<Row> {
  w.log.push(["spawn", args]);
  switch (w.c.script.spawn ?? "ok") {
    case "500":
      throw failWith("500");
    case "route404":
      throw new FakeBbHttpError(404, "route_not_found", "no such route");
    case "hang":
      return never();
    case "delayed":
      await sleep(30);
      return w.base.spawn(args);
    case "throwSync":
      throw new Error("spawn exploded");
    case "emptyId":
      return { ...(await w.base.spawn(args)), id: "" } as Row;
    case "nullRow":
      return null as unknown as Row;
    default:
      return w.base.spawn(args);
  }
}

async function defaultsStub(w: World, threadId: string): Promise<{ model: string }> {
  w.log.push(["defaults", threadId]);
  if (w.c.script.modelFail) throw new Error("no defaults");
  return { model: "claude-sonnet-5-5" };
}

/** Заглушки хоста: методы, которые использует адаптер, остальное — из двойника. Вызовы не меняют порядка ожиданий. */
function sdkFor(w: World): ThreadsSdk {
  return {
    ...w.base,
    list: (args: { limit: number; offset: number }) => listStub(w, args),
    getPluginMetadata: ({ threadId }: { threadId: string }) => metaStub(w, threadId),
    get: ({ threadId }: { threadId: string }) => getStub(w, threadId),
    spawn: (args: SpawnArgs) => spawnStub(w, args),
    defaultExecutionOptions: ({ threadId }: { threadId: string }) => defaultsStub(w, threadId),
    events: { ...w.base.events, list: (args: unknown) => simpleStub(w, "events", args, w.c.script.events) },
    queue: { ...w.base.queue, list: (args: unknown) => simpleStub(w, "queue", args, w.c.script.queue) },
    send: (args: unknown) => sendStub(w, args),
    stop: (args: { threadId: string }) => stopStub(w, args),
    archive: (args: { threadId: string }) => archiveStub(w, args),
  } as unknown as ThreadsSdk;
}

/** Чтение событий и очереди: пустой ответ либо отказ по сценарию. */
async function simpleStub(w: World, method: string, args: unknown, outcome: "ok" | "500" | undefined): Promise<unknown[]> {
  w.log.push([method, args]);
  if (outcome === "500") throw failWith("500");
  return [];
}

async function sendStub(w: World, args: unknown): Promise<unknown> {
  w.log.push(["send", args]);
  const outcome = w.c.script.send ?? "sent";
  if (outcome === "500") throw failWith("500");
  if (outcome === "queued") return { delivery: "queued", queuedMessage: { id: "q1" } };
  return { delivery: "sent", messageSequence: 7 };
}

async function stopStub(w: World, args: { threadId: string }): Promise<unknown> {
  w.log.push(["stop", args]);
  const outcome = w.c.script.stop ?? "ok";
  if (outcome === "404") throw failWith("404");
  if (outcome === "500") throw failWith("500");
  if (outcome === "501") throw new FakeBbHttpError(501, "not_implemented", "no stop");
  return w.base.stop({ threadId: w.template.id });
}

async function archiveStub(w: World, args: { threadId: string }): Promise<unknown> {
  w.log.push(["archive", args]);
  if ((w.c.script.archive ?? "ok") === "500") throw failWith("500");
  return w.base.archive({ threadId: w.template.id });
}

/** Вызов метода порта по виду сценария: список и спавн — как прежде, остальные — по аргументам сценария. */
/** Аргументы метода порта; пустые — если сценарий их не задал. */
const argsOf = (c: Case): unknown => c.args ?? {};

function invoke(port: ThreadsPort, c: Case): Promise<unknown> {
  const options = callOptions(c);
  const a = argsOf(c);
  switch (c.call) {
    case "list":
      return port.listThreads({});
    case "spawn":
      return port.spawnThread(c.request as SpawnThreadRequest, options);
    case "getThread":
      return port.getThread(a as Parameters<ThreadsPort["getThread"]>[0], options);
    case "events":
      return port.listThreadEvents(a as Parameters<ThreadsPort["listThreadEvents"]>[0], options);
    case "queued":
      return port.listQueuedMessages(a as Parameters<ThreadsPort["listQueuedMessages"]>[0], options);
    case "metadata":
      return port.getThreadMetadata(a as Parameters<ThreadsPort["getThreadMetadata"]>[0], options);
    case "send":
      return port.sendToThread(a as Parameters<ThreadsPort["sendToThread"]>[0], options);
    case "stop":
      return port.stopThread(a as Parameters<ThreadsPort["stopThread"]>[0], options);
    case "archive":
      return port.archiveThread(a as Parameters<ThreadsPort["archiveThread"]>[0], options);
  }
}

const callOptions = (c: Case) => ({
  ...(c.options?.timeoutMs === undefined ? {} : { timeoutMs: c.options.timeoutMs }),
  ...(c.options?.aborted ? { signal: AbortSignal.abort() } : {}),
});

/** Один прогон сценария на новом двойнике хоста с управляемыми часами. Ответы — только по данным сценария. */
export async function runCase(c: Case): Promise<Recorded> {
  const base = createFakeBb().sdk.threads;
  const template = await base.spawn(TEMPLATE_ARGS);
  const validMeta = await base.getPluginMetadata({ threadId: template.id, signal: new AbortController().signal });
  const w: World = {
    c,
    base,
    template,
    validMeta,
    log: [],
    clock: { now: START },
    metaQueue: structuredClone(c.script.meta ?? {}),
    getQueue: structuredClone(c.script.get ?? {}),
    flight: { now: 0, max: 0 },
  };
  const realNow = Date.now;
  Date.now = () => w.clock.now;
  // Необработанные отклонения фиксируются в результат; обработчики vitest на время сценария снимаются и возвращаются.
  const unhandled: string[] = [];
  const capture = (reason: unknown) => unhandled.push(reason instanceof Error ? reason.message : String(reason));
  const saved = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", capture);
  try {
    const port = createThreadsAdapter({ threads: sdkFor(w), defaultTimeoutMs: 5000 });
    const result = await invoke(port, c);
    await sleep(c.settleMs ?? 5);
    return {
      name: c.name,
      result: JSON.parse(JSON.stringify(result)) as unknown,
      log: JSON.parse(JSON.stringify(w.log)) as unknown[],
      maxInFlight: w.flight.max,
      unhandled,
    };
  } finally {
    Date.now = realNow;
    process.off("unhandledRejection", capture);
    for (const listener of saved) process.on("unhandledRejection", listener);
  }
}

const LIST_META: MetaOutcome[] = ["ok", "404", "500", "400", "shape", "throw"];
const LIST_GET: GetOutcome[] = ["ok", "404", "500", "400", "throw"];
const LIST_AGAIN: MetaOutcome[] = ["ok", "404", "500", "shape"];
const PAIRS: Array<{ meta: MetaOutcome[]; get: GetOutcome[] }> = [
  { meta: ["ok"], get: [] },
  { meta: ["404"], get: ["404"] },
  { meta: ["500"], get: [] },
  { meta: ["404", "ok"], get: ["ok"] },
  { meta: ["404", "404"], get: ["ok"] },
];
const label = (p: { meta: string[]; get: string[] }) => `${p.meta.join("/")}|${p.get.join("/")}`;

const cases: Case[] = [];

// listedSnapshot: одна строка, все ветви первого и повторного чтения метаданных и `get`.
for (const first of LIST_META) {
  for (const get of LIST_GET) {
    for (const again of LIST_AGAIN) {
      cases.push({
        name: `list1 meta=${first} get=${get} again=${again}`,
        call: "list",
        script: { total: 1, meta: { r0: [first, again] }, get: { r0: [get] } },
      });
    }
  }
}
// Две строки: порядок пакета и раздельные отказы строк.
for (const a of PAIRS) {
  for (const b of PAIRS) {
    cases.push({
      name: `list2 a=${label(a)} b=${label(b)}`,
      call: "list",
      script: { total: 2, meta: { r0: a.meta, r1: b.meta }, get: { r0: a.get, r1: b.get } },
    });
  }
}
// Постраничное чтение списка, повтор id, предел страниц.
for (const total of [0, 1, 2, 3, 10, 11, 49, 50, 51]) {
  cases.push({ name: `list pages total=${total}`, call: "list", script: { total } });
}
cases.push({ name: "list duplicate id", call: "list", script: { ids: ["r0", "r0", "r1"] } });
cases.push({ name: "list 1000 full pages", call: "list", script: { total: 50_000 }, settleMs: 5 });

// spawnThread: шесть независимых предусловий (провайдер, пустой промпт, родитель, его отсутствие,
// владелец, его отсутствие) и два бюджета времени: 1000 мс (проверка 999 после сдвига часов) и 1001 мс.
const BITS = ["provider", "emptyPrompt", "parent", "parentGone", "owner", "ownerGone"] as const;
const maskOf = (mask: number): Record<string, boolean> => Object.fromEntries(BITS.map((b, i) => [b, Boolean(mask & (1 << i))]));

/** Поля запроса, которые задаёт маска предусловий (поверх них — дополнение сценария). */
function requestPatch(bits: Record<string, boolean>): Record<string, unknown> {
  const req: Record<string, unknown> = {};
  if (bits.provider) req.environment = { type: "provider" };
  if (bits.emptyPrompt) req.prompt = "";
  if (bits.parent) req.parentThreadId = "parent";
  if (bits.owner) req.lifecycleOwnerThreadId = "owner";
  return req;
}

/** Ответы `threads.get` на родителя и владельца по маске. */
function linkGets(bits: Record<string, boolean>): Record<string, GetOutcome[]> {
  const get: Record<string, GetOutcome[]> = {};
  if (bits.parent) get.parent = [bits.parentGone ? "404" : "ok"];
  if (bits.owner) get.owner = [bits.ownerGone ? "404" : "ok"];
  return get;
}

function spawnName(bits: Record<string, boolean>, timeoutMs: number, patch: Record<string, unknown>, extra: Partial<Script>): string {
  const key = BITS.filter((b) => bits[b]).join(",") || "none";
  const tail = Object.keys(patch).length || Object.keys(extra).length ? ` ${JSON.stringify({ patch, extra })}` : "";
  return `spawn bits=[${key}] timeout=${timeoutMs}${tail}`;
}

function spawnFor(mask: number, timeoutMs: number, extra: Partial<Script> = {}, patch: Record<string, unknown> = {}): Case {
  const bits = maskOf(mask);
  return {
    name: spawnName(bits, timeoutMs, patch, extra),
    call: "spawn",
    request: request({ ...patch, ...requestPatch(bits) }),
    options: { timeoutMs },
    script: { get: linkGets(bits), advance: { parent: 1, owner: 1 }, ...extra },
  };
}
for (let mask = 0; mask < 64; mask++) {
  for (const timeoutMs of [1000, 1001]) cases.push(spawnFor(mask, timeoutMs));
}
// Исходы хоста при спавне (предусловия без провайдера и пустого промпта).
for (const spawn of ["500", "route404", "throwSync"] as const) {
  for (let mask = 0; mask < 64; mask++) {
    if (mask & 0b11) continue;
    cases.push(spawnFor(mask, 1001, { spawn }));
  }
}
for (const spawn of ["hang", "delayed"] as const) {
  for (const mask of [0, 0b0100]) {
    cases.push({ ...spawnFor(mask, 15, { spawn }), settleMs: 80 });
  }
}
// Чтение снимка после спавна: исходы метаданных нового треда.
for (const metaDefault of ["404", "500", "400", "shape", "throw"] as const) {
  for (const mask of [0, 0b0100, 0b10000, 0b10100]) {
    cases.push(spawnFor(mask, 1001, { metaDefault }));
  }
}
cases.push(spawnFor(0, 1001, { modelFail: true }));
cases.push(spawnFor(0b0100, 1001, { modelFail: true }));
// Порядок полей: каждое поле запроса проверяется отдельно.
const BAD_FIELDS: Record<string, unknown>[] = [
  { projectId: "" },
  { prompt: "" },
  { providerId: "" },
  { model: "" },
  { environment: { type: "nope" } },
  { title: 5 },
  { metadata: {} },
  { permissionMode: "bogus" },
];
for (const patch of BAD_FIELDS) cases.push(spawnFor(0, 1001, {}, patch));
// Родитель и владелец: сбой чтения, а не отказ «не тред».
cases.push(spawnFor(0b0100, 1001, { get: { parent: ["500"] }, advance: { parent: 1 } }));
cases.push(spawnFor(0b0100, 1001, { get: { parent: ["throw"] }, advance: { parent: 1 } }));
cases.push(spawnFor(0b10000, 1001, { get: { owner: ["400"] }, advance: { owner: 1 } }));
// Отменённый вызов до отправки.
cases.push({ name: "spawn aborted before send", call: "spawn", request: request(), options: { aborted: true, timeoutMs: 1001 }, script: {} });
cases.push({
  name: "spawn aborted with parent",
  call: "spawn",
  request: request({ parentThreadId: "parent" }),
  options: { aborted: true, timeoutMs: 1001 },
  script: { get: { parent: ["ok"] } },
});

// Ответ `spawn` с пустым id: с P3C-02e отказ `invalid_response` до чтения снимка (ветвь «снимок не читается» — в threads.test.ts).
cases.push({ name: "spawn created thread with empty id", call: "spawn", request: request(), options: { timeoutMs: 1001 }, script: { spawn: "emptyId" } });
// Хост вернул отсутствие треда вместо строки: с P3C-02e отказ `invalid_response`, необработанного отклонения нет.
cases.push({ name: "spawn returns no thread", call: "spawn", request: request(), options: { timeoutMs: 1001 }, script: { spawn: "nullRow" }, settleMs: 20 });

// Остальные методы порта: исходы, порядок вызовов и аргументы (каждый метод — свой эталон).
const TID = "thr-a";
for (const [name, script] of [
  ["ok", { get: { [TID]: ["ok"] } }],
  ["get 404", { get: { [TID]: ["404"] } }],
  ["get 500", { get: { [TID]: ["500"] } }],
  ["meta 404", { meta: { [TID]: ["404"] } }],
  ["meta shape", { meta: { [TID]: ["shape"] } }],
] as Array<[string, Script]>) {
  cases.push({ name: `getThread ${name}`, call: "getThread", args: { threadId: TID }, script });
}
cases.push({ name: "metadata ok", call: "metadata", args: { threadId: TID }, script: {} });
cases.push({ name: "metadata meta 404", call: "metadata", args: { threadId: TID }, script: { meta: { [TID]: ["404"] } } });
cases.push({ name: "metadata meta 500", call: "metadata", args: { threadId: TID }, script: { meta: { [TID]: ["500"] } } });
cases.push({ name: "metadata get 500", call: "metadata", args: { threadId: TID }, script: { get: { [TID]: ["500"] } } });
cases.push({ name: "metadata meta shape", call: "metadata", args: { threadId: TID }, script: { meta: { [TID]: ["shape"] } } });
cases.push({ name: "events ok", call: "events", args: { threadId: TID, limit: 2 }, script: { events: "ok" } });
cases.push({ name: "events default limit", call: "events", args: { threadId: TID }, script: { events: "ok" } });
cases.push({ name: "events limit 0", call: "events", args: { threadId: TID, limit: 0 }, script: {} });
cases.push({ name: "events limit 101", call: "events", args: { threadId: TID, limit: 101 }, script: {} });
cases.push({ name: "events 500", call: "events", args: { threadId: TID, limit: 5 }, script: { events: "500" } });
cases.push({ name: "queued ok", call: "queued", args: { threadId: TID }, script: { queue: "ok" } });
cases.push({ name: "queued 500", call: "queued", args: { threadId: TID }, script: { queue: "500" } });
const TEXT_ONE = `hi ⟦imperium:msg:m1⟧`;
cases.push({ name: "send marker once sent", call: "send", args: { threadId: TID, text: TEXT_ONE }, script: { send: "sent" } });
cases.push({ name: "send marker once queued", call: "send", args: { threadId: TID, text: TEXT_ONE }, script: { send: "queued" } });
cases.push({ name: "send no marker", call: "send", args: { threadId: TID, text: "hi" }, script: {} });
cases.push({ name: "send two markers", call: "send", args: { threadId: TID, text: `${TEXT_ONE} ⟦imperium:msg:m2⟧` }, script: {} });
cases.push({ name: "send 500", call: "send", args: { threadId: TID, text: TEXT_ONE }, script: { send: "500" } });
cases.push({ name: "stop ok", call: "stop", args: { threadId: TID }, script: {} });
cases.push({ name: "stop 404", call: "stop", args: { threadId: TID }, script: { stop: "404" } });
cases.push({ name: "stop 501", call: "stop", args: { threadId: TID }, script: { stop: "501" } });
cases.push({ name: "stop 500", call: "stop", args: { threadId: TID }, script: { stop: "500" } });
cases.push({ name: "archive ok", call: "archive", args: { threadId: TID }, script: {} });
cases.push({ name: "archive 500", call: "archive", args: { threadId: TID }, script: { archive: "500" } });

export const CASES: Case[] = cases;
