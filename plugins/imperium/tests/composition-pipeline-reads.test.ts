// К10 (T1575): `view.pipelines` и `view.pipeline` на настоящем корне — формы из contract.md и окна.
import { afterEach, describe, expect, it, vi } from "vitest";
import { host, settle, sql, start } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { HOST_OPTIONS, REAL } from "./support/installed-world.ts";

const started: { unload(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of started.splice(0)) await one.unload();
  disposeStorageHosts();
});

const SONNET = "claude-sonnet-5-6";
const OPUS = "claude-opus-5-6";
const HAIKU = "claude-haiku-5-5";

async function world(models: readonly string[] = [SONNET, OPUS, HAIKU]) {
  let modelsReadable = true;
  const options = {
    ...HOST_OPTIONS,
    areas: {
      ...HOST_OPTIONS.areas,
      system: {
        ...(HOST_OPTIONS.areas!["system"] as object),
        executionOptions: async ({ providerId }: { providerId?: string }) => (providerId === undefined
          ? { providers: [{ id: "claude-code", available: true }], models: [], modelLoadError: null }
          : { providers: [], models: models.map((one) => ({ id: one, model: one })), modelLoadError: modelsReadable ? null : "нет ответа" }),
      },
    },
  };
  const { h } = await start(host(undefined, options), REAL);
  started.push(h);
  await settle();
  const view = async (name: string, input: object = {}) => (await h.callRpc(name, input)) as { ok: boolean; value?: unknown; code?: string };
  return { h, view, loseModels: () => { modelsReadable = false; } };
}
async function seeded() {
  const w = await world();
  await vi.waitFor(() => expect(sql(w.h).all("SELECT id FROM pipeline ORDER BY id"))
    .toEqual([{ id: "development" }, { id: "existing-project" }, { id: "new-project" }, { id: "project-scheme" }]));
  return w;
}
const run = (w: Awaited<ReturnType<typeof world>>, campaign: string, state: string) => sql(w.h).run(
  "INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, created_at, updated_at, created_by) VALUES (?, 'development', 1, 'imperium/x', ?, 1, 1, 'owner')",
  [campaign, state],
);
const seat = (roleId: string, roleTitle: string, modelId: string) => ({ roleId, roleTitle, model: { providerId: "claude-code", modelId }, needsModel: false });

describe("чтения конвейеров", () => {
  it("список: строка конвейера с числом стадий и идущих заявок; причины отсутствия нет", async () => {
    const w = await seeded();
    for (const [campaign, state] of [["k1", "backlog"], ["k2", "running"], ["k3", "paused"], ["k4", "waiting_owner"], ["k5", "done"], ["k6", "stopped"]] as const) {
      run(w, campaign, state);
    }
    expect(await w.view("view.pipelines")).toEqual({
      ok: true,
      value: { builtin: null, builtinGaps: [], pipelines: [
        { pipelineId: "existing-project", name: "Знакомство с проектом", state: "active", version: 1, stageCount: 8, activeRuns: 0, builtinNewer: false },
        { pipelineId: "new-project", name: "Новый проект", state: "active", version: 1, stageCount: 8, activeRuns: 0, builtinNewer: false },
        { pipelineId: "development", name: "Разработка", state: "active", version: 1, stageCount: 5, activeRuns: 3, builtinNewer: false },
        { pipelineId: "project-scheme", name: "Схема проекта", state: "active", version: 1, stageCount: 1, activeRuns: 0, builtinNewer: false },
      ] },
    });
  });

  it("конвейер: стадии с названиями ролей и настройки живой приёмки у стадии владельца", async () => {
    const w = await seeded();
    const answer = await w.view("view.pipeline", { pipelineId: "development" });
    expect(answer).toMatchObject({
      ok: true, value: { pipelineId: "development", name: "Разработка", state: "active", version: 1, versions: [1], limits: { cards: 40, runHours: 12 } },
    });
    const { stages } = answer.value as { stages: unknown[] };
    expect(stages).toHaveLength(5);
    expect(stages[3]).toEqual({
      key: "dev-build", title: "Исполнение", kind: "fanout", permissionMode: "full", parallel: 5, produces: null, waitOwner: false, returns: 3, cardMinutes: 60,
      roles: [seat("imperium-developer", "Разработчик", SONNET), seat("imperium-tester", "Тестировщик", SONNET)],
      verify: [
        { kind: "commands" },
        { kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: { go: { complexity: 15 } } },
        { kind: "agent", ...seat("imperium-reviewer", "Ревьюер", OPUS) },
        { kind: "agent", ...seat("imperium-tester", "Тестировщик", HAIKU) }, { kind: "commands" },
      ],
    });
    expect(stages[4]).toEqual({
      key: "dev-acceptance", title: "Приёмка", kind: "owner", permissionMode: "full", parallel: 1, produces: "docs/imperium/{run}/RESULT.md",
      waitOwner: false, returns: 0, cardMinutes: 0, roles: [], verify: [],
      live: { ...seat("imperium-acceptor", "Приёмщик", "claude-haiku-5-5"), returns: 2, cardMinutes: 30 },
    });
  });

  it("сбой чтения моделей не превращает выбранные модели в отсутствующие", async () => {
    const w = await seeded();
    w.loseModels();
    expect(await w.view("view.pipeline", { pipelineId: "development" })).toEqual({ ok: false, code: "catalog_unavailable" });
    expect(await w.view("view.models")).toEqual({ ok: false, code: "catalog_unavailable" });
  });

  it("нет такого конвейера или версии, негодный запрос — отказы чтения", async () => {
    const w = await seeded();
    expect(await w.view("view.pipeline", { pipelineId: "нет" })).toEqual({ ok: false, code: "not_found" });
    expect(await w.view("view.pipeline", { pipelineId: "development", version: 2 })).toEqual({ ok: false, code: "not_found" });
    expect((await w.view("view.pipeline", { version: 1 })).ok).toBe(false);
    expect((await w.view("view.pipeline", { pipelineId: "development", extra: 1 })).ok).toBe(false);
  });

  it("неполный каталог оставляет четыре конвейера и помечает отсутствующие модели", async () => {
    const w = await world([SONNET]);
    await vi.waitFor(() => expect(sql(w.h).all("SELECT id FROM pipeline ORDER BY id"))
      .toEqual([{ id: "development" }, { id: "existing-project" }, { id: "new-project" }, { id: "project-scheme" }]));
    expect(await w.view("view.pipelines")).toMatchObject({ ok: true, value: { builtin: null, builtinGaps: [] } });
    const answer = await w.view("view.pipeline", { pipelineId: "development" });
    const { stages } = answer.value as { stages: { verify: unknown[] }[] };
    expect(stages[3]!.verify).toEqual(expect.arrayContaining([
      { kind: "agent", roleId: "imperium-reviewer", roleTitle: "Ревьюер", model: { providerId: "claude-code", modelId: "opus" }, needsModel: true },
      { kind: "agent", roleId: "imperium-tester", roleTitle: "Тестировщик", model: { providerId: "claude-code", modelId: "haiku" }, needsModel: true },
    ]));
  });
});
