// К8 (T1575, contract.md «Чтения», «Живое обновление»): панель читает заявки через корень плагина; после команды заявки
// окну уходит `pipeline-changed` — уже после фиксации.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { meta, owned, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

async function world() {
  const t = await owned();
  const done = createUnitOfWork(sql(t.h), () => null).run((tx) => {
    const { id, name, definition } = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-5` }));
    saveVersion(tx, { id, name, definition, base_version: 0 }, { actor: "seed", now: 1 });
  });
  expect(done.ok).toBe(true);
  const signals = () => t.h.signals.filter((signal) => signal.channel === "pipeline-changed");
  const project = () => sql(t.h).get<{ project_id: string }>("SELECT project_id FROM project_binding")!.project_id;
  const create = (pipeline_id = "development") => t.signed("pipeline.run.create", {
    scope: { project: project() }, payload: { pipeline_id, title: "Todo", text: "Сделать список дел", start: false },
  });
  const read = async (name: string, input: Record<string, unknown> = {}) => t.h.callRpc(name, input);
  return { t, signals, project, create, read };
}

/** Проект привязан к этому узлу: без привязки кампания заявки не создаётся. */
async function bound() {
  const w = await world();
  const bind = { payload: { new_project_name: "web", node_id: meta(w.t.h, "node_id"), bb_project_id: "bb-web" }, expected_rev: 0 };
  expect((await w.t.signed("project.bind", bind)).error).toBeUndefined();
  return w;
}

describe("чтения и сигнал заявок", () => {
  it("созданная заявка видна в view.runs и view.run, окну уходит pipeline-changed", async () => {
    const w = await bound();
    const before = w.signals().length;
    const made = await w.create();
    expect(made).toMatchObject({ status: "ok" });
    const runId = made.entity_refs[0].id as string;
    expect(w.signals().slice(before)).toEqual([{ channel: "pipeline-changed", payload: {} }]);

    expect(await w.read("view.runs", { projectId: w.project() })).toMatchObject({ ok: true, value: { runs: [{ runId, state: "backlog", title: "Todo", total: 0 }] } });
    expect(await w.read("view.run", { runId })).toMatchObject({ ok: true, value: { run: { runId, text: "Сделать список дел", state: "backlog" }, cards: [], now: expect.any(Number) } });
    const changes = await w.read("view.changes", { since: null });
    expect(changes).toMatchObject({ ok: true, value: { runs: [runId], list: true, pipelines: true } });
    expect(await w.read("view.changes", { since: changes.value.seq })).toMatchObject({ ok: true, value: { runs: [], list: false } });
  });

  it("view.cards: созданная без пуска заявка — идея своего проекта; чужой проект и негодный вход", async () => {
    const w = await bound();
    const runId = (await w.create()).entity_refs[0].id as string;
    expect(await w.read("view.cards", {})).toMatchObject({
      ok: true, value: { cards: [], questions: [], ideas: [{ runId, title: "Todo", text: "Сделать список дел", source: "owner", thread: null }], now: expect.any(Number) },
    });
    expect(await w.read("view.cards", { projectId: "нет" })).toMatchObject({ ok: true, value: { ideas: [] } });
    expect(await w.read("view.cards", { projectId: 1 })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("отклонённая команда и чтение сигнала не шлют", async () => {
    const w = await bound();
    const before = w.signals().length;
    expect(await w.create("нет")).toMatchObject({ status: "rejected", error: { code: "pipeline_not_found" } });
    await w.read("view.runs");
    expect(w.signals()).toHaveLength(before);
  });

  it("нет заявки — not_found; негодный вход — invalid_input", async () => {
    const w = await bound();
    expect(await w.read("view.run", { runId: "нет" })).toEqual({ ok: false, code: "not_found" });
    expect(await w.read("view.run", {})).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await w.read("view.changes", { since: "1" })).toMatchObject({ ok: false, code: "invalid_input" });
  });
});
