import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakeBb } from "./support/fake-bb.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { seedTidy } from "./support/tidy-fixtures.ts";
import { createDispatcher } from "../src/core/orchestration/dispatcher/dispatcher.ts";
import { createSanitizer } from "../src/core/context/sanitizer.ts";
import { adapterError } from "../src/core/ports/index.ts";
import { createOutboxRepository, enqueue } from "../src/core/storage/outbox.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { readAttemptUsage, readMainUsage, readUsageFacts } from "../src/core/storage/pipeline-usage-read.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import type { TransportsContext } from "../src/adapters/bb/imperium-start.ts";
import { tidyArchiveCheck } from "../src/adapters/bb/pipeline-tidy.ts";
import { collectPipelineUsage, pipelineUsageBackfill, usageArchiveCheck, watchPipelineUsage } from "../src/adapters/bb/pipeline-usage.ts";
import { createThreadsAdapter } from "../src/adapters/bb/threads.ts";

type BB = TransportsContext["bb"];
type ListArgs = Parameters<BB["sdk"]["threads"]["events"]["list"]>[0];
const signal = () => new AbortController().signal;
const scope = { kind: "turn", turnId: "turn" } as const;
let db: TestStorage;
let fake: ReturnType<typeof createFakeBb>;
let threadId: string;
const journal = () => [
  token(400, 145),
  { threadId, scope, seq: 401, createdAt: 401, type: "turn/completed",
    data: { status: "completed", providerThreadId: "session" } },
  { threadId, scope, seq: 402, createdAt: 402, type: "thread/contextWindowUsage/updated",
    data: { contextWindowUsage: { usedTokens: 700, modelContextWindow: 1000, estimated: false } } },
];
const token = (seq: number, total: number) => ({
  threadId, scope, seq, createdAt: seq, type: "thread/tokenUsage/updated",
  data: { providerThreadId: "session", tokenUsage: { total: { inputTokens: total, cachedInputTokens: 0, outputTokens: 0, totalTokens: total } } },
});

beforeEach(() => {
  db = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  db.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding','p','n','bb-p','active',1,1,'seed')");
  db.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('run','p','Заявка','active',1,1,'seed')");
  fake = createFakeBb();
  threadId = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium", providerId: "codex" });
  fake.controls.confirmStop(threadId);
  seedTidy(db, "run", "done", threadId);
  db.port.run("UPDATE pipeline_run SET rev = 7, seq = 8");
});
afterEach(() => db.close());

function setup(rows: (id: string) => unknown[], onJournal?: (id: string) => void) {
  const events = vi.fn(async (args: ListArgs) => {
    if (!args.types?.includes("thread/tokenUsage/updated")) return fake.sdk.threads.events.list(args);
    onJournal?.(args.threadId);
    return rows(args.threadId).filter((row) => (row as { seq: number }).seq > Number(args.afterSeq ?? 0));
  });
  const archived = vi.fn(async (args: Parameters<BB["sdk"]["threads"]["archive"]>[0]) => {
    expect(readAttemptUsage(db.port, `run-${threadId}`, threadId)?.snapshot).toMatchObject({ v: 1 });
    return fake.sdk.threads.archive(args);
  });
  const sdk = { ...fake.sdk, threads: { ...fake.sdk.threads, archive: archived, events: { list: events } } } as unknown as BB["sdk"];
  const dispose: (() => void)[] = [];
  const handlers = new Map<string, (payload: unknown) => void>();
  const bb = { sdk, pluginId: "imperium",
    events: { on: (name: string, handler: (payload: unknown) => void) => handlers.set(name, handler) },
    onDispose: (fn: () => void) => dispose.push(fn),
  } as unknown as BB;
  const deps = { bb, uow: createUnitOfWork(db.port, () => null), nodeId: "n", now: () => 1000, enabled: async () => true };
  const threads = createThreadsAdapter(sdk, tidyArchiveCheck(deps), undefined, usageArchiveCheck(deps));
  const dispatcher = createDispatcher({
    uow: deps.uow, outbox: createOutboxRepository(deps.uow), clock: fake.clock, isReady: () => true, safeMode: () => null,
    threads, recoverStops: () => {},
    federation: { sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "нет связи") }) },
  });
  const archive = async (campaignId?: string) => {
    const queued = deps.uow.run((tx) => enqueue(tx, {
      id: "archive", kind: "thread.archive", effectClass: "idempotent",
      dedupeKey: campaignId === undefined ? "archive" : `pipeline:tidy:delivery:${threadId}`,
      payload: campaignId === undefined ? { threadId } : { threadId, campaignId }, createdAt: fake.clock.now(), createdBy: "pipeline",
    }));
    expect(queued.ok).toBe(true);
    dispatcher.start();
    try {
      expect(await dispatcher.tick()).toMatchObject({ claimed: 1 });
      return db.port.get("SELECT state FROM outbox WHERE id = 'archive'");
    } finally {
      dispatcher.stop();
    }
  };
  return { deps, archive, archived, events, handlers, dispose };
}

it("расход, завершение и окно записаны до архива, повтор не складывает сумму", async () => {
  const { deps, archive, archived } = setup(journal);
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("saved");
  expect(await archive("run")).toEqual({ state: "done" });
  expect(archived).toHaveBeenCalledTimes(1);
  expect(readAttemptUsage(db.port, `run-${threadId}`, threadId)).toMatchObject({
    snapshot: { cursor: 402, tokens: { seq: 400, total: { total: 145 } }, window: { seq: 402, used: 700 } },
  });
  expect(db.port.get("SELECT count(*) AS n FROM context_measure")).toEqual({ n: 1 });
  expect(db.port.get("SELECT rev, seq FROM pipeline_run")).toEqual({ rev: 7, seq: 9 });
});

it.each(["отказ записи", "новая работа"])("%s оставляет связанный тред вне архива", async (failure) => {
  const { archive, archived } = setup(journal, () => {
    if (failure === "новая работа") fake.controls.activateThread(threadId);
  });
  if (failure === "отказ записи") db.port.run("CREATE TRIGGER refused BEFORE INSERT ON context_measure BEGIN SELECT RAISE(ABORT, 'отказ записи'); END");
  expect(await archive("run")).toEqual({ state: "pending" });
  expect(archived).toHaveBeenCalledTimes(0);
});

it("временный отказ замера откладывает архив связанной попытки без campaignId", async () => {
  const { archive, archived } = setup(journal, () => { throw new Error("нет чтения журнала"); });
  expect(await archive()).toEqual({ state: "pending" });
  expect(archived).toHaveBeenCalledTimes(0);
});

it.each([true, false])("пустой журнал разрешает архив после записи, campaignId=%s", async (campaign) => {
  const { archive, archived } = setup(() => []);
  expect(await archive(campaign ? "run" : undefined)).toEqual({ state: "done" });
  expect(archived).toHaveBeenCalledTimes(1);
  expect(readAttemptUsage(db.port, `run-${threadId}`, threadId)).toMatchObject({
    unavailable: false, snapshot: { cursor: 0, tokens: null, window: null },
  });
});

it("при исчезновении треда сохраняет прежние 145, чтение не подменяет их нулём", async () => {
  const { deps } = setup(journal);
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("saved");
  fake.controls.deleteThread(threadId);
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("saved");
  expect(readAttemptUsage(db.port, `run-${threadId}`, threadId)).toMatchObject({
    unavailable: true, snapshot: { tokens: { total: { total: 145 } } },
  });
});

it("при завершении заявки перечитывает главный тред до ended_at и исключает поздние 150", async () => {
  db.port.run("UPDATE pipeline_run SET main_thread = ?", [threadId]);
  db.port.run("UPDATE execution_attempt SET thread_id = NULL");
  const { deps } = setup(() => [token(400, 100), token(500, 150)]);
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("saved");
  db.port.run("UPDATE pipeline_run SET ended_at = 401");
  expect(readMainUsage(db.port, "run")).toMatchObject([{ snapshot: { tokens: null, gaps: ["missing"] } }]);
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("saved");
  expect(readMainUsage(db.port, "run")).toMatchObject([{ snapshot: { cursor: 400, tokens: { total: { total: 100 } } } }]);
});

it("проверяет проект BB, а до привязки журнал не читает", async () => {
  const { deps, events } = setup(journal);
  db.port.run("UPDATE project_binding SET bb_project_id = 'other'");
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("foreign");
  db.port.run("UPDATE execution_attempt SET thread_id = NULL");
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("foreign");
  expect(events).not.toHaveBeenCalled();
});

it("уведомления о завершённой попытке объединяются, после выгрузки чтений нет", async () => {
  const { deps, events, handlers, dispose } = setup(journal);
  fake.controls.archiveThread(threadId);
  const notice = watchPipelineUsage(deps, () => undefined);
  expect([...handlers.keys()]).toEqual([
    "experimental_thread.events", "thread.idle", "thread.failed", "experimental_thread.settled",
    "thread.archived", "thread.unarchived", "thread.deleted",
  ]);
  const event = handlers.get("experimental_thread.events")!;
  const thread = await deps.bb.sdk.threads.get({ threadId });
  notice(threadId);
  event({ thread, sequence: 402 });
  event({ thread, sequence: 402 });
  const saved = () => readAttemptUsage(db.port, `run-${threadId}`, threadId);
  await vi.waitFor(() => expect(saved()).toMatchObject({ archivedThrough: null, snapshot: { cursor: 402 } }));
  expect(events).toHaveBeenCalledTimes(1);
  dispose.forEach((stop) => stop());
  notice(threadId);
  for (const listener of handlers.values()) listener({ thread, sequence: 403, outcome: "completed" });
  await Promise.resolve();
  expect(events).toHaveBeenCalledTimes(1);
  expect(saved()?.archivedThrough).toBeNull();
});

it.each(["карточки", "главного треда"])("снимок %s хранит счётчики и очищает строки журнала", async (source) => {
  const secret = "usage-fixture-secret";
  if (source === "главного треда") {
    db.port.run("UPDATE pipeline_run SET main_thread = ?", [threadId]);
    db.port.run("UPDATE execution_attempt SET thread_id = NULL");
  }
  const reading = token(400, 145);
  const { deps } = setup(() => [
    { threadId, scope, seq: 399, createdAt: 399, type: "turn/started", data: { providerThreadId: secret } },
    { ...reading, data: { ...reading.data, providerThreadId: secret } },
    { threadId, scope, seq: 401, createdAt: 401, type: "thread/contextWindowUsage/updated",
      data: { contextWindowUsage: { usedTokens: 700, modelContextWindow: 1000, estimated: false, snapshot: { model: secret } } } },
  ]);
  const uow = createUnitOfWork(db.port, () => null, createSanitizer(() => [{ ref: "", value: secret }]));
  expect(await collectPipelineUsage({ ...deps, uow }, threadId, signal())).toBe("saved");
  const row = source === "карточки"
    ? db.port.get<{ json: string }>("SELECT usage_json AS json FROM context_measure")
    : db.port.get<{ json: string }>("SELECT value AS json FROM meta WHERE key LIKE 'pipeline:usage:main:%'");
  expect(JSON.parse(row!.json)).toMatchObject({
    snapshot: {
      cursor: 401, active: null, gaps: ["invalid_reading"], tokens: { session: "[redacted]", total: { total: 145 } },
      window: { model: "[redacted]", used: 700 },
    },
  });
  expect(row!.json).not.toContain(secret);
});

it("пять тредов за проход, новый запуск продолжает курсор и возвращается к отказу", async () => {
  for (let i = 2; i <= 6; i++) {
    const id = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium", providerId: "codex" });
    fake.controls.archiveThread(id);
    seedTidy(db, `run-${i}`, "done", id);
  }
  db.port.run("UPDATE pipeline_run SET main_thread = NULL");
  let fail = true;
  const { deps, events } = setup(() => [], (id) => {
    if (fail && id === "thr_fake_1") throw new Error("временный отказ");
  });
  const kick = () => pipelineUsageBackfill(deps, signal(), 60_000, () => undefined)();
  const threadsRead = () => events.mock.calls.map(([args]) => args.threadId);
  const position = () => db.port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'pipeline:usage:backfill:n'")?.value;

  kick();
  await vi.waitFor(() => expect(position()).toBe("thr_fake_5"));
  expect(threadsRead()).toEqual(["thr_fake_1", "thr_fake_2", "thr_fake_3", "thr_fake_4", "thr_fake_5"]);
  expect(readAttemptUsage(db.port, "run-thr_fake_1", "thr_fake_1")).toBeUndefined();

  kick();
  await vi.waitFor(() => expect(position()).toBe(""));
  expect(threadsRead()).toEqual(["thr_fake_1", "thr_fake_2", "thr_fake_3", "thr_fake_4", "thr_fake_5", "thr_fake_6"]);
  fail = false;
  kick();
  await vi.waitFor(() => expect(readAttemptUsage(db.port, "run-thr_fake_1", "thr_fake_1")).toMatchObject({ snapshot: { tokens: null } }));
});

it("отрезает поздний ход карточки в сохранённом снимке и при новом чтении", async () => {
  const { deps, events } = setup(() => [token(400, 100), token(500, 150)]);
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("saved");
  db.port.run("UPDATE pipeline_run SET ended_at = 401 WHERE campaign_id = 'run'");
  expect(readUsageFacts(db.port, "run", 401).attempts.get(`run-${threadId}`)).toMatchObject({ snapshot: { tokens: null, gaps: ["missing"] } });
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("saved");
  expect(readAttemptUsage(db.port, `run-${threadId}`, threadId)).toMatchObject({
    snapshot: { cursor: 400, tokens: { total: { total: 100 } } },
  });
  expect(events.mock.calls.map(([args]) => args.afterSeq)).toEqual([0, 0]);
});

it("четыре полностью прочитанных архивных треда не перечитываются при следующих обходах", async () => {
  fake.controls.archiveThread(threadId);
  for (let i = 2; i <= 4; i++) {
    const id = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium", providerId: "codex" });
    fake.controls.archiveThread(id);
    seedTidy(db, `run-${i}`, "done", id);
  }
  db.port.run("UPDATE pipeline_run SET main_thread = NULL");
  const { deps, events } = setup(() => []);
  const key = "pipeline:usage:backfill:n";
  for (const now of [1_000, 2_000, 3_000]) {
    const kick = pipelineUsageBackfill({ ...deps, now: () => now }, signal(), 60_000, () => undefined);
    kick();
    await vi.waitFor(() => expect(db.port.get("SELECT updated_at FROM meta WHERE key = ?", [key])).toEqual({ updated_at: now }));
  }
  expect(events.mock.calls.map(([args]) => args.threadId)).toEqual(["thr_fake_1", "thr_fake_2", "thr_fake_3", "thr_fake_4"]);
  const gets = fake.calls.filter(({ method }) => method === "threads.get");
  expect(gets).toHaveLength(4);

  db.port.run("UPDATE pipeline_run SET ended_at = 401 WHERE campaign_id = 'run'");
  pipelineUsageBackfill({ ...deps, now: () => 4_000 }, signal(), 60_000, () => undefined)();
  await vi.waitFor(() => expect(db.port.get("SELECT updated_at FROM meta WHERE key = ?", [key])).toEqual({ updated_at: 4_000 }));
  expect(events.mock.calls.map(([args]) => args.threadId)).toEqual([
    "thr_fake_1", "thr_fake_2", "thr_fake_3", "thr_fake_4", "thr_fake_1",
  ]);
});

it("повреждённое показание отмечается, курсор продвигается и архив проходит", async () => {
  const { archive, archived, deps, events } = setup(() => [token(400, 145), token(403, -1)]);
  expect(await archive("run")).toEqual({ state: "done" });
  expect(archived).toHaveBeenCalledTimes(1);
  expect(readAttemptUsage(db.port, `run-${threadId}`, threadId)).toMatchObject({
    snapshot: { cursor: 403, tokens: { total: { total: 145 } }, gaps: ["invalid_reading"] },
  });
  expect(await collectPipelineUsage(deps, threadId, signal())).toBe("saved");
  const usageReads = events.mock.calls.map(([args]) => args).filter(({ types }) => types?.includes("thread/tokenUsage/updated"));
  expect(usageReads.map(({ afterSeq }) => afterSeq)).toEqual([0, 403]);
});
