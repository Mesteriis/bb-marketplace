import { beginGraphJob, finishGraphJob, nextGraphJob, queueGraph, settleGraphBuilder } from "../src/core/storage/code-graph.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { refreshProjectMapWork } from "../src/adapters/bb/project-map-refresh.ts";
import { holdLostIntroduction } from "../src/core/orchestration/pipeline/introduction.ts";
import { finishProjectMapCheck, waitForProjectMapCheck } from "../src/core/storage/project-map-brief.ts";
import { activeMapRefreshes } from "../src/core/storage/project-map-refresh.ts";
import { bbOfSource } from "./support/p3c-repo-facts.ts";
import { fakeSource } from "./support/projects-kit.ts";
import type { SqlReader } from "../src/core/storage/sql-port.ts";
import { createMapGraphCache } from "../src/core/application/project-map-graph.ts";
import { pinAvailableMapBrief, pinMapBrief } from "../src/core/application/project-map-brief.ts";
import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { planMapRefresh } from "../src/core/domain/project-map-refresh.ts";
import { pipelineRunsPort } from "../src/core/orchestration/pipeline/run-port.ts";
import { addCard, createRun, readRun, saveVersion, startRun } from "../src/core/orchestration/pipeline/store.ts";
import { existingProjectPipeline } from "../src/core/orchestration/pipeline/builtin-existing-project.ts";
import { createUnitOfWork, type Tx } from "../src/core/storage/unit-of-work.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { deleteProjectMap, readProjectMap, saveProjectMap } from "../src/core/storage/project-map.ts";
import { mapAutoRefresh, nextMapRefresh, setMapAutoRefresh } from "../src/core/storage/project-map-refresh.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";

const commit = "1234567890123456789012345678901234567890";
const head = "2222222222222222222222222222222222222222";
const sourceAt = (name: string) => ({ type: "local_path" as const, hostId: "host-own", path: "/srv/" + name });
const keyAt = (name: string) => projectSourceKey(sourceAt(name));
const stamp = { actor: "owner", now: 1000 };
let store: TestStorage;
let uow: ReturnType<typeof createUnitOfWork>;
const map = {
  overview: "Старая карта", howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [],
  parts: [
    { key: "a", title: "Приём", purpose: "Принимает файлы", paths: ["src/input/a.ts"], mainFiles: ["src/input/a.ts"], tests: [], dependsOn: [] },
    { key: "b", title: "Вывод", purpose: "Отдаёт файлы", paths: ["src/output/b.ts"], mainFiles: [], tests: [], dependsOn: [] },
  ],
};

function write<T>(fn: (tx: Tx) => T): T {
  const result = uow.run(fn);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
beforeEach(() => {
  store = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: store.port, host: store.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(store.port, () => null);
  write(tx => {
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p', 'Стенд', 1, 1, 'owner')");
    tx.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b', 'p', 'n1', 'bb', 'active', 1, 1, 'owner')");
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('node_id','n1',1,1,'seed') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    saveProjectMap(tx, { projectId: "p", runId: "intro", bindingId: "b", sourceKey: keyAt("bb"), commit, map, now: 1 });
    const pipeline = existingProjectPipeline(model_id => ({ provider_id: "claude-code", model_id }));
    expect(saveVersion(tx, { id: pipeline.id, name: pipeline.name, definition: pipeline.definition, base_version: 0 }, stamp)).toEqual({ ok: true, version: 1 });
    const develop = developmentPipeline(model_id => ({ provider_id: "claude-code", model_id }));
    const definition = { ...develop.definition, stages: [develop.definition.stages[0]!, develop.definition.stages.at(-1)!] };
    expect(saveVersion(tx, { id: "ordinary", name: "Обычная работа", definition, base_version: 0 }, stamp)).toEqual({ ok: true, version: 1 });
  });
});
afterEach(() => store.close());

function work(id: string, project = "p") {
  write(tx => {
    tx.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES (?, ?, ?, 'active', 1, 1, 'owner')", [id, project, id]);
    createRun(tx, { campaign_id: id, pipeline_id: "ordinary", branch: `imperium/${id}` }, stamp);
    expect(startRun(tx, id, stamp)).toBe(true);
  });
}

it("снимок справки остаётся тем же в круге и обновляется на новом круге", () => {
  const target = { taskId: "card", runId: "run", projectId: "p", round: 1, role: "imperium-analyst", text: "Приём" };
  const brief = write(tx => pinMapBrief(tx, target, 1000));
  expect(brief.projectMap).toContain("Старая карта");
  expect(brief.projectMap).toContain("не проверено");
  write(tx => saveProjectMap(tx, { projectId: "p", runId: "new", bindingId: "b", sourceKey: keyAt("bb"), commit: head, map: { ...map, overview: "Новая карта" }, now: 2 }));
  expect(write(tx => pinMapBrief(tx, target, 2000))).toEqual(brief);
  expect(write(tx => pinMapBrief(tx, { ...target, round: 2 }, 3000)).projectMap).toContain("Новая карта");
});

it("готовит связи до пуска и показывает коммит устаревшего графа", () => {
  const target = { taskId: "card", runId: "run", projectId: "p", bindingId: "b", round: 1,
    role: "imperium-developer", paths: ["src/input"], text: "" };
  write(tx => {
    queueGraph(tx, "p", commit, 1000);
    const lease = beginGraphJob(tx, nextGraphJob(tx)!, { token: "build-1", bindingId: "b", sourceKey: keyAt("bb"), commit })!;
    settleGraphBuilder(tx, lease, "builder", { ok: true, commit, counts: { files: 2, symbols: 0, edges: 1 }, bytes: 42, ms: 5,
      files: [{ from: "src/input/a.ts", to: "src/output/b.ts", line: 2 }] }, 1001);
    finishGraphJob(tx, lease);
  });
  const cache = createMapGraphCache();
  const select = vi.fn<(statement: string) => void>();
  const reader: SqlReader = {
    get: store.port.get.bind(store.port),
    all(statement, args) {
      select(statement);
      return store.port.all(statement, args);
    },
  };
  expect(cache.prepare(reader, { ...target, projectId: "no-map" })).toBeUndefined();
  expect(cache.prepare(reader, { ...target, role: "imperium-reviewer" })).toBeUndefined();
  expect(select).not.toHaveBeenCalled();
  const observed = cache.read(reader, target.projectId);
  const prepared = cache.prepare(reader, target);
  expect(prepared).toBe(observed);
  expect(cache.prepare(reader, target)).toBe(prepared);
  expect(select.mock.calls.filter(([statement]) => statement.includes("payload_json"))).toHaveLength(1);
  const pin = (focus: typeof target) => write(tx => pinMapBrief({
    ...tx, all: (statement, args) => {
      if (statement.includes("payload_json")) throw new Error("Граф разобран внутри пуска");
      return tx.all(statement, args);
    },
  }, focus, 1002, undefined, cache.current(tx, focus, prepared)));
  expect(pin(target).projectMapBlocks?.at(-1)).toBe("\nСвязь из кода: Приём → Вывод (1)");
  write(tx => queueGraph(tx, "p", head, 1003));
  const next = { ...target, round: 2 };
  const stale = cache.prepare(reader, next);
  expect(select.mock.calls.filter(([statement]) => statement.includes("payload_json"))).toHaveLength(1);
  expect(write(tx => pinMapBrief(tx, next, 1004, undefined, cache.current(tx, next, stale))).projectMap)
    .toContain("Связь из кода по коммиту 1234567: Приём → Вывод (1)");
});

it("влитая заявка ставит маркер в той же транзакции, оставленная ветка его не ставит", () => {
  work("keep");
  work("merge");
  write(tx => pipelineRunsPort.finish(tx, "keep", "branch_kept", stamp));
  expect(nextMapRefresh(store.port, 1000)).toBeUndefined();
  expect(nextGraphJob(store.port)).toBeUndefined();
  expect(() => write(tx => {
    pipelineRunsPort.finish(tx, "merge", "merged", stamp);
    expect(nextMapRefresh(tx, 1000)).toMatchObject({ projectId: "p", source: "merge" });
    expect(nextGraphJob(tx)).toEqual({ projectId: "p", commit: null, queuedAt: 1000, eventNo: 1 });
    throw new Error("Сбой до записи результата");
  })).toThrow("Сбой до записи результата");
  expect(nextMapRefresh(store.port, 1000)).toBeUndefined();
  expect(nextGraphJob(store.port)).toBeUndefined();
  write(tx => {
    pipelineRunsPort.finish(tx, "merge", "merged", stamp);
    pipelineRunsPort.finish(tx, "merge", "merged", stamp);
  });
  expect(nextMapRefresh(store.port, 1000)).toMatchObject({ projectId: "p", source: "merge", retries: 0 });
  expect(nextGraphJob(store.port)).toEqual({ projectId: "p", commit: null, queuedAt: 1000, eventNo: 1 });
  expect(readProjectMap(store.port, "p")?.commit).toBe("1234567890123456789012345678901234567890");
});

it("выключатель по умолчанию включён, выключение и удаление карты снимают маркер", () => {
  work("first");
  work("later");
  expect(mapAutoRefresh(store.port, "p")).toBe(true);
  write(tx => pipelineRunsPort.finish(tx, "first", "merged", stamp));
  write(tx => setMapAutoRefresh(tx, "p", false, stamp));
  expect(nextMapRefresh(store.port, 1000)).toBeUndefined();
  write(tx => pipelineRunsPort.finish(tx, "later", "merged", stamp));
  expect(nextMapRefresh(store.port, 1000)).toBeUndefined();
  write(tx => {
    setMapAutoRefresh(tx, "p", true, stamp);
    deleteProjectMap(tx, "p");
  });
  expect(nextMapRefresh(store.port, 1000)).toBeUndefined();
});

it("новый соседний файл входит в ближайшую часть, чужой путь оставляет карту неполной", () => {
  const files = ["src/input/a.ts", "src/input/near.ts", "src/output/b.ts", "other/new.ts"].map(path => ({ path, kind: "text" as const, lines: 5, bytes: 80 }));
  const plan = planMapRefresh(map, { commit: head, dirty: false, files }, ["src/input/near.ts", "other/new.ts"]);
  expect(plan.parts.map(part => [part.key, part.paths])).toEqual([
    ["a", ["src/input/a.ts", "src/input/near.ts"]], ["b", ["src/output/b.ts"]],
  ]);
  expect(plan.selected).toEqual(["a"]);
  expect(plan.incomplete).toBe(true);
  expect(plan.unread).toEqual([{ path: "other/new.ts", reason: "Файл вне частей карты" }]);
});

it("фоновые карточки уступают работе владельца, даже когда стартовали раньше", async () => {
  const { launchSweep } = await import("../src/core/orchestration/pipeline/fair-seats.ts");
  const order: string[] = [];
  const sweep = launchSweep(uow, () => false);
  sweep.offer({ runId: "refresh", taskId: "read", seat: "author", startedAt: 1, background: true,
    async launch() { order.push("refresh"); } });
  sweep.offer({ runId: "owner", taskId: "write", seat: "author", startedAt: 2,
    async launch() { order.push("owner"); } });
  await sweep.drain();
  expect(order).toEqual(["owner", "refresh"]);
});

it("при отказах делает три повтора и сохраняет старую карту", async () => {
  const { settlePendingMapRefresh } = await import("../src/core/storage/project-map-refresh.ts");
  work("merge");
  write(tx => pipelineRunsPort.finish(tx, "merge", "merged", stamp));
  for (const [at, retries] of [[1000, 0], [16000, 1], [46000, 2], [106000, 3]] as const) {
    const job = nextMapRefresh(store.port, at);
    expect(job?.retries).toBe(retries);
    write(tx => settlePendingMapRefresh(tx, job!, true, { actor: "pipeline", now: at }));
  }
  expect(nextMapRefresh(store.port, 1_000_000)).toBeUndefined();
  expect([...readProjectMap(store.port, "p")!.stale]).toEqual(["a", "b"]);
});

it("неполнота сохраняется при повторной сверке того же коммита", async () => {
  const { markStaleParts } = await import("../src/core/storage/project-map.ts");
  write(tx => {
    saveProjectMap(tx, { projectId: "p", runId: "intro", bindingId: "b", sourceKey: keyAt("bb"), commit, now: 1, incomplete: true,
      map: { ...map, unread: [{ path: "other/new.ts", reason: "Файл вне частей карты" }] } });
    markStaleParts(tx, "p", commit, []);
  });
  expect(readProjectMap(store.port, "p")?.incomplete).toBe(true);
});

it("такт пускает только изменившиеся части, закрывает обновление и оставляет один новый маркер", async () => {
  const { activeIntroductionPlan, readIntroductionOptions } = await import("../src/core/orchestration/pipeline/introduction.ts");
  const { refreshProjectMapWork } = await import("../src/adapters/bb/project-map-refresh.ts");
  const { drive } = await import("../src/core/orchestration/pipeline/driver.ts");
  const { projectMapRecorder } = await import("../src/core/orchestration/pipeline/project-map-record.ts");
  const { readIntroductionReports, saveIntroductionReport } = await import("../src/core/storage/introduction-reports.ts");
  const { activeMapRefreshes } = await import("../src/core/storage/project-map-refresh.ts");
  const { bbOfSource } = await import("./support/p3c-repo-facts.ts");
  const { fakeSource } = await import("./support/projects-kit.ts");
  const files = ["src/input/a.ts", "src/input/near.ts", "src/output/b.ts", "other/new.ts"]
    .map(path => ({ path, kind: "text" as const, lines: 5, bytes: 80 }));
  const repository = bbOfSource(fakeSource(), "n1");
  const client = repository.hosts.experimental_client;
  repository.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
    const transport = client(options);
    return { ...transport, call: async (method: string, ...args: unknown[]) => {
      if (method === "readProjectMapChanges") return { ok: true, head, changedPaths: ["src/input/a.ts", "src/input/near.ts", "other/new.ts"] };
      if (method === "readProjectInventory") return { ok: true, value: { commit: head, dirty: false, files } };
      return Reflect.apply(transport.call, transport, [method, ...args]);
    } };
  }) as typeof client;
  work("a-merge");
  work("b-merge");
  work("c-merge");
  write(tx => pipelineRunsPort.finish(tx, "a-merge", "merged", stamp));
  let ids = 0;
  await refreshProjectMapWork({
    bb: repository, nodeId: "n1", storage: { uow }, clock: { now: () => 2000 }, stopping: () => false,
  } as unknown as Parameters<typeof refreshProjectMapWork>[0], () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`, new AbortController().signal);
  const started = activeMapRefreshes(store.port);
  expect(started).toHaveLength(1);
  const id = started[0]!.runId;
  expect(readIntroductionOptions(store.port, id)).toEqual({ refresh: true, map: true, review: false, bindingId: "b", sourceKey: keyAt("bb"), commit: "2222222222222222222222222222222222222222" });
  expect(store.port.get("SELECT title FROM campaign WHERE id=?", [id])).toEqual({ title: "Обновление карты: Стенд" });
  expect(activeIntroductionPlan(store.port, id)?.plan.cards.map(card => card.key)).toEqual(["a"]);
  write(tx => {
    pipelineRunsPort.finish(tx, "b-merge", "merged", { actor: "owner", now: 2100 });
    pipelineRunsPort.finish(tx, "c-merge", "merged", { actor: "owner", now: 2200 });
    tx.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
      VALUES ('report',?,'p','Чтение','accepted','runnable',1,1,'seed')`, [id]);
    addCard(tx, { task_id: "report", campaign_id: id, stage_key: "ex-read", kind: "work", plan_key: "a", role: null, label: null,
      what: null, commands: null, subject_task_id: null, step: null, round: 1 }, stamp);
    saveIntroductionReport(tx, { taskId: "report", cardRound: 1, planRound: 1, masked: 0,
      report: { purpose: "Новый приём", mainFiles: ["src/input/a.ts"], tests: [], dependsOn: ["b"] } });
  });
  const unused = () => { throw new Error("неожиданный вызов"); };
  await drive({
    uow, nodeId: "n1", now: () => 3000, newId: unused, command: unused, machine: async () => undefined, profile: unused,
    caps: () => ({ authors: 4, reviewers: 4 }), turnStates: async () => new Map(),
    branch: { open: unused, workspaceOf: unused, commit: unused, merge: unused, put: unused, changes: unused,
      cardScope: unused, branchOf: unused, ahead: unused, head: unused },
    stopped: () => false, report: error => { throw error; }, refusals: new Map(), running: new Set(), detach: unused,
    core: { call: unused }, readFile: unused, introductionRecord: projectMapRecorder(readIntroductionReports),
  }, id);
  expect(readRun(store.port, id)).toMatchObject({ state: "done", stage_key: "ex-record" });
  expect(readProjectMap(store.port, "p")).toMatchObject({ commit: "2222222222222222222222222222222222222222", incomplete: true,
    map: { parts: [{ key: "a", purpose: "Новый приём", paths: ["src/input/a.ts", "src/input/near.ts"] }, { key: "b", purpose: "Отдаёт файлы" }] } });
  expect(activeMapRefreshes(store.port)).toEqual([]);
  expect(nextMapRefresh(store.port, 3000)).toEqual({ source: "c-merge", projectId: "p", retries: 0, after: 2200 });
});

it("проверка при пуске ограничена оставшимся временем, и поздний ответ не обновляет карту", async () => {
  const { projectMapAfterLaunch } = await import("../src/adapters/bb/rpc-project-map.ts");
  const { projectMapCheck, waitForProjectMapCheck } = await import("../src/core/storage/project-map-brief.ts");
  const { bbOfSource } = await import("./support/p3c-repo-facts.ts");
  const { fakeSource } = await import("./support/projects-kit.ts");
  work("run");
  write(tx => waitForProjectMapCheck(tx, "run", 1000));
  const repository = bbOfSource(fakeSource(), "n1");
  const client = repository.hosts.experimental_client;
  let observedTimeout: unknown;
  let answer!: (result: unknown) => void;
  repository.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
    const transport = client(options);
    return { ...transport, call: async (_method: string, _input: unknown, opts: { timeoutMs: number }) => {
      observedTimeout = opts.timeoutMs;
      return new Promise(resolve => { answer = resolve; });
    } };
  }) as typeof client;
  const receipt = { status: "ok", event_id: "event", entity_refs: [{ type: "pipeline_run", id: "run", rev: 1 }] } as const;
  const execute = projectMapAfterLaunch({
    bb: repository, nodeId: "n1", storage: { uow }, clock: { now: () => 8980 }, stopping: () => false,
  } as unknown as Parameters<typeof projectMapAfterLaunch>[0], async () => receipt);
  const args = [{ name: "pipeline.run.start" }, undefined, () => false] as unknown as Parameters<typeof execute>;
  expect(await execute(...args)).toBe(receipt);
  expect(observedTimeout).toBe(20);
  expect(projectMapCheck(store.port, "run")).toMatchObject({ status: "unchecked", until: 9000 });
  answer({ ok: true, head, changedPaths: ["src/input/a.ts"] });
  await Promise.resolve();
  expect([...readProjectMap(store.port, "p")!.stale]).toEqual([]);
});

function refreshHarness(changedPaths: readonly string[], missingCommit = false) {
  const repository = bbOfSource(fakeSource(), "n1");
  const client = repository.hosts.experimental_client;
  let moved = false;
  const get = repository.sdk.projects.get;
  repository.sdk.projects.get = async input => moved ? { id: input.projectId, sources: [
    { ...sourceAt("replacement"), isDefault: true },
  ] } as never : get(input);
  const changes = vi.fn(async () => missingCommit ? { ok: false, reason: "base_unrelated" } : { ok: true, head, changedPaths });
  const inventory = vi.fn(async () => ({ ok: true, value: { commit: head, dirty: false,
    files: ["src/input/a.ts", "src/output/b.ts"].map(path => ({ path, kind: "text", lines: 5, bytes: 42 })) } }));
  repository.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
    const transport = client(options);
    return { ...transport, call: async (method: string, ...args: unknown[]) => {
      if (method === "readProjectMapChanges") return Reflect.apply(changes, undefined, args);
      if (method === "readProjectInventory") return Reflect.apply(inventory, undefined, args);
      return Reflect.apply(transport.call, transport, [method, ...args]);
    } };
  }) as typeof client;
  let ids = 0;
  const tick = (now: number) => refreshProjectMapWork({
    bb: repository, nodeId: "n1", storage: { uow }, clock: { now: () => now }, stopping: () => false,
  } as unknown as Parameters<typeof refreshProjectMapWork>[0],
  () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`, new AbortController().signal);
  return { changes, inventory, tick, move: () => { moved = true; } };
}

it.each(["paused", "waiting_owner", "stopped"] as const)("обновление другого проекта стартует, пока первое в состоянии %s", async state => {
  write(tx => {
    tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('other','Другой',1,1,'seed')");
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('other-binding','other','n1','bb-other','active',1,1,'seed')");
    saveProjectMap(tx, { projectId: "other", runId: "other-intro", bindingId: "other-binding", sourceKey: keyAt("bb-other"), commit, map, now: 1 });
  });
  const host = refreshHarness(["src/input/a.ts"]);
  work("merge-a");
  work("merge-b", "other");
  write(tx => pipelineRunsPort.finish(tx, "merge-a", "merged", stamp));
  await host.tick(2000);
  const a = activeMapRefreshes(store.port)[0]!.runId;
  write(tx => {
    pipelineRunsPort.finish(tx, "merge-b", "merged", stamp);
  });
  await host.tick(2500);
  expect(activeMapRefreshes(store.port).map(row => row.projectId)).toEqual(["p"]);
  const { setRunState } = await import("../src/core/orchestration/pipeline/store.ts");
  write(tx => setRunState(tx, a, state, { actor: "owner", now: 2600 }));
  await host.tick(3000);
  const b = activeMapRefreshes(store.port).find(row => row.projectId === "other");
  expect(b?.source).toBe("merge-b");
  expect(readRun(store.port, b!.runId)?.state).toBe("running");
  if (state === "paused") {
    expect(write(tx => pipelineRunsPort.resume(tx, a, stamp))).not.toBe("running");
    expect(readRun(store.port, a)?.state).toBe("paused");
  }
});

it("выдача через другую привязку помечает справку непроверенной", () => {
  work("launch");
  write(tx => {
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('other-binding','p','n1','bb-other','active',1,1,'seed')");
    waitForProjectMapCheck(tx, "launch", 1000);
    expect(finishProjectMapCheck(tx, "launch", true, 1100)).toBe(true);
  });
  const target = { taskId: "card", runId: "launch", projectId: "p", round: 1, role: "imperium-analyst", text: "Приём", bindingId: "other-binding" };
  expect(write(tx => pinMapBrief(tx, { ...target, bindingId: "b" }, 1150)).projectMap).not.toContain("не проверено");
  expect(write(tx => pinMapBrief(tx, target, 1200)).projectMap).toContain("не проверено");
  expect(write(tx => pinMapBrief(tx, { ...target, taskId: "another-card" }, 1200)).projectMap).toContain("не проверено");
});

it("без карты сборка справки делает одно чтение и не записывает снимок", () => {
  write(tx => deleteProjectMap(tx, "p"));
  const target = { taskId: "card", runId: "run", projectId: "p", round: 1, role: "imperium-analyst", text: "" };
  write(tx => {
    const read = vi.fn(tx.get.bind(tx));
    const writeMeta = vi.fn(tx.run.bind(tx));
    expect(pinMapBrief({ ...tx, get: read, run: writeMeta } as Tx, target, 1000)).toEqual({});
    expect(read).toHaveBeenCalledTimes(1);
    expect(writeMeta).not.toHaveBeenCalled();
  });
  expect(store.port.all("SELECT key FROM meta WHERE key LIKE 'pipeline:map-brief:%'")).toEqual([]);
});

it.each([{ changed: [] }, { changed: ["outside.txt"] }])("новый HEAD без перечитываемых частей ($changed) обновляет карту без заявки", async ({ changed }) => {
  const host = refreshHarness(changed);
  work("merge-only");
  write(tx => pipelineRunsPort.finish(tx, "merge-only", "merged", stamp));
  await host.tick(2000);
  expect(readProjectMap(store.port, "p")).toMatchObject({ commit: "2222222222222222222222222222222222222222",
    stale: new Set(), map: { overview: "Старая карта" } });
  expect(store.port.all("SELECT id FROM campaign ORDER BY id")).toEqual([{ id: "merge-only" }]);
  expect(store.port.all("SELECT kind FROM outbox")).toEqual([]);
  expect(nextMapRefresh(store.port, 2000)).toBeUndefined();
  if (changed.length === 0) expect(host.inventory).not.toHaveBeenCalled();
});

it("потеря привязки сразу останавливает фоновую заявку и снимает её маркер", async () => {
  const host = refreshHarness(["src/input/a.ts"]);
  work("merge-lost");
  write(tx => pipelineRunsPort.finish(tx, "merge-lost", "merged", stamp));
  await host.tick(2000);
  const id = activeMapRefreshes(store.port)[0]!.runId;
  write(tx => holdLostIntroduction(tx, id, { actor: "pipeline", now: 2300 }));
  const { readRunView } = await import("../src/core/application/view/pipeline-read.ts");
  expect(readRun(store.port, id)).toMatchObject({ state: "stopped", wait_reason: "introduction_binding_lost", ended_at: 2300 });
  expect(readRunView(store.port, id, () => true, 2300)?.run).toMatchObject({ state: "stopped", waiting: null });
  expect(activeMapRefreshes(store.port)).toEqual([]);
  expect(nextMapRefresh(store.port, 2300)).toBeUndefined();
});

it.each(["другой источник", "нет коммита"] as const)("отмена обновления (%s) оставляет карту побайтно прежней", async reason => {
  const host = refreshHarness(["src/input/a.ts"], reason === "нет коммита");
  work("merge-foreign");
  const before = store.port.get("SELECT * FROM project_map WHERE project_id='p'");
  write(tx => pipelineRunsPort.finish(tx, "merge-foreign", "merged", stamp));
  if (reason === "другой источник") host.move();
  await host.tick(2000);
  expect(store.port.get("SELECT * FROM project_map WHERE project_id='p'")).toEqual(before);
  expect(nextMapRefresh(store.port, 10_000_000)).toBeUndefined();
  expect(activeMapRefreshes(store.port)).toEqual([]);
  expect(host.inventory).not.toHaveBeenCalled();
  if (reason === "другой источник") expect(host.changes).not.toHaveBeenCalled();
});

it("удаление карты не лишает карточку снимка; следующий круг берёт новую карту", () => {
  const target = { taskId: "survivor", runId: "run", projectId: "p", round: 1, role: "imperium-analyst", text: "Приём" };
  const brief = write(tx => pinMapBrief(tx, target, 1000));
  expect(brief.projectMap).toContain("Старая карта");
  write(tx => deleteProjectMap(tx, "p"));
  expect(write(tx => pinMapBrief(tx, target, 1100))).toEqual(brief);
  expect(write(tx => pinAvailableMapBrief(tx, "p", { task_id: "survivor", round: 1, kind: "work" }, 1100, () => target))).toEqual(brief);
  write(tx => saveProjectMap(tx, { projectId: "p", runId: "new", bindingId: "b", commit: head, map: { ...map, overview: "Новая карта" }, now: 2 }));
  expect(write(tx => pinMapBrief(tx, target, 1200))).toEqual(brief);
  expect(write(tx => pinMapBrief(tx, { ...target, round: 2 }, 1300)).projectMap).toContain("Новая карта");
});

function graphTarget(projectId: string, bindingId: string) {
  return { taskId: "card", runId: "run", projectId, bindingId, round: 1, role: "imperium-developer", paths: ["src/input"], text: "" };
}

function saveGraphFixture(projectId: string, bindingId: string, line: number) {
  write(tx => {
    queueGraph(tx, projectId, commit, 1000, { force: true });
    const job = nextGraphJob(tx)!;
    expect(job.projectId).toBe(projectId);
    const lease = beginGraphJob(tx, job, { token: "build-fixture", bindingId, sourceKey: keyAt("bb"), commit })!;
    for (const builder of ["first", "second"]) settleGraphBuilder(tx, lease, builder, { ok: true, commit,
      counts: { files: 2, symbols: 0, edges: 1 }, bytes: 42, ms: 5,
      files: [{ from: "src/input/a.ts", to: "src/output/b.ts", line }] }, 1001);
    finishGraphJob(tx, lease);
  });
}

it("кэш не принимает граф, пересозданный в ту же миллисекунду", () => {
  const cache = createMapGraphCache();
  const focus = graphTarget("p", "b");
  saveGraphFixture("p", "b", 2);
  const old = cache.prepare(store.port, focus)!;
  expect(old.graph.files).toMatchObject([{ line: 2 }]);
  write(tx => tx.run("DELETE FROM code_graph WHERE project_id='p'"));
  saveGraphFixture("p", "b", 9);
  expect(cache.current(store.port, focus, old)).toBeUndefined();
  expect(cache.prepare(store.port, focus)?.graph.files).toMatchObject([{ line: 9 }]);
});

function graphProject(projectId: string, bindingId: string) {
  write(tx => {
    tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')", [projectId, projectId]);
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES (?,?,'n1',?,'active',1,1,'seed')", [bindingId, projectId, projectId]);
    saveProjectMap(tx, { projectId, runId: "intro", bindingId, sourceKey: keyAt("bb"), commit, map, now: 1 });
  });
  saveGraphFixture(projectId, bindingId, 2);
  return graphTarget(projectId, bindingId);
}

it("кэш держит два проекта и вытесняет тот, к которому обращались раньше", () => {
  const cache = createMapGraphCache();
  saveGraphFixture("p", "b", 2);
  const p = graphTarget("p", "b");
  const q = graphProject("q", "qb");
  const r = graphProject("r", "rb");
  const first = cache.prepare(store.port, p);
  const second = cache.prepare(store.port, q);
  expect(cache.prepare(store.port, p)).toBe(first);
  expect(cache.prepare(store.port, r)?.graph.commit).toBe("1234567890123456789012345678901234567890");
  expect(cache.prepare(store.port, p)).toBe(first);
  expect(cache.prepare(store.port, q)).not.toBe(second);
});

it.each(["карта", "граф"])("кэш очищается при исчезновении: %s", removed => {
  const cache = createMapGraphCache();
  const p = graphTarget("p", "b");
  saveGraphFixture("p", "b", 2);
  const value = cache.prepare(store.port, p);
  expect(value?.graph.files).toMatchObject([{ line: 2 }]);
  const recreate = removed === "карта"
    ? () => write(tx => saveProjectMap(tx, { projectId: "p", runId: "intro", bindingId: "b", sourceKey: keyAt("bb"), commit, map, now: 1 }))
    : () => saveGraphFixture("p", "b", 2);
  write(tx => removed === "карта" ? deleteProjectMap(tx, "p") : tx.run("DELETE FROM code_graph WHERE project_id='p'"));
  expect(cache.prepare(store.port, p)).toBeUndefined();
  recreate();
  expect(cache.prepare(store.port, p)).not.toBe(value);
});
