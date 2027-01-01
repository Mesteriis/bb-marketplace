// К10 (T1575): конвейеры владельца на настоящем корне — `pipeline.create|save|copy|archive`, `view.pipelines` и
// `view.pipeline` в формах contract.md.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as developmentTemplate from "../src/core/orchestration/pipeline/builtin-development.ts";
import * as newProjectTemplate from "../src/core/orchestration/pipeline/builtin-new-project.ts";
import type { Definition } from "../src/ui/pipeline/port.ts";
import { definitionCommand } from "../src/ui/pipelines/definition.ts";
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
const model = (model_id: string) => ({ provider_id: "claude-code", model_id });

async function world(models: readonly string[] = [SONNET, OPUS, HAIKU], provider = "claude-code") {
  let available = models;
  const options = {
    ...HOST_OPTIONS,
    areas: {
      ...HOST_OPTIONS.areas,
      system: {
        ...(HOST_OPTIONS.areas!["system"] as object),
        executionOptions: async ({ providerId }: { providerId?: string }) => (providerId === undefined
          ? { providers: [{ id: provider, available: true }], models: [], modelLoadError: null }
          : { providers: [], models: available.map((one) => ({ id: one, model: one })), modelLoadError: null }),
      },
    },
  };
  const { h } = await start(host(undefined, options), REAL);
  started.push(h);
  await settle();
  let commands = 0;
  const command = async (name: string, payload: unknown, over: { scope?: object; expected_rev?: number } = {}) =>
    (await h.callRpc(name, {
      command_id: `01930000-0000-7000-8000-${String(++commands).padStart(12, "0")}`, scope: {}, payload, correlation_id: "c", ...over,
    })) as { status: string; entity_refs: { type: string; id: string; rev: number }[]; new_rev?: number; error?: { code: string; params: Record<string, unknown> } };
  const view = async (name: string, input: object = {}) => (await h.callRpc(name, input)) as { ok: boolean; value?: unknown; code?: string };
  return { h, command, view, setModels: (next: readonly string[]) => { available = next; } };
}
/** Мир, где «Разработка» уже поставлена: роли посева есть. */
async function seeded(models?: readonly string[]) {
  const w = await world(models);
  await vi.waitFor(() => expect(sql(w.h).all("SELECT id FROM pipeline ORDER BY id")).toEqual([{ id: "development" }, { id: "existing-project" }, { id: "new-project" }, { id: "project-scheme" }]));
  return w;
}

const work = {
  key: "write", title: "Написать", kind: "agent", roles: [{ role_id: "imperium-developer", model: model(SONNET) }], permission_mode: "full",
  parallel: 1, produces: "docs/{run}/a.md", verify: [{ kind: "agent", role_id: "imperium-reviewer", model: model(OPUS) }],
  wait_owner: false, returns: 2, card_minutes: 30,
};
/** Окно шлёт все поля и у стадии владельца: лишнее для неё отбрасывается. */
const owner = {
  key: "done", title: "Итог", kind: "owner", roles: [], permission_mode: "full", parallel: 1, produces: null, verify: [],
  wait_owner: false, returns: 0, card_minutes: 0,
};
const limits = { cards: 5, run_hours: 2 };
const body = (name: string, over: Record<string, unknown> = {}) => ({ name, stages: [work, owner], limits, ...over });
const issuesOf = (answer: Awaited<ReturnType<Awaited<ReturnType<typeof world>>["command"]>>) =>
  [answer.status, answer.error?.code, answer.error?.params["issues"]];

it("режим выбора сохраняется операциями создания, копирования, правки и чтения версии", async () => {
  const w = await world();
  const decision = { ...owner, decision: "new-project" };
  const made = await w.command("pipeline.create", body("Обсуждение", { stages: [work, decision] }));
  expect(made.status).toBe("ok");
  const copy = await w.command("pipeline.copy", { pipeline_id: made.entity_refs[0]!.id, name: "Копия обсуждения" });
  expect(copy.status).toBe("ok");
  const id = copy.entity_refs[0]!.id;
  expect(await w.command("pipeline.save", { pipeline_id: id, base_version: 1, ...body("Моя копия", { stages: [work, { ...decision, title: "Решение" }] }) }))
    .toMatchObject({ status: "ok", new_rev: 2 });
  for (const [version, title] of [[1, "Итог"], [2, "Решение"]] as const) {
    expect(await w.view("view.pipeline", { pipelineId: id, version })).toMatchObject({
      ok: true, value: { version, stages: [{ kind: "agent" }, { kind: "owner", title, decision: "new-project" }] },
    });
  }
});

it("RPC сохраняет настройки приёмщика только в новой версии и отклоняет повтор со старой базой", async () => {
  const w = await seeded();
  const made = await w.command("pipeline.create", body("Проба приёмки"));
  const id = made.entity_refs[0]!.id;
  const live = { role_id: "imperium-acceptor", model: model(HAIKU), returns: 1, card_minutes: 25 };
  const draft = { pipeline_id: id, base_version: 1, ...body("Проба приёмки", { stages: [work, { ...owner, live }] }) };
  expect(await w.command("pipeline.save", draft)).toMatchObject({ status: "ok", new_rev: 2 });
  expect(await w.command("pipeline.save", { ...draft, stages: [work, owner] })).toMatchObject({ status: "rejected", error: { code: "version_conflict" } });
  const prior = (await w.view("view.pipeline", { pipelineId: id, version: 1 })).value as Definition;
  expect(prior.stages.at(-1)).not.toHaveProperty("live");
  expect(await w.view("view.pipeline", { pipelineId: id })).toMatchObject({ value: { version: 2, stages: [
    { kind: "agent" }, { kind: "owner", live: { roleId: "imperium-acceptor", roleTitle: "Приёмщик",
      model: { providerId: "claude-code", modelId: "claude-haiku-5-5" }, returns: 1, cardMinutes: 25 } },
  ] } });
});

it.each([
  [{ ...owner, decision: "custom" }, work],
  [owner, { ...work, decision: "new-project" }],
])("отклоняет чужой вид решения и решение на рабочей стадии", async (last, first) => {
  const w = await world();
  expect(await w.command("pipeline.create", body("Недопустимый", { stages: [first, last] })))
    .toMatchObject({ status: "rejected", error: { code: "pipeline_invalid", params: { issues: [{ code: "shape_invalid" }] } } });
});

it("индикатор встроенной редакции и чтение её тела работают по id нового проекта", async () => {
  const original = newProjectTemplate.newProjectPipeline;
  const previous = vi.spyOn(newProjectTemplate, "newProjectPipeline").mockImplementation((model) => {
    const built = original(model);
    return { ...built, definition: { ...built.definition, limits: { cards: 15, runHours: 2 } } };
  });
  const w = await seeded().finally(() => previous.mockRestore());
  const read = await w.view("view.pipeline", { pipelineId: "new-project" });
  const draft = definitionCommand(read.value as Definition);
  expect(await w.command(draft.name, draft.payload)).toMatchObject({ status: "ok", new_rev: 2 });
  expect(await w.view("view.pipelines")).toMatchObject({ ok: true, value: { pipelines: [
    { pipelineId: "existing-project", builtinNewer: false, version: 1 },
    { pipelineId: "new-project", builtinNewer: true, version: 2 },
    { pipelineId: "development", builtinNewer: false, version: 1 },
    { pipelineId: "project-scheme", builtinNewer: false, version: 1 },
  ] } });
  const builtin = await w.view("view.pipeline", { pipelineId: "new-project", builtin: true });
  expect(builtin).toMatchObject({ ok: true, value: { version: 2, limits: { cards: 16, runHours: 2 } } });
  expect((builtin.value as { stages: unknown[] }).stages.at(-1)).toMatchObject({ decision: "new-project" });
  const restore = definitionCommand(builtin.value as Definition);
  expect(await w.command(restore.name, restore.payload)).toMatchObject({ status: "ok", new_rev: 3 });
  expect(await w.view("view.pipelines")).toMatchObject({ ok: true, value: { pipelines: [
    { pipelineId: "existing-project", builtinNewer: false, version: 1 },
    { pipelineId: "new-project", builtinNewer: false, version: 3 }, { pipelineId: "development", builtinNewer: false },
    { pipelineId: "project-scheme", builtinNewer: false, version: 1 },
  ] } });
  expect(await w.command("pipeline.archive", { pipeline_id: "new-project" })).toMatchObject({ status: "ok" });
  expect(await w.view("view.pipelines")).toMatchObject({ ok: true, value: { pipelines: [
    { pipelineId: "existing-project", state: "active", builtinNewer: false },
    { pipelineId: "new-project", state: "archived", builtinNewer: false }, { pipelineId: "development", state: "active" },
    { pipelineId: "project-scheme", state: "active", builtinNewer: false },
  ] } });
});

it("при каталоге только Codex ставит четыре заготовки, показывает пропуски и сохраняет пару ревью и теста", async () => {
  const w = await world(["c1", "c2"], "codex");
  await vi.waitFor(async () => expect(await w.view("view.pipelines")).toMatchObject({ ok: true, value: {
    pipelines: [{ pipelineId: "existing-project", version: 1 }, { pipelineId: "new-project", version: 1 }, { pipelineId: "development", version: 1 }, { pipelineId: "project-scheme", version: 1 }],
    builtin: null, builtinGaps: [],
  } }), { timeout: 1_000 });
  const read = () => w.view("view.pipeline", { pipelineId: "development" });
  const first = (await read()).value as Definition;
  expect(first.stages.flatMap(stage => stage.roles)).toEqual(expect.arrayContaining([
    expect.objectContaining({ needsModel: true, model: { providerId: "claude-code", modelId: "sonnet" } }),
  ]));
  expect(first.stages.flatMap(stage => stage.verify)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "agent", needsModel: true, model: { providerId: "claude-code", modelId: "opus" } }),
  ]));
  const codex = (model_id: string) => ({ provider_id: "codex", model_id });
  const reviews = (id: string) => ["imperium-reviewer", "imperium-tester"].map(role_id => ({ kind: "agent", role_id, model: codex(id) }));
  const save = (verifiers: string) => w.command("pipeline.save", {
    pipeline_id: "development", base_version: 1,
    ...body("Разработка", { stages: [{ ...work, roles: [{ role_id: "imperium-developer", model: codex("c1") }], verify: reviews(verifiers) }, owner] }),
  });
  expect(await save("c1")).toMatchObject({
    status: "rejected", error: { code: "pipeline_invalid", params: { issues: [
      { code: "verifier_same_model", field: "verify.0.model" }, { code: "verifier_same_model", field: "verify.1.model" },
    ] } },
  });
  expect(await save("c2")).toMatchObject({ status: "ok", new_rev: 2 });
  expect(await read()).toMatchObject({ ok: true, value: { version: 2, stages: [{
    roles: [{ needsModel: false, model: { providerId: "codex", modelId: "c1" } }],
    verify: [
      { roleId: "imperium-reviewer", needsModel: false, model: { providerId: "codex", modelId: "c2" } },
      { roleId: "imperium-tester", needsModel: false, model: { providerId: "codex", modelId: "c2" } },
    ],
  }, { kind: "owner" }] } });
  w.setModels(["c1"]);
  expect(await read()).toMatchObject({ ok: true, value: { version: 2, stages: [{
    roles: [{ needsModel: false }],
    verify: [{ needsModel: true, model: { modelId: "c2" } }, { needsModel: true, model: { modelId: "c2" } }],
  }, { kind: "owner" }] } });
});
describe("конвейер владельца", () => {
  it("создаётся, читается в формах окна, правится от своей версии; прежняя версия цела", async () => {
    const w = await seeded();
    const made = await w.command("pipeline.create", body("Мой"));
    expect(made).toMatchObject({ status: "ok", new_rev: 1, entity_refs: [{ type: "pipeline", rev: 1 }] });
    const id = made.entity_refs[0]!.id;
    expect(await w.command("pipeline.save", { pipeline_id: id, base_version: 1, ...body("Мой 2", { limits: { cards: 9, run_hours: 3 } }) }))
      .toMatchObject({ status: "ok", new_rev: 2, entity_refs: [{ type: "pipeline", id, rev: 2 }] });

    expect(await w.view("view.pipeline", { pipelineId: id, version: 1 })).toEqual({
      ok: true,
      value: {
        pipelineId: id, name: "Мой 2", state: "active", version: 1, versions: [1, 2], limits: { cards: 5, runHours: 2 },
        stages: [
          {
            key: "write", title: "Написать", kind: "agent", permissionMode: "full", parallel: 1, produces: "docs/{run}/a.md", waitOwner: false,
            returns: 2, cardMinutes: 30,
            roles: [{ roleId: "imperium-developer", roleTitle: "Разработчик", needsModel: false, model: { providerId: "claude-code", modelId: SONNET } }],
            verify: [{ kind: "agent", roleId: "imperium-reviewer", roleTitle: "Ревьюер", needsModel: false, model: { providerId: "claude-code", modelId: OPUS } }],
          },
          {
            key: "done", title: "Итог", kind: "owner", permissionMode: "full", parallel: 1, produces: null, waitOwner: false, returns: 0,
            cardMinutes: 0, roles: [], verify: [],
          },
        ],
      },
    });
    expect(await w.view("view.pipeline", { pipelineId: id })).toMatchObject({ value: { version: 2, limits: { cards: 9, runHours: 3 } } });
    expect(await w.view("view.pipelines")).toEqual({
      ok: true,
      value: {
        builtin: null,
        builtinGaps: [],
        pipelines: [
          { pipelineId: "existing-project", name: "Знакомство с проектом", state: "active", version: 1, stageCount: 8, activeRuns: 0, builtinNewer: false },
          { pipelineId: id, name: "Мой 2", state: "active", version: 2, stageCount: 2, activeRuns: 0, builtinNewer: false },
          { pipelineId: "new-project", name: "Новый проект", state: "active", version: 1, stageCount: 8, activeRuns: 0, builtinNewer: false },
          { pipelineId: "development", name: "Разработка", state: "active", version: 1, stageCount: 5, activeRuns: 0, builtinNewer: false },
          { pipelineId: "project-scheme", name: "Схема проекта", state: "active", version: 1, stageCount: 1, activeRuns: 0, builtinNewer: false },
        ],
      },
    });
  });

  it("негодная версия называет стадию, поле и код; ничего не записано", async () => {
    const w = await seeded();
    const bad = {
      ...work, parallel: 0,
      roles: [{ role_id: "imperium-developer", model: model(SONNET) }],
    };
    expect(issuesOf(await w.command("pipeline.create", body("Мой", { stages: [bad, owner] })))).toEqual([
      "rejected", "pipeline_invalid", [{ stage_key: "write", field: "parallel", code: "parallel_range" }],
    ]);
    const unknown = {
      ...work, roles: [{ role_id: "nobody", model: model(SONNET) }],
      verify: [{ kind: "agent", role_id: "imperium-reviewer", model: model("claude-opus-9") }],
    };
    expect(issuesOf(await w.command("pipeline.create", body("Мой", { stages: [unknown, owner] })))).toEqual([
      "rejected", "pipeline_invalid",
      [{ stage_key: "write", field: "roles.0.role_id", code: "role_unknown" }, { stage_key: "write", field: "verify.0.model", code: "model_unknown" }],
    ]);
    const same = { ...work, verify: [{ kind: "agent", role_id: "imperium-reviewer", model: model(SONNET) }] };
    expect(issuesOf(await w.command("pipeline.create", body("Мой", { stages: [same, owner] })))).toEqual([
      "rejected", "pipeline_invalid", [{ stage_key: "write", field: "verify.0.model", code: "verifier_same_model" }],
    ]);
    expect(sql(w.h).all("SELECT id FROM pipeline ORDER BY id")).toEqual([{ id: "development" }, { id: "existing-project" }, { id: "new-project" }, { id: "project-scheme" }]);
  });

  it("чужая версия, занятое имя и неизвестный конвейер — отказы своими кодами", async () => {
    const w = await seeded();
    const id = (await w.command("pipeline.create", body("Мой"))).entity_refs[0]!.id;
    await w.command("pipeline.save", { pipeline_id: id, base_version: 1, ...body("Мой") });
    const refused = async (name: string, payload: object) => (await w.command(name, payload)).error?.code;
    expect(await refused("pipeline.save", { pipeline_id: id, base_version: 1, ...body("Мой") })).toBe("version_conflict");
    expect(await refused("pipeline.create", body(" разработка "))).toBe("name_taken");
    expect(await refused("pipeline.copy", { pipeline_id: id, name: "Разработка" })).toBe("name_taken");
    expect(await refused("pipeline.save", { pipeline_id: "нет", base_version: 1, ...body("Ещё") })).toBe("pipeline_not_found");
    expect(await refused("pipeline.copy", { pipeline_id: "нет", name: "Ещё" })).toBe("pipeline_not_found");
    expect(await refused("pipeline.archive", { pipeline_id: "нет" })).toBe("pipeline_not_found");
    expect(await w.view("view.pipeline", { pipelineId: "нет" })).toMatchObject({ ok: false });
    expect(await w.view("view.pipeline", { pipelineId: id, version: 9 })).toMatchObject({ ok: false });
    // Ревизии и области у этих команд нет.
    expect((await w.command("pipeline.copy", { pipeline_id: id, name: "Ещё" }, { expected_rev: 1 })).status).toBe("rejected");
    expect((await w.command("pipeline.copy", { pipeline_id: id, name: "Ещё" }, { scope: { project: "p1" } })).error?.code).toBe("scope_mismatch");
  });

  it("копия — новый конвейер с версией 1; архивный не берётся в работу и не сохраняется, с незаконченной заявкой не архивируется", async () => {
    const w = await seeded();
    const copy = await w.command("pipeline.copy", { pipeline_id: "development", name: "Моя разработка" });
    expect(copy).toMatchObject({ status: "ok", new_rev: 1 });
    const id = copy.entity_refs[0]!.id;
    expect(await w.view("view.pipeline", { pipelineId: id })).toMatchObject({ value: { name: "Моя разработка", version: 1, versions: [1] } });

    const run = (campaign: string, state: string) => sql(w.h).run(
      "INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, created_at, updated_at, created_by) VALUES (?, ?, 1, 'imperium/x', ?, 1, 1, 'owner')",
      [campaign, id, state],
    );
    run("k1", "backlog");
    run("k2", "running");
    run("k3", "done");
    run("k4", "paused");
    expect(await w.view("view.pipelines")).toMatchObject({ value: { pipelines: expect.arrayContaining([expect.objectContaining({ pipelineId: id, activeRuns: 2 })]) } });
    expect((await w.command("pipeline.archive", { pipeline_id: id })).error).toMatchObject({ code: "pipeline_has_runs", params: { runs: 3 } });

    sql(w.h).run("UPDATE pipeline_run SET state = 'stopped'", []);
    expect(await w.command("pipeline.archive", { pipeline_id: id })).toMatchObject({ status: "ok" });
    expect(await w.view("view.pipeline", { pipelineId: id })).toMatchObject({ value: { state: "archived" } });
    expect((await w.command("pipeline.save", { pipeline_id: id, base_version: 1, ...body("Моя разработка") })).error?.code).toBe("pipeline_archived");
    // Повтор архивации ничего не меняет и не отказывает.
    expect(await w.command("pipeline.archive", { pipeline_id: id })).toMatchObject({ status: "ok" });
  });
});

// T1575, ворота качества (стыки 10 и 21): своя версия с шагом и признак новой встроенной редакции.
describe("шаг качества и встроенная редакция", () => {
  const quality = { kind: "quality", mode: "no-regression", limits: { complexity: 10, function_lines: 80, file_lines: null }, by_language: { go: { complexity: 15 } } };
  type Row = { pipelineId: string; builtinNewer: boolean; version: number };
  const development = async (w: Awaited<ReturnType<typeof seeded>>) =>
    ((await w.view("view.pipelines")).value as { pipelines: Row[] }).pipelines.find((row) => row.pipelineId === "development")!;
  /** Окно шлёт поля стадий своими именами. */
  const sent = (value: unknown): unknown => {
    const names: Record<string, string> = { roleId: "role_id", permissionMode: "permission_mode", waitOwner: "wait_owner", cardMinutes: "card_minutes", runHours: "run_hours",
      providerId: "provider_id", modelId: "model_id", functionLines: "function_lines", fileLines: "file_lines", byLanguage: "by_language" };
    if (Array.isArray(value)) return value.map(sent);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "roleTitle" && key !== "needsModel").map(([key, inner]) => [names[key] ?? key, sent(inner)]));
  };
  const read = async (w: Awaited<ReturnType<typeof seeded>>, input: object) =>
    (await w.view("view.pipeline", input)).value as { name: string; version: number; versions: number[]; stages: { verify: unknown[] }[]; limits: { cards: number; runHours: number } };

  function templateWithCards(cards: number) {
    const original = developmentTemplate.developmentPipeline;
    return vi.spyOn(developmentTemplate, "developmentPipeline").mockImplementation((model) => {
      const made = original(model);
      return { ...made, definition: { ...made.definition, limits: { cards, runHours: 12 } } };
    });
  }

  it("шаг сохраняется из окна и читается его именами", async () => {
    const w = await seeded();
    const made = await w.command("pipeline.create", body("Ворота", { stages: [{ ...work, verify: [quality, ...work.verify] }, owner] }));
    expect(made).toMatchObject({ status: "ok" });
    expect((await read(w, { pipelineId: made.entity_refs[0]!.id })).stages[0]!.verify[0])
      .toEqual({ kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: null }, byLanguage: { go: { complexity: 15 } } });
  });

  it.each(["g0", "GO", "function_lines", "constructor", "__proto__", " "])("неизвестный язык %j отклоняется без записи версии", async (language) => {
    const w = await seeded();
    const verify = [{ ...quality, by_language: { [language]: { complexity: 15 } } }, ...work.verify];
    const made = await w.command("pipeline.create", body("Ворота", { stages: [{ ...work, verify }, owner] }));
    expect(issuesOf(made)).toEqual(["rejected", "pipeline_invalid", [{ stage_key: "write", field: "verify.0.by_language", code: "shape_invalid" }]]);
    expect(sql(w.h).all("SELECT version FROM pipeline_version")).toEqual([{ version: 1 }, { version: 1 }, { version: 1 }, { version: 1 }]);
  });

  it("при исчезновении прежней модели новая встроенная редакция сохраняется на нынешней модели того же семейства", async () => {
    const old = templateWithCards(7);
    const w = await seeded().finally(() => old.mockRestore());
    const current = await read(w, { pipelineId: "development" });
    expect(await w.command("pipeline.save", { pipeline_id: "development", base_version: 1, name: "Моя", stages: sent(current.stages), limits: sent(current.limits) }))
      .toMatchObject({ status: "ok" });
    w.setModels(["claude-sonnet-5-7", OPUS, HAIKU]);
    expect(await development(w)).toMatchObject({ builtinNewer: true, version: 2 });
    const builtin = await read(w, { pipelineId: "development", builtin: true });
    expect(builtin.stages[0]).toMatchObject({ roles: [{ model: { providerId: "claude-code", modelId: "claude-sonnet-5-7" } }] });
    expect(await w.command("pipeline.save", { pipeline_id: "development", base_version: 2, name: "Моя", stages: sent(builtin.stages), limits: sent(builtin.limits) }))
      .toMatchObject({ status: "ok" });
    expect(await development(w)).toMatchObject({ builtinNewer: false, version: 3 });
  });

  it("правленая «Разработка» при изменённом встроенном определении: версий столько же, builtinNewer, тело встроенной читается и сохраняется", async () => {
    // Прежняя версия плагина записала другие пределы.
    const old = templateWithCards(7);
    const w = await seeded([SONNET, "claude-sonnet-5-5", OPUS, HAIKU]).finally(() => old.mockRestore());
    expect((await development(w)).builtinNewer).toBe(false);
    const current = await read(w, { pipelineId: "development" });
    expect(await w.command("pipeline.save", { pipeline_id: "development", base_version: 1, name: "Разработка", stages: sent(current.stages), limits: sent(current.limits) }))
      .toMatchObject({ status: "ok" });
    expect(await development(w)).toMatchObject({ builtinNewer: true, version: 2 });

    const builtin = await read(w, { pipelineId: "development", builtin: true });
    expect([builtin.version, builtin.versions, builtin.limits, current.limits]).toEqual([2, [1, 2], { cards: 40, runHours: 12 }, { cards: 7, runHours: 12 }]);
    // У другой версии Sonnet то же семейство.
    const olderSonnet = JSON.parse(JSON.stringify(sent(builtin.stages)).replaceAll("claude-sonnet-5-6", "claude-sonnet-5-5")) as unknown;
    expect(await w.command("pipeline.save", { pipeline_id: "development", base_version: 2, name: "Разработка", stages: olderSonnet, limits: sent(builtin.limits) }))
      .toMatchObject({ status: "ok" });
    expect(await development(w)).toMatchObject({ builtinNewer: false, version: 3 });
    expect(await w.command("pipeline.save", { pipeline_id: "development", base_version: 3, name: "Разработка", stages: sent(builtin.stages), limits: { cards: 9, run_hours: 12 } }))
      .toMatchObject({ status: "ok" });
    // Сохранённая редакция остаётся в истории после новой правки головы.
    expect(await development(w)).toMatchObject({ builtinNewer: false, version: 4 });

    const fresh = templateWithCards(50);
    try {
      expect(await development(w)).toMatchObject({ builtinNewer: true, version: 4 });
    } finally {
      fresh.mockRestore();
    }
  });

  it("правленая без изменений встроенного — признака нет; у своего конвейера тела встроенной нет", async () => {
    const w = await seeded();
    const current = await read(w, { pipelineId: "development" });
    expect(await w.command("pipeline.save", { pipeline_id: "development", base_version: 1, name: "Разработка моя", stages: sent(current.stages), limits: sent(current.limits) }))
      .toMatchObject({ status: "ok" });
    expect((await development(w)).builtinNewer).toBe(false);
    const made = await w.command("pipeline.create", body("Мой"));
    expect(await w.view("view.pipeline", { pipelineId: made.entity_refs[0]!.id, builtin: true })).toEqual({ ok: false, code: "not_found" });
  });
});

it("у знакомства меняются настройки, состав и копирование защищены", async () => {
  const w = await seeded();
  const view = await w.view("view.pipeline", { pipelineId: "existing-project" });
  const definition = view.value as Definition;
  const draft = definitionCommand({
    ...definition, limits: { cards: 150, runHours: 20 },
    stages: definition.stages.map(stage => stage.key === "ex-read" ? { ...stage, title: "Чтение проекта", parallel: 3 } : stage),
  });
  const fixed = { status: "rejected", error: { code: "pipeline_invalid", params: {
    issues: [{ stage_key: null, field: "stages", code: "introduction_fixed" }],
  } } };
  expect(await w.command("pipeline.copy", { pipeline_id: "existing-project", name: "Копия знакомства" })).toMatchObject(fixed);
  const illegal = definitionCommand({ ...definition, stages: definition.stages.map(stage => stage.key === "ex-read" ? { ...stage, key: "read-other" } : stage) });
  expect(await w.command(illegal.name, illegal.payload)).toMatchObject(fixed);
  expect(await w.command(draft.name, draft.payload)).toMatchObject({ status: "ok", new_rev: 2 });
});
