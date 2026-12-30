import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { seedTidy } from "./support/tidy-fixtures.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { readLeftovers } from "../src/core/storage/pipeline-tidy.ts";
import { rememberEnvironment } from "../src/core/orchestration/pipeline/thread-environment.ts";
import { queueTidy, recordLeftover, tidyTarget } from "../src/core/orchestration/pipeline/tidy.ts";
import { finishRefJob, reserveRefJobs } from "../src/core/orchestration/pipeline/tidy-refs.ts";
import { createFakeBb, FakeBbHttpError } from "./support/fake-bb.ts";
import { tidyArchiveCheck } from "../src/adapters/bb/pipeline-tidy.ts";
import { createThreadsAdapter } from "../src/adapters/bb/threads.ts";
import type { TransportsContext } from "../src/adapters/bb/imperium-start.ts";
import { createDispatcher } from "../src/core/orchestration/dispatcher/dispatcher.ts";
import { createOutboxRepository } from "../src/core/storage/outbox.ts";
import { reconcileTidy } from "../src/adapters/bb/tidy-reconcile.ts";
import { pipelineTicks } from "../src/adapters/bb/pipeline-ticks.ts";
import { retryWaker } from "../src/adapters/bb/pipeline-retries.ts";
import { adapterError } from "../src/core/ports/index.ts";

let storage: TestStorage;

beforeEach(() => {
  storage = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => storage.close());

const seed = (run: string, state: string, thread: string, node?: string, kind?: string, subject?: string) =>
  seedTidy(storage, run, state, thread, node, kind, subject);

function bindRefs() {
  storage.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding', 'p', 'n', 'bb-p', 'active', 1, 1, 'seed')");
  return createUnitOfWork(storage.port, () => null);
}

it("ветку попытки проверяет не больше шести раз с удвоением задержки", () => {
  const uow = bindRefs();
  seed("stop", "stopped", "review", "n", "verify");
  const run = (now: number) => uow.run((tx) => {
    const jobs = reserveRefJobs(tx, "n", now);
    for (const job of jobs) finishRefJob(tx, job, now, true);
    return jobs.length;
  });
  expect([
    run(0), run(599_999), run(600_000), run(1_799_999), run(1_800_000), run(4_199_999), run(4_200_000),
    run(8_999_999), run(9_000_000), run(18_599_999), run(18_600_000), run(60_000_000),
  ]).toEqual([
    { ok: true, value: 1 }, { ok: true, value: 0 }, { ok: true, value: 1 }, { ok: true, value: 0 },
    { ok: true, value: 1 }, { ok: true, value: 0 }, { ok: true, value: 1 }, { ok: true, value: 0 },
    { ok: true, value: 1 }, { ok: true, value: 0 }, { ok: true, value: 1 }, { ok: true, value: 0 },
  ]);
  expect(storage.port.get("SELECT value FROM meta WHERE key = 'pipeline:tidy-refs:attempt:stop-review'")).toEqual({ value: "done" });
});

it("резерв ветки попытки переживает перезапуск до записи исхода", () => {
  bindRefs();
  seed("stop", "stopped", "review", "n", "verify");
  const reserve = (now: number) => createUnitOfWork(storage.port, () => null)
    .run((tx) => reserveRefJobs(tx, "n", now).length);
  expect([reserve(0), reserve(60_000), reserve(600_000)]).toEqual([
    { ok: true, value: 1 }, { ok: true, value: 0 }, { ok: true, value: 1 },
  ]);
  expect(storage.port.get("SELECT value FROM meta WHERE key = 'pipeline:tidy-refs:attempt:stop-review'")).toEqual({ value: "1800000:2" });
});

it("отложенные ветки всех видов проверяются по сроку повтора", () => {
  const uow = bindRefs();
  seed("run", "done", "verify", "n", "verify");
  seed("run", "done", "writer");
  storage.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('run', 'p', 'Заявка', 'completed', 1, 1, 'seed')");
  storage.port.run("UPDATE pipeline_run SET branch = 'imperium/run', result = 'merged', result_head = 'head' WHERE campaign_id = 'run'");
  storage.port.run("UPDATE pipeline_card SET head_commit = 'head', head_branch = 'card' WHERE task_id = 'run-writer'");
  storage.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('pipeline:tidy-refs:request:run:head', '100', 1, 1, 'seed'), ('pipeline:tidy-refs:attempt:run-verify', '200:1', 1, 1, 'seed'), ('pipeline:tidy-refs:card:run-writer:card:head', '300', 1, 1, 'seed')");
  expect(uow.run((tx) => reserveRefJobs(tx, "n", 500).map(({ kind }) => kind)))
    .toEqual({ ok: true, value: ["request", "attempt", "card"] });
});

it("архив предлагает треды завершённых карточек и проверяющих с местного узла, кроме главного", () => {
  seed("done", "done", "author");
  seed("done", "done", "review", "n", "verify", "done-author");
  seed("other", "done", "main");
  seed("stop", "stopped", "stopped");
  seed("live", "running", "working");
  seed("pause", "paused", "paused");
  seed("question", "waiting_owner", "waiting");
  seed("remote", "done", "elsewhere", "foreign");
  let id = 0;
  const uow = createUnitOfWork(storage.port, () => null);
  expect(uow.run((tx) => queueTidy(tx, { nodeId: "n", now: 1, newId: () => `o${++id}` })).ok).toBe(true);
  expect(storage.port.all("SELECT kind, payload_json FROM outbox ORDER BY id")).toEqual([
    { kind: "thread.archive", payload_json: '{"campaignId":"done","threadId":"author"}' },
    { kind: "thread.archive", payload_json: '{"campaignId":"done","threadId":"review"}' },
    { kind: "thread.archive", payload_json: '{"campaignId":"stop","threadId":"stopped"}' },
  ]);
  expect(tidyTarget(storage.port, "n", "stop", "review")).toBeUndefined();
  expect(uow.run((tx) => recordLeftover(tx, "n", "done", "review", "/копии/ревью", 3, 10)).ok).toBe(true);
  expect(readLeftovers(storage.port, "done")).toEqual([{ cardId: "done-author", no: 1, path: "/копии/ревью", files: 3 }]);
});

it("в минуту одна порция на весь плагин, отказавший тред второй строки не получает", () => {
  for (let i = 0; i < 12; i++) seed(`r${i}`, "done", `th${i}`);
  let id = 0;
  const tick = (now: number) => createUnitOfWork(storage.port, () => null).run((tx) => queueTidy(tx, { nodeId: "n", now, newId: () => `o${++id}` }));
  const count = () => storage.port.get("SELECT COUNT(*) AS n FROM outbox");
  expect(tick(100).ok).toBe(true);
  expect(count()).toEqual({ n: 10 });
  storage.port.run("UPDATE outbox SET state = 'failed', updated_at = 200 WHERE id = 'o1'");
  expect(tick(60_099).ok).toBe(true);
  expect(count()).toEqual({ n: 10 });
  expect(tick(60_100).ok).toBe(true);
  expect(count()).toEqual({ n: 12 });
});

it("старую уборку принятой карточки повторяет один раз, метка переживает перезапуск", () => {
  seed("one", "done", "old");
  seed("two", "done", "not-merged");
  storage.port.run("UPDATE pipeline_card SET head_commit = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', head_branch = 'card-old', merge_json = '{\"round\":1,\"outcome\":\"merged\",\"files\":[]}' WHERE task_id = 'one-old'");
  storage.port.run("INSERT INTO outbox (id, kind, effect_class, dedupe_key, payload_json, state, created_at, updated_at, created_by) VALUES ('old-delivery', 'thread.archive', 'idempotent', 'pipeline:tidy:delivery:old', '{}', 'done', 0, 0, 'pipeline'), ('other-delivery', 'thread.archive', 'idempotent', 'pipeline:tidy:delivery:not-merged', '{}', 'done', 0, 0, 'pipeline')");
  storage.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('pipeline:tidy:delivery:old', 'old-delivery', 0, 0, 'pipeline'), ('pipeline:tidy:delivery:not-merged', 'other-delivery', 0, 0, 'pipeline')");
  const tick = (now: number) => createUnitOfWork(storage.port, () => null).run((tx) => queueTidy(tx, { nodeId: "n", now, newId: () => `new-${now}` }));
  expect(tick(60_000).ok).toBe(true);
  expect(tick(120_000).ok).toBe(true);
  expect(storage.port.all("SELECT id, payload_json FROM outbox WHERE id LIKE 'new-%'")).toEqual([
    { id: "new-60000", payload_json: '{"campaignId":"one","threadId":"old"}' },
  ]);
});

it("выдача на двойнике BB пропускает чужой тред и реплику владельца, после сбоя продолжает из базы", async () => {
  const fake = createFakeBb();
  const own = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium" });
  const human = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium" });
  const foreign = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: null });
  for (const id of [own, human, foreign]) fake.controls.confirmStop(id);
  fake.controls.writeAsOwner(human);
  seed("one", "done", own);
  seed("two", "stopped", human);
  seed("three", "done", foreign);
  storage.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding', 'p', 'n', 'bb-p', 'active', 1, 1, 'seed')");
  let time = 10;
  let id = 0;
  let fail = true;
  const clock = { ...fake.clock, now: () => time };
  const uow = createUnitOfWork(storage.port, () => null);
  const sdk = {
    ...fake.sdk, threads: {
      ...fake.sdk.threads, archive: (args: Parameters<typeof fake.sdk.threads.archive>[0]) => {
        if (fail) throw new FakeBbHttpError(403, "permission_denied", "первый отказ");
        return fake.sdk.threads.archive(args);
      },
    },
  };
  const bb = { sdk, pluginId: "imperium" } as unknown as TransportsContext["bb"];
  const threads = createThreadsAdapter(sdk, tidyArchiveCheck({
    bb, uow, nodeId: "n", enabled: async () => true, now: clock.now,
  }));
  const dispatcher = () => createDispatcher({
    uow, clock, threads, outbox: createOutboxRepository(uow), isReady: () => true, safeMode: () => null, recoverStops: () => {},
    federation: { sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "нет связи") }) },
  });
  const queue = () => uow.run((tx) => queueTidy(tx, { nodeId: "n", now: time, newId: () => `o${++id}` }));
  expect(queue().ok).toBe(true);
  const first = dispatcher();
  first.start();
  try {
    expect(await first.tick()).toMatchObject({ done: 2, retried: 1 });
    expect(fake.calls.filter((call) => call.method === "threads.archive")).toEqual([]);
    time = 60_009;
    expect(await first.tick()).toMatchObject({ claimed: 0 });
  } finally {
    first.stop();
  }
  const second = dispatcher();
  second.start();
  try {
    fail = false;
    time = 70_000;
    expect(queue().ok).toBe(true);
    expect(await second.tick()).toMatchObject({ done: 1, failed: 0 });
    const calls = fake.calls.filter((call) => call.method === "threads.archive");
    expect(calls.map((call) => (call.args as { threadId: string }).threadId)).toEqual([own]);
    expect((await fake.sdk.threads.get({ threadId: own })).archivedAt).not.toBeNull();
    expect((await fake.sdk.threads.get({ threadId: human })).archivedAt).toBeNull();
    expect((await fake.sdk.threads.get({ threadId: foreign })).archivedAt).toBeNull();
  } finally {
    second.stop();
  }
});

it.each([
  { files: 2, unmerged: true, leftovers: [{ cardId: "run-thr_fake_1", no: 1, path: "/копии/карточка", files: 2 }] },
  { files: 0, unmerged: true, leftovers: [] },
])("копия остаётся при невлитой вершине, число незакоммиченных файлов — $files", async ({ files, unmerged, leftovers }) => {
  const fake = createFakeBb();
  const id = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium" });
  fake.controls.confirmStop(id);
  seed("run", "done", id);
  storage.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding', 'p', 'n', 'bb-p', 'active', 1, 1, 'seed')");
  const uow = createUnitOfWork(storage.port, () => null);
  const calls: unknown[] = [];
  const sdk = {
    ...fake.sdk,
    threads: {
      ...fake.sdk.threads,
      get: async (args: { threadId: string }) => ({ ...await fake.sdk.threads.get(args), environmentId: "env", workEnvironmentIds: ["env"] }),
      list: () => fake.sdk.threads.list({ threadIds: [id], limit: 50 }),
    },
    projects: { get: async () => ({ sources: [{ type: "local_path", hostId: "h", path: "/проект", isDefault: true }] }) },
    environments: { get: async () => ({ hostId: "h", path: "/копии/карточка", branchName: "card/r" }) },
  };
  const bb = {
    sdk, pluginId: "imperium",
    hosts: { experimental_client: () => ({ call: async (method: string, input: unknown) => {
      calls.push([method, input]);
      return method === "inspectCardCopy" ? { ok: true, files, unmerged } : { ok: true, headCommit: "a".repeat(40) };
    } }) },
  } as unknown as TransportsContext["bb"];
  const check = tidyArchiveCheck({ bb, uow, nodeId: "n", enabled: async () => true, now: () => 10 });
  const port = createThreadsAdapter(sdk, check);
  expect(await port.archiveThread({ threadId: id, campaignId: "run" })).toEqual({ ok: true, value: { archived: false } });
  expect(calls).toEqual([
    ["collectRepoFacts", { path: "/проект" }],
    ["inspectCardCopy", { path: "/копии/карточка", repository: "/проект", request: "run" }],
  ]);
  expect(fake.calls.filter((call) => call.method === "threads.archive")).toEqual([]);
  expect(readLeftovers(storage.port, "run")).toEqual(leftovers);
});

function harness() {
  const fake = createFakeBb();
  const uow = createUnitOfWork(storage.port, () => null);
  const outbox = createOutboxRepository(uow);
  storage.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding', 'p', 'n', 'bb-p', 'active', 1, 1, 'seed')");
  const thread = (run?: string, lifecycleOwnerThreadId?: string) => {
    const id = fake.controls.seedForeignThread({ projectId: "bb-p", originPluginId: "imperium", ...(lifecycleOwnerThreadId === undefined ? {} : { lifecycleOwnerThreadId }) });
    fake.controls.confirmStop(id);
    if (run !== undefined) {
      if (lifecycleOwnerThreadId !== undefined && tidyTarget(storage.port, "n", run, lifecycleOwnerThreadId)) {
        seed(run, "done", id, "n", "verify", `${run}-${lifecycleOwnerThreadId}`);
      } else {
        seed(run, "done", id);
      }
    }
    return id;
  };
  return { fake, outbox, thread, uow };
}

it.each([
  { change: "копия изменилась во время истории", expected: ["тред", "история", "история", "тред", "копия env", "git /копии/env"] },
  { change: "окружение сменилось", expected: ["тред", "история", "история", "тред"] },
  { change: "свежее чтение не удалось", expected: ["тред", "история", "история", "тред"] },
  { change: "в каскаде появился чужой тред", expected: ["тред", "история", "история", "тред", "копия env", "git /копии/env", "каскад"] },
  { change: "копия чистая", expected: ["тред", "история", "история", "тред", "копия env", "git /копии/env", "каскад", "архив"] },
])("последние проверки архива: $change", async ({ change, expected }) => {
  const { fake, thread, uow } = harness();
  const id = thread("run");
  const calls: string[] = [];
  let reads = 0;
  let historyRead = false;
  expect(uow.run((tx) => rememberEnvironment(tx, id, "env", 10)).ok).toBe(true);
  const sdk = {
    ...fake.sdk,
    threads: {
      ...fake.sdk.threads,
      get: async (args: Parameters<typeof fake.sdk.threads.get>[0]) => {
        calls.push("тред");
        reads += 1;
        if (reads === 2 && change === "свежее чтение не удалось") throw new Error("нет связи");
        const environmentId = reads === 2 && change === "окружение сменилось" ? "env-other" : "env";
        return { ...await fake.sdk.threads.get(args), environmentId, workEnvironmentIds: [environmentId] };
      },
      list: () => fake.sdk.threads.list({ threadIds: [id], limit: 50 }),
      events: { list: (args: Parameters<typeof fake.sdk.threads.events.list>[0]) => {
        calls.push("история");
        historyRead = true;
        return fake.sdk.threads.events.list(args);
      } },
      experimental_listCascade: async () => {
        calls.push("каскад");
        const cascadeThreadIds = historyRead && change === "в каскаде появился чужой тред" ? [id, "foreign"] : [id];
        return { threads: [{ threadId: id, cascadeThreadIds }] };
      },
      archive: (args: Parameters<typeof fake.sdk.threads.archive>[0]) => {
        calls.push("архив");
        return fake.sdk.threads.archive(args);
      },
    },
    projects: { get: async () => ({ sources: [{ type: "local_path", hostId: "h", path: "/проект", isDefault: true }] }) },
    environments: { get: async ({ environmentId }: { environmentId: string }) => {
      calls.push(`копия ${environmentId}`);
      return { hostId: "h", path: `/копии/${environmentId}`, branchName: "card/r" };
    } },
  };
  const bb = { sdk, pluginId: "imperium", hosts: { experimental_client: () => ({
    call: async (method: string, input: { path: string }) => {
      if (method !== "inspectCardCopy") return { ok: true, headCommit: "a".repeat(40) };
      calls.push(`git ${input.path}`);
      return { ok: true, files: historyRead && change === "копия изменилась во время истории" ? 1 : 0, unmerged: false };
    },
  }) } } as unknown as TransportsContext["bb"];
  const port = createThreadsAdapter(sdk, tidyArchiveCheck({ bb, uow, nodeId: "n", enabled: async () => true, now: () => 10 }));
  await port.archiveThread({ threadId: id, campaignId: "run" });
  expect(calls).toEqual(expected);
});

it("третья попытка закрывает одно намерение и не закрывает остальные треды", async () => {
  const { fake, outbox, thread, uow } = harness();
  const refused = thread("run");
  let time = 10;
  let next = 0;
  let attempted = 0;
  const queue = () => uow.run((tx) => queueTidy(tx, { nodeId: "n", now: time, newId: () => `o${++next}` }));
  const sdk = { ...fake.sdk, threads: { ...fake.sdk.threads, archive: (args: Parameters<typeof fake.sdk.threads.archive>[0]) => {
    if (args.threadId === refused) {
      attempted += 1;
      throw new FakeBbHttpError(403, "permission_denied", "отказ");
    }
    return fake.sdk.threads.archive(args);
  } } };
  const bb = { sdk, pluginId: "imperium" } as unknown as TransportsContext["bb"];
  const dispatcher = createDispatcher({
    uow, outbox, clock: { ...fake.clock, now: () => time }, isReady: () => true, safeMode: () => null, recoverStops: () => {},
    threads: createThreadsAdapter(sdk, tidyArchiveCheck({ bb, uow, nodeId: "n", enabled: async () => true, now: () => time })),
    federation: { sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "нет связи") }) },
  });
  dispatcher.start();
  try {
    for (const at of [10, 60_010, 120_010]) {
      time = at;
      expect(queue().ok).toBe(true);
      await dispatcher.tick();
    }
    const nextThread = thread("another");
    time = 180_010;
    expect(queue().ok).toBe(true);
    await dispatcher.tick();
    expect(attempted).toBe(3);
    expect(storage.port.all("SELECT id, state, attempts FROM outbox ORDER BY id")).toEqual([
      { id: "o1", state: "failed", attempts: 3 },
      { id: "o2", state: "done", attempts: 1 },
    ]);
    expect((await fake.sdk.threads.get({ threadId: refused })).archivedAt).toBeNull();
    expect((await fake.sdk.threads.get({ threadId: nextThread })).archivedAt).not.toBeNull();
  } finally {
    dispatcher.stop();
  }
});

it("наблюдатель сам будит выдачу в срок повтора уборки", () => {
  const { outbox, thread, uow } = harness();
  thread("run");
  uow.run((tx) => queueTidy(tx, { nodeId: "n", now: 10, newId: () => "o1" }));
  outbox.claim(10, 1);
  expect(outbox.release("o1", { now: 10, nextAt: 60_010 }).ok).toBe(true);
  let time = 60_009;
  let wakes = 0;
  const watch = retryWaker(uow.read, () => time, () => { wakes += 1; }, () => {});
  watch();
  expect(wakes).toBe(0);
  time = 60_010;
  watch();
  expect(wakes).toBe(1);
});

it("рестарт после вызова архива перед отметкой ставит намерение на чтение", () => {
  const { outbox, thread, uow } = harness();
  thread("run");
  uow.run((tx) => queueTidy(tx, { nodeId: "n", now: 10, newId: () => "o1" }));
  expect(outbox.claim(10, 1).ok).toBe(true);
  expect(outbox.recoverOnStart(20)).toEqual({ ok: true, value: { toUnknown: 1, toPending: 0 } });
  expect(outbox.claim(20, 1)).toEqual({ ok: true, value: [] });
});

it.each([
  { restored: false, calls: ["thr_fake_2", "thr_fake_1"], states: [{ id: "o1", state: "done" }, { id: "o2", state: "done" }] },
  { restored: true, calls: ["thr_fake_2"], states: [{ id: "o1", state: "failed" }, { id: "o2", state: "done" }] },
])("зависимый уходит своим намерением, возвращён владельцем: $restored", async ({ restored, calls, states }) => {
  const { fake, outbox, thread, uow } = harness();
  const parent = thread("run");
  const child = thread("run", parent);
  let time = 10;
  let next = 0;
  const bb = { sdk: fake.sdk, pluginId: "imperium" } as unknown as TransportsContext["bb"];
  const clock = { ...fake.clock, now: () => time };
  const dispatcher = createDispatcher({
    uow, outbox, clock, isReady: () => true, safeMode: () => null, recoverStops: () => {},
    threads: createThreadsAdapter(fake.sdk, tidyArchiveCheck({ bb, uow, nodeId: "n", enabled: async () => true, now: clock.now })),
    federation: { sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "нет связи") }) },
  });
  expect(uow.run((tx) => queueTidy(tx, { nodeId: "n", now: time, newId: () => `o${++next}` })).ok).toBe(true);
  dispatcher.start();
  try {
    expect(await dispatcher.tick()).toMatchObject({ done: 1, retried: 1 });
    if (restored) fake.controls.unarchiveThread(child);
    for (const at of [60_010, 120_010]) {
      time = at;
      await dispatcher.tick();
    }
    const archived = fake.calls.filter((call) => call.method === "threads.archive");
    expect(archived.map((call) => (call.args as { threadId: string }).threadId)).toEqual(calls);
    expect(storage.port.all("SELECT id, state FROM outbox ORDER BY id")).toEqual(states);
  } finally {
    dispatcher.stop();
  }
});

it("архивы нескольких заявок делят скользящую минуту, счётчик живёт между запусками", async () => {
  const { fake, thread } = harness();
  const ids = Array.from({ length: 11 }, (_, i) => thread(`r${i}`));
  let time = 10;
  const bb = { sdk: fake.sdk, pluginId: "imperium" } as unknown as TransportsContext["bb"];
  const makePort = () => createThreadsAdapter(fake.sdk, tidyArchiveCheck({
    bb, nodeId: "n", enabled: async () => true, now: () => time, uow: createUnitOfWork(storage.port, () => null),
  }));
  const port = makePort();
  for (const [i, id] of ids.slice(0, 10).entries()) {
    time = i < 5 ? 10 : 30_010;
    expect(await port.archiveThread({ threadId: id, campaignId: `r${i}` })).toEqual({ ok: true, value: { archived: true } });
  }
  const last = { threadId: ids[10]!, campaignId: "r10" };
  const again = makePort();
  time = 60_009;
  expect(await again.archiveThread(last)).toMatchObject({ ok: false });
  expect(fake.calls.filter((call) => call.method === "threads.archive")).toHaveLength(10);
  time = 60_010;
  expect(await again.archiveThread(last)).toEqual({ ok: true, value: { archived: true } });
  expect(fake.calls.filter((call) => call.method === "threads.archive")).toHaveLength(11);
});

it.each([
  { returned: false, note: "cleanup_thread_archived" },
  { returned: true, note: "cleanup_thread_open" },
])("сверка потерянного ответа закрывает намерение: $note", async ({ returned, note }) => {
  const { fake, outbox, thread, uow } = harness();
  const id = thread("run");
  let time = 10;
  let unreadable = false;
  const sdk = { ...fake.sdk, threads: {
    ...fake.sdk.threads, get: (args: Parameters<typeof fake.sdk.threads.get>[0]) => {
      if (unreadable) throw new Error("чтение временно недоступно");
      return fake.sdk.threads.get(args);
    },
    archive: async (args: Parameters<typeof fake.sdk.threads.archive>[0]) => {
      await fake.sdk.threads.archive(args);
      throw new Error("BB потерял ответ");
    },
  } };
  const bb = { sdk, pluginId: "imperium" } as unknown as TransportsContext["bb"];
  const dispatcher = createDispatcher({
    uow, outbox, clock: { ...fake.clock, now: () => time }, isReady: () => true, safeMode: () => null, recoverStops: () => {},
    threads: createThreadsAdapter(sdk, tidyArchiveCheck({ bb, uow, nodeId: "n", enabled: async () => true, now: () => time })),
    federation: { sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "нет связи") }) },
  });
  const queue = () => uow.run((tx) => queueTidy(tx, { nodeId: "n", now: time, newId: () => "o1" }));
  queue();
  dispatcher.start();
  try {
    expect(await dispatcher.tick()).toMatchObject({ unknown: 1, retried: 0 });
    if (returned) fake.controls.unarchiveThread(id);
    unreadable = true;
    await reconcileTidy(bb, uow, () => time);
    expect(storage.port.get("SELECT state, next_at FROM outbox")).toEqual({ state: "unknown", next_at: 60_010 });
    unreadable = false;
    time = 60_010;
    expect(queue().ok).toBe(true);
    await reconcileTidy(bb, uow, () => time);
    expect(await dispatcher.tick()).toMatchObject({ claimed: 0 });
    expect(storage.port.all("SELECT id, state, attempts, last_error FROM outbox")).toEqual([
      { id: "o1", state: "done", attempts: 1, last_error: note },
    ]);
    expect(fake.calls.filter((call) => call.method === "threads.archive")).toHaveLength(1);
    expect((await fake.sdk.threads.get({ threadId: id })).archivedAt === null).toBe(returned);
  } finally {
    dispatcher.stop();
  }
});

it("события архива не дают новой порции, срок повтора будит выдачу без событий", async () => {
  const { fake, outbox, thread, uow } = harness();
  const refused = thread("r00");
  for (let i = 1; i < 12; i++) thread(`r${String(i).padStart(2, "0")}`);
  const triedAt: number[] = [];
  let first = true;
  const disposers: Array<() => void> = [];
  const sdk = { ...fake.sdk, threads: {
    ...fake.sdk.threads, archive: (args: Parameters<typeof fake.sdk.threads.archive>[0]) => {
      triedAt.push(Date.now());
      if (args.threadId === refused && first) {
        first = false;
        throw new FakeBbHttpError(403, "permission_denied", "первый отказ");
      }
      return fake.sdk.threads.archive(args);
    },
  } };
  const bb = {
    sdk, pluginId: "imperium", events: fake.bbEvents, onDispose: (work: () => void) => disposers.push(work),
    log: { warn: () => undefined },
  } as unknown as TransportsContext["bb"];
  const clock = { ...fake.clock, now: () => Date.now() };
  const dispatcher = createDispatcher({
    uow, outbox, clock, isReady: () => true, safeMode: () => null, recoverStops: () => {},
    threads: createThreadsAdapter(sdk, tidyArchiveCheck({ bb, uow, nodeId: "n", enabled: async () => true, now: () => Date.now() })),
    federation: { sendToNode: async () => ({ ok: false, error: adapterError("AdapterUnsupported", "нет связи") }) },
  });
  let calls = Promise.resolve();
  const wake = () => { calls = calls.then(async () => { await dispatcher.tick(); }); };
  const context = {
    bb, nodeId: "n", clock, storage: { uow }, tidyEnabled: async () => true,
    boundary: {}, application: {}, reconciled: () => true, wake,
  } as unknown as TransportsContext;
  vi.useFakeTimers();
  vi.setSystemTime(0);
  dispatcher.start();
  try {
    pipelineTicks({}, () => () => { throw new Error("Завершённая заявка не выдаёт команд"); }, { call: () => ({}) }, () => undefined)(context);
    await vi.advanceTimersByTimeAsync(1_000);
    await calls;
    expect(triedAt).toEqual([1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000]);
    await vi.advanceTimersByTimeAsync(59_999);
    await calls;
    expect(storage.port.get("SELECT COUNT(*) AS n FROM outbox")).toEqual({ n: 10 });
    await vi.advanceTimersByTimeAsync(1);
    await calls;
    expect(storage.port.all("SELECT payload_json, state, attempts, last_error FROM outbox WHERE state <> 'done'")).toEqual([]);
    expect(triedAt.slice(10)).toEqual([61_000, 61_000, 61_000]);
    expect(storage.port.get("SELECT COUNT(*) AS n FROM outbox WHERE state = 'done'")).toEqual({ n: 12 });
  } finally {
    for (const dispose of disposers) dispose();
    dispatcher.stop();
    vi.useRealTimers();
  }
});
