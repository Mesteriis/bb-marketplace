import { afterEach, expect, it, vi } from "vitest";
import { pipelineReads } from "../src/adapters/bb/rpc-pipeline.ts";
import type { SqlReader } from "../src/core/storage/sql-port.ts";
import type { TransportsContext } from "../src/adapters/bb/imperium-start.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { addCard, saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { host, meta, sql, start } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { REAL } from "./support/installed-world.ts";

const started: { unload(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of started.splice(0)) await one.unload();
  disposeStorageHosts();
});

const dashboard = {
  workspaces: [{
    id: "g1", name: "Группа", archivedAt: null, instructions: "только для Workspaces",
    repositories: ["y", "x", "z", "x", "ideas", "old", "other"].map((projectId) => ({ projectId, sourcePath: "/не-передавать" })),
  }, { id: "g2", name: "Архив", archivedAt: "1970-01-01T00:00:00.123Z", repositories: [{ projectId: "x" }] }],
  projects: [{ id: "данные вне договора" }],
};

async function world(callRpc?: ReturnType<typeof vi.fn>, list = vi.fn(async () => ({ plugins: [] as { id: string }[] }))) {
  const { h } = await start(host(undefined, callRpc ? { areas: { plugins: { callRpc, list } } } : {}), REAL);
  started.push(h);
  const node = meta(h, "node_id");
  const uow = createUnitOfWork(sql(h), () => null);
  expect(uow.run((tx) => {
    const builtin = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: family }));
    expect(saveVersion(tx, { id: "fixture", name: builtin.name, definition: builtin.definition, base_version: 0 }, { now: 1, actor: "test" }).ok).toBe(true);
    for (const [id, bb, state, hostNode] of [
      ["p1", "x", "active", node], ["p2", "y", "active", node], ["p3", "z", "active", node],
      ["pi", "ideas", "active", node], ["p4", "outside", "active", node], ["p5", "other", "active", "other"], ["p6", "old", "unbound", node],
    ]) {
      tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [id, id]);
      tx.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, 1, 1, 'test')", ["b-" + id, id, hostNode, bb, state]);
      tx.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES (?, ?, ?, 'active', 1, 1, 'test')", ["c-" + id, id, id]);
      tx.run("INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, stage_key, state, created_at, updated_at, created_by) VALUES (?, 'fixture', 1, 'imperium/test', 'dev-build', 'running', 1, 1, 'test')", ["c-" + id]);
    }
    tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, '/ideas', 1, 1, 'test')", [`ideas-project:${node}:ideas`]);
    for (const [project, count, time] of [["p1", 1, 100], ["p2", 1, 200], ["p3", 1, 300], ["p4", 51, 1000]] as const) {
      for (let i = 0; i < count; i += 1) {
        const id = `${project}-${i}`;
        const campaign = "c-" + project;
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'accepted', 'runnable', 1, 1, 'test')",
          [id, campaign, project, id]);
        addCard(tx, { task_id: id, campaign_id: campaign, stage_key: "dev-build", kind: "work", round: 1, plan_key: id,
          role: null, label: null, what: null, commands: null, subject_task_id: null, step: null }, { now: 1, actor: "test" });
        tx.run("INSERT INTO acceptance (id, task_id, by_identity, result, created_at, updated_at, created_by) VALUES (?, ?, 'test', 'accepted', ?, ?, 'test')",
          ["a-" + id, id, time + i, time + i]);
      }
    }
  }).ok).toBe(true);
  const context = { bb: h.bb, nodeId: node, storage: { uow }, clock: { now: () => 10_000 } } as unknown as TransportsContext;
  const methods: Record<string, (input: Record<string, unknown>, signal?: AbortSignal) => unknown> = pipelineReads(context, (_reader, _name, project) => project !== "p3");
  const read = async (method: string, input: Record<string, unknown> = {}, signal?: AbortSignal) => methods[method]!(input, signal);
  return { h, read };
}

it("состав группы пересекает привязки своего узла и права, без сведений Workspaces вне договора", async () => {
  const rpc = vi.fn(async () => dashboard);
  const { h, read } = await world(rpc);
  expect(await h.callRpc("view.groups", {})).toMatchObject({ ok: true, value: { available: true } });
  rpc.mockClear();
  expect(await read("view.groups")).toEqual({ ok: true, value: { available: true, installed: true, groups: [
    { id: "g1", name: "Группа", archivedAt: null, projectIds: ["p1", "p2"] },
    { id: "g2", name: "Архив", archivedAt: 123, projectIds: ["p1"] },
  ] } });
  expect(rpc).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pluginId: "workspaces", method: "dashboard", input: null }));
  await read("view.cards", {});
  await read("view.runs", {});
  expect(rpc).toHaveBeenCalledTimes(1);
});

it.each(["отключён", "неверный ответ"])("если Workspaces %s, обычное чтение доступно", async (mode) => {
  const rpc = vi.fn(async () => {
    if (mode === "отключён") throw new Error("недоступно");
    return { workspaces: [{ id: "g1", name: "Группа", archivedAt: null, repositories: [{ alias: "без проекта" }] }] };
  });
  const { read } = await world(rpc);
  expect(await read("view.groups")).toEqual({ ok: true, value: { available: false, installed: false, groups: [] } });
  expect(await read("view.runs", { projectId: "p1" })).toMatchObject({ ok: true, value: { runs: [{ projectId: "p1" }] } });
});

it("групповой фильтр не выдаёт p3 или «Идеи» и применяет предел готовых после отбора", async () => {
  const { read } = await world();
  const filter = { projectIds: ["p2", "p1", "p3", "pi", "p6", "p1"] };
  const board = await read("view.cards", filter) as { value: { doneTotal: number; cards: { cardId: string }[] } };
  expect(board.value.doneTotal).toBe(2);
  expect(board.value.cards.map(({ cardId }) => cardId).sort()).toEqual(["p1-0", "p2-0"]);
  const list = await read("view.runs", filter) as { value: { runs: { projectId: string }[] } };
  expect(list.value.runs.map(({ projectId }) => projectId).sort()).toEqual(["p1", "p2"]);
  expect(await read("view.cards", {})).toMatchObject({ ok: true, value: { doneTotal: 53 } });
});

it("пустая группа пуста, два фильтра одновременно отклоняются", async () => {
  const { read } = await world();
  expect(await read("view.cards", { projectIds: [] })).toMatchObject({
    ok: true, value: { cards: [], ideas: [], questions: [], paused: [], doneTotal: 0 },
  });
  expect(await read("view.runs", { projectIds: [] })).toEqual({ ok: true, value: { runs: [] } });
  for (const method of ["view.cards", "view.runs"]) {
    expect(await read(method, { projectId: "p1", projectIds: [] })).toEqual({ ok: false, code: "invalid_payload" });
  }
});

it("недоступная привязка выпадает из состава и из чтений заданной группы", async () => {
  const { h, read } = await world(vi.fn(async () => dashboard));
  sql(h).run("UPDATE project_binding SET ref_state = 'unavailable' WHERE id = 'b-p2'");
  expect(await read("view.groups")).toEqual({ ok: true, value: { available: true, installed: true, groups: [
    { id: "g1", name: "Группа", archivedAt: null, projectIds: ["p1"] },
    { id: "g2", name: "Архив", archivedAt: 123, projectIds: ["p1"] },
  ] } });
  expect(await read("view.cards", { projectIds: ["p2"] })).toMatchObject({ ok: true, value: { doneTotal: 0, cards: [] } });
  expect(await read("view.runs", { projectIds: ["p2"] })).toEqual({ ok: true, value: { runs: [] } });
});

it("читает привязки одним запросом, проверяет права только у членов групп и для пустого фильтра доски читает только счётчик", async () => {
  const rpc = vi.fn(async () => dashboard);
  const all = vi.fn((query: string) => query.includes("AS bbProjectId") ? [
    { projectId: "p1", bbProjectId: "x" }, { projectId: "p2", bbProjectId: "y" },
    { projectId: "p3", bbProjectId: "outside" },
  ] : []);
  const reader = { all } as unknown as SqlReader;
  const read = vi.fn((fn: (value: SqlReader) => unknown) => fn(reader));
  const allowed = vi.fn((_reader: SqlReader, _name: string, _project: string) => true);
  const context = {
    bb: { sdk: { plugins: { callRpc: rpc } } }, clock: { now: () => 10_000 }, storage: { uow: { read } }, nodeId: "local",
  } as unknown as TransportsContext;
  const methods = pipelineReads(context, allowed);
  const empty = { projectIds: [] };
  expect(await methods["view.runs"](empty)).toEqual({ ok: true, value: { runs: [] } });
  expect(read).not.toHaveBeenCalled();
  expect(await methods["view.cards"](empty)).toEqual({ ok: true, value: { cards: [], ideas: [], questions: [], paused: [], doneTotal: 0, now: 10_000, otherQuestions: 0 } });
  expect(all).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("COUNT(*)"));
  all.mockClear();
  await methods["view.groups"]({});
  expect(all).toHaveBeenCalledTimes(1);
  expect(allowed.mock.calls.map((call) => call[2]).sort()).toEqual(["p1", "p2"]);
});

it("отклоняет ответ с повторяющимся идентификатором группы", async () => {
  const { read } = await world(vi.fn(async () => ({
    workspaces: [{ ...dashboard.workspaces[0]!, id: "g1" }, { ...dashboard.workspaces[1]!, id: "g1" }],
  })));
  expect(await read("view.groups")).toEqual({ ok: true, value: { available: false, installed: false, groups: [] } });
});

it.each(["отмена", "срок"])("завершает молчащий вызов Workspaces и игнорирует поздний ответ — %s", async (mode) => {
  let reply!: (value: typeof dashboard) => void;
  const rpc = vi.fn((_request: { signal: AbortSignal }) => new Promise<typeof dashboard>((resolve) => { reply = resolve; }));
  const { read } = await world(rpc);
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const result = read("view.groups", {}, controller.signal);
    await Promise.resolve();
    expect(rpc.mock.calls[0]?.[0].signal.aborted).toBe(false);
    if (mode === "отмена") controller.abort();
    else await vi.advanceTimersByTimeAsync(10_000);
    let settled: unknown;
    void result.then((value) => { settled = value; });
    await vi.advanceTimersByTimeAsync(0);
    const expected = { ok: true, value: { available: false, installed: mode === "отмена", groups: [] } };
    expect(settled).toEqual(expected);
    expect(rpc.mock.calls[0]?.[0].signal.aborted).toBe(true);
    reply(dashboard);
    expect(await result).toEqual(expected);
  } finally {
    reply?.(dashboard);
    vi.useRealTimers();
  }
});

it.each([
  ["нет", [], false],
  ["установлен", [{ id: "workspaces" }], true],
  ["перечень недоступен", [], true],
] as const)("при сбое dashboard отличает наличие Workspaces — %s", async (state, plugins, installed) => {
  const list = vi.fn(async () => {
    if (state === "перечень недоступен") throw new Error("нет ответа");
    return { plugins: [...plugins] };
  });
  const { read } = await world(vi.fn(async () => { throw new Error("нет состава"); }), list);
  expect(await read("view.groups")).toEqual({ ok: true, value: { available: false, installed, groups: [] } });
  expect(list).toHaveBeenCalledTimes(1);
});

it("считает вопросы вне выбранных проектов, исключает чужой вопрос и паузу", async () => {
  const { h, read } = await world();
  const port = sql(h);
  port.run("UPDATE pipeline_run SET state = 'waiting_owner', wait_reason = 'stage_ready', wait_params_json = '{}', wait_since = 1 WHERE campaign_id IN ('c-p2','c-p3')");
  port.run("UPDATE pipeline_run SET state = 'paused', wait_reason = 'main_thread_closed', wait_params_json = '{}', wait_since = 1 WHERE campaign_id = 'c-p4'");
  port.run("UPDATE task SET phase = 'ready' WHERE id = 'p2-0'");
  port.run("UPDATE pipeline_card SET wait_reason = 'silent', wait_params_json = '{}', wait_since = 1 WHERE task_id = 'p2-0'");
  for (const filter of [{ projectId: "p1" }, { projectIds: ["p1"] }, { projectIds: [] }]) {
    expect(await read("view.cards", filter)).toMatchObject({ ok: true, value: { otherQuestions: 2, questions: [] } });
  }
  expect(await read("view.cards", { projectIds: ["p1", "p2"] })).toMatchObject({ ok: true, value: { otherQuestions: 0 } });
  expect(await read("view.cards", {})).toMatchObject({ ok: true, value: { otherQuestions: 0 } });
});
