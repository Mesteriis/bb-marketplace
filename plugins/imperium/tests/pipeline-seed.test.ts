// К1-seed (T1575): «Разработка» и её роли в хранилище. Повтор ничего не меняет, чужое и правленое не трогается.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { actionSubjects, isPermissionAction } from "../src/core/application/permissions/vocab.ts";
import { DEPARTMENT_TEMPLATES } from "../src/core/application/permissions/templates.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { insertRole, listRoles } from "../src/core/storage/profiles.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { developmentPipeline, withPinnedOwnerLive } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { seedDevelopment, type SeedInput } from "../src/core/orchestration/pipeline/seed.ts";
import { createRun, readPipelines, readRun, readVersion, saveVersion, startRun } from "../src/core/orchestration/pipeline/store.ts";
import type { PipelineDefinition } from "../src/core/orchestration/pipeline/types.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());
const write = <T>(fn: (tx: Tx) => T): T => {
  const done = uow.run(fn);
  if (!done.ok) throw new Error(done.error.code);
  return done.value;
};

const claude = (...ids: string[]) => ids.map((modelId) => ({ providerId: "claude-code", modelId }));
const CATALOG = {
  models: [
    { providerId: "acp-x", modelId: "claude-sonnet-9" },
    ...claude("claude-haiku-4-5-20251001", "claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-5", "claude-sonnet-5-6", "sonnet"),
  ],
  unreadable: [] as string[],
};
let ids = 0;
const input = (over: Partial<SeedInput> = {}): SeedInput => ({
  catalog: CATALOG, templates: DEPARTMENT_TEMPLATES, originNodeId: "node-1", now: 10, newId: () => `id-${++ids}`,
  grantable: (action) => isPermissionAction(action) && actionSubjects(action).includes("agent"), ...over,
});
const seed = (over: Partial<SeedInput> = {}) => write((tx) => seedDevelopment(tx, input(over)));
/** Всё, что посев мог бы изменить. */
const stored = () => ["agent_role", "pipeline", "pipeline_version", "event"].map((table) => st.port.all(`SELECT * FROM ${table}`));
const head = () => {
  const [pipeline] = readPipelines(st.port);
  return readVersion(st.port, pipeline!.id, pipeline!.head_version)!;
};
const modelsOfHead = () => head().stages.flatMap((stage) => (stage.kind === "owner" ? [] : [
  ...stage.roles.map((entry) => entry.model.model_id), ...stage.verify.flatMap((entry) => (entry.kind === "agent" ? [entry.model.model_id] : [])),
]));
const AUTHOR = ["task.view", "workspace.write", "command.run", "result.report", "task.update", "review.request"];

describe("первый посев", () => {
  it("закрытый каталог не мешает посеву роли для последнего захода", () => {
    seed({ catalog: null });
    seed({ catalog: null });
    expect(listRoles(st.port)).toMatchObject([{
      id: "imperium-assassinorum", name: "Официо Ассасинорум", department: "assassinorum",
      permissions: ["task.view", "workspace.write", "command.run", "result.report", "task.update", "review.request"],
    }]);
    expect(readPipelines(st.port)).toEqual([]);
  });

  it("конвейер «Разработка», семь ролей mechanicus и роль последнего захода", () => {
    expect(seed()).toEqual({ ok: true, outcome: "installed" });
    expect(readPipelines(st.port)).toMatchObject([{ id: "development", name: "Разработка", state: "active", head_version: 1 }]);
    expect(listRoles(st.port).map((role) => [role.id, role.name, role.department, role.permissions.slice().sort()])).toEqual([
      ["imperium-analyst", "Аналитик", "mechanicus", [...AUTHOR].sort()],
      ["imperium-architect", "Архитектор", "mechanicus", [...AUTHOR].sort()],
      ["imperium-assassinorum", "Официо Ассасинорум", "assassinorum", [...AUTHOR].sort()],
      ["imperium-acceptor", "Приёмщик", "mechanicus", ["result.report", "task.view"]],
      ["imperium-developer", "Разработчик", "mechanicus", [...AUTHOR].sort()],
      ["imperium-reviewer", "Ревьюер", "mechanicus", ["result.report", "review.request", "review.verify", "task.update", "task.view"]],
      ["imperium-tester", "Тестировщик", "mechanicus", [...AUTHOR, "review.verify"].sort()],
      ["imperium-lead", "Техлид", "mechanicus", [...AUTHOR].sort()],
    ]);
  });

  it("модели — новейшие по числам версии среди провайдера claude-code; дата в имени версией не считается", () => {
    seed();
    expect([...new Set(modelsOfHead())].sort()).toEqual(["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"]);
  });

  it("версий нет, есть псевдонимы — берутся они; 10 новее 9", () => {
    seed({ catalog: { models: claude("claude-sonnet-5-9", "claude-sonnet-5-10", "opus", "haiku"), unreadable: [] } });
    expect([...new Set(modelsOfHead())].sort()).toEqual(["claude-sonnet-5-10", "haiku", "opus"]);
  });
});

describe("повтор и чужие правки", () => {
  it("даёт добавить живую приёмку версией 5, оставляя начатую на версии 4", () => {
    const models = { sonnet: "claude-sonnet-5-6", opus: "claude-opus-5-6", haiku: "claude-haiku-5-5" };
    const { definition: suggested } = developmentPipeline(family => ({ provider_id: "claude-code", model_id: models[family] }));
    const current = withPinnedOwnerLive(suggested, { ...suggested, stages: [] });
    write(tx => {
      const by = { actor: "imperium", now: 1 };
      for (let base = 0; base < 4; base++) expect(saveVersion(tx, { id: "development", name: "Разработка", definition: current, base_version: base }, by)).toMatchObject({ ok: true });
      createRun(tx, { campaign_id: "existing", pipeline_id: "development", branch: "imperium/existing" }, by);
      expect(startRun(tx, "existing", by, null)).toBe(true);
    });
    expect(seed()).toEqual({ ok: true, outcome: "current" });
    expect(head().stages.at(-1)).not.toHaveProperty("live");
    expect(write(tx => saveVersion(tx, { id: "development", name: "Разработка", definition: suggested, base_version: 4 }, { actor: "owner", now: 2 })))
      .toEqual({ ok: true, version: 5 });
    expect(readRun(st.port, "existing")).toMatchObject({ version: 4 });
    expect(readVersion(st.port, "development", 4)?.stages.at(-1)).not.toHaveProperty("live");
    expect(head().stages.at(-1)).toMatchObject({ live: { role: "imperium-acceptor", returns: 2, cardMinutes: 30 } });
  });

  it("добавляет качество новой редакцией и оставляет начатую заявку на прежней", () => {
    const { definition } = developmentPipeline((family) => ({
      provider_id: "claude-code", model_id: family === "haiku" ? "claude-haiku-5-5" : `claude-${family}-5-6`,
    }));
    const previous: PipelineDefinition = {
      ...definition, stages: definition.stages.map((stage) => stage.kind === "owner" ? stage
        : { ...stage, verify: stage.verify.filter((step) => step.kind !== "quality") }),
    };
    write((tx) => saveVersion(tx, { id: "development", name: "Разработка", definition: previous, base_version: 0 }, { actor: "imperium", now: 1 }));
    write((tx) => createRun(tx, { campaign_id: "k1", pipeline_id: "development", branch: "imperium/k1" }, { actor: "owner", now: 2 }));
    write((tx) => startRun(tx, "k1", { actor: "owner", now: 2 }));
    expect(seed()).toEqual({ ok: true, outcome: "updated" });
    const stepKinds = (version: number) => {
      const build = readVersion(st.port, "development", version)?.stages.find((stage) => stage.key === "dev-build");
      return build?.kind === "fanout" ? build.verify.map((step) => step.kind) : undefined;
    };
    expect(head().version).toBe(2);
    expect(readRun(st.port, "k1")?.version).toBe(1);
    expect(stepKinds(1)).toEqual(["commands", "agent", "agent", "commands"]);
    expect(stepKinds(2)).toEqual(["commands", "quality", "agent", "agent", "commands"]);
    expect(seed({ now: 20 })).toEqual({ ok: true, outcome: "current" });
    expect(head().version).toBe(2);
  });

  it("второй вызов ничего не меняет", () => {
    seed();
    const before = stored();
    expect(seed({ now: 99 })).toEqual({ ok: true, outcome: "current" });
    expect(stored()).toEqual(before);
  });

  it("у провайдера вышла модель новее — новой версией, прежняя цела, начатая заявка остаётся на своей", () => {
    seed();
    write((tx) => createRun(tx, { campaign_id: "k1", pipeline_id: "development", branch: "imperium/k1" }, { actor: "owner", now: 11 }));
    write((tx) => startRun(tx, "k1", { actor: "owner", now: 11 }));
    const first = head();
    const newer = { ...CATALOG, models: [...CATALOG.models, ...claude("claude-sonnet-6")] };
    expect(seed({ catalog: newer, now: 20 })).toEqual({ ok: true, outcome: "updated" });
    expect(head().version).toBe(2);
    expect(modelsOfHead()).toContain("claude-sonnet-6");
    expect(readVersion(st.port, "development", 1)).toEqual(first);
    expect(readRun(st.port, "k1")!.version).toBe(1);
  });

  it("версию владельца посев не заслоняет", () => {
    seed();
    const { pipeline_id: _id, version: _version, ...definition } = head();
    const mine: PipelineDefinition = { ...definition, limits: { cards: 7, runHours: 1 } };
    expect(write((tx) => saveVersion(tx, { id: "development", name: "Моя разработка", definition: mine, base_version: 1 }, { actor: "owner-1", now: 15 }))).toEqual({ ok: true, version: 2 });
    const before = stored();
    expect(seed({ catalog: { ...CATALOG, models: [...CATALOG.models, ...claude("claude-sonnet-6")] } })).toEqual({ ok: true, outcome: "owner_edited" });
    expect(stored()).toEqual(before);
  });

  it("роль, которой не стало, возвращается и у правленого конвейера", () => {
    seed();
    st.port.run("UPDATE pipeline SET state = 'archived'");
    st.port.run("DELETE FROM agent_role WHERE id = 'imperium-tester'");
    expect(seed({ catalog: null })).toEqual({ ok: true, outcome: "archived" });
    expect(listRoles(st.port)).toHaveLength(8);
  });

  it("архивный конвейер не оживает и не получает версий", () => {
    seed();
    st.port.run("UPDATE pipeline SET state = 'archived'");
    const before = stored();
    expect(seed({ catalog: { ...CATALOG, models: claude("claude-sonnet-6", "claude-opus-6", "claude-haiku-6") } })).toEqual({ ok: true, outcome: "archived" });
    expect(stored()).toEqual(before);
  });

  it("правленая роль остаётся как есть", () => {
    seed();
    st.port.run("UPDATE agent_role SET name = 'Мой аналитик', permissions_json = '[\"task.view\"]' WHERE id = 'imperium-analyst'");
    seed();
    expect(listRoles(st.port).find((role) => role.id === "imperium-analyst")).toMatchObject({ name: "Мой аналитик", permissions: ["task.view"] });
  });
});

describe("база владельца, где роли уже есть", () => {
  const own = (id: string, name: string) => write((tx) => insertRole(tx, { id, name, nameKey: name.toLowerCase(), department: "inquisition", permissions: ["task.view"] }, { at: 1, by: "owner-1" }));

  it("занятое имя получает приписку «· Разработка», роль владельца не меняется", () => {
    own("r-own", "Ревьюер");
    own("r-own-2", "Тестировщик");
    own("r-own-3", "Тестировщик · Разработка");
    expect(seed()).toEqual({ ok: true, outcome: "installed" });
    expect(Object.fromEntries(listRoles(st.port).map((role) => [role.id, role.name]))).toMatchObject({
      "r-own": "Ревьюер", "imperium-reviewer": "Ревьюер · Разработка", "imperium-tester": "Тестировщик · Разработка 2",
    });
  });
});

describe("модели новой встроенной версии растут только вверх (ревью посева)", () => {
  const list = (...ids: string[]) => ({ catalog: { models: claude(...ids), unreadable: [] } });
  const FULL = list("claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5");
  const SHORT = list("claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5");
  const ALIASES = list("sonnet", "opus", "haiku");
  const version = () => readPipelines(st.port)[0]!.head_version;
  const used = () => [...new Set(modelsOfHead())].sort();

  it("полный список, без 5-6, полный, псевдонимы, полный — версия одна", () => {
    expect(seed(FULL)).toEqual({ ok: true, outcome: "installed" });
    for (const catalog of [SHORT, FULL, ALIASES, FULL]) expect([seed(catalog), version()]).toEqual([{ ok: true, outcome: "current" }, 1]);
    expect(used()).toEqual(["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"]);
  });

  it("Sonnet обновляется независимо от отсутствующей Haiku и прежней Opus; повтор не создаёт версию", () => {
    seed(FULL);
    const partial = list("claude-sonnet-5-7", "claude-opus-5-5");
    expect(seed(partial)).toEqual({ ok: true, outcome: "updated" });
    expect(version()).toBe(2);
    expect(used()).toEqual(["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-7"]);
    expect(seed(partial)).toEqual({ ok: true, outcome: "current" });
    expect(version()).toBe(2);
  });

  it("вариант [1m] и порядок списка версию не рождают; при первом посеве берётся имя без него", () => {
    seed(list("claude-opus-5-6[1m]", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"));
    expect(used()).toEqual(["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"]);
    for (const ids of [["claude-opus-5-6[1m]", "claude-sonnet-5-6[1m]", "claude-haiku-5-5"], ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6[1m]"]]) {
      expect(seed(list(...ids))).toEqual({ ok: true, outcome: "current" });
    }
    expect(version()).toBe(1);
  });

  it("поставленный на псевдонимах переходит на имена с версиями", () => {
    seed(ALIASES);
    expect(seed(FULL)).toEqual({ ok: true, outcome: "updated" });
    expect(used()).toEqual(["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"]);
  });

  it("стадии встроенного изменились, а каталог стал беднее — новая версия с прежними моделями", () => {
    seed(FULL);
    const { pipeline_id: _id, version: _version, ...definition } = head();
    // Прежняя версия плагина записала другие пределы.
    write((tx) => saveVersion(tx, { id: "development", name: "Разработка", definition: { ...definition, limits: { cards: 7, runHours: 1 } }, base_version: 1 }, { actor: "imperium", now: 15 }));
    expect(seed(SHORT)).toEqual({ ok: true, outcome: "updated" });
    expect([head().version, head().limits]).toEqual([3, { cards: 40, runHours: 12 }]);
    expect(used()).toEqual(["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"]);
  });
});

describe("имя «Разработка» занято конвейером владельца", () => {
  const owners = () => {
    const definition: PipelineDefinition = { stages: [{ key: "mine", title: "Моё", kind: "owner" }], limits: { cards: 1, runHours: 1 } };
    write((tx) => saveVersion(tx, { id: "p-mine", name: "Разработка", definition, base_version: 0 }, { actor: "owner-1", now: 1 }));
  };

  it("встроенный получает приписку, чужой не меняется; следующая версия имя не трогает", () => {
    owners();
    expect(seed()).toEqual({ ok: true, outcome: "installed" });
    expect(readPipelines(st.port).map((p) => [p.id, p.name, p.head_version])).toEqual([["p-mine", "Разработка", 1], ["development", "Разработка · встроенная", 1]]);
    expect(seed()).toEqual({ ok: true, outcome: "current" });
    expect(seed({ catalog: { ...CATALOG, models: [...CATALOG.models, ...claude("claude-sonnet-6")] } })).toEqual({ ok: true, outcome: "updated" });
    expect(readPipelines(st.port).find((p) => p.id === "development")).toMatchObject({ name: "Разработка · встроенная", head_version: 2 });
  });
});

describe("отказ с причиной, а не пустой конвейер", () => {
  it.each([
    ["каталог не прочитан", { catalog: null }, { ok: false, reason: "catalog_unavailable" }, ["imperium-assassinorum"]],
    ["claude-code не ответил", { catalog: { models: [], unreadable: ["claude-code"] } }, { ok: false, reason: "catalog_unavailable" }, ["imperium-assassinorum"]],
    ["шаблон не даёт прав роли", { templates: { mechanicus: { base: ["task.view"], denied: [] } } }, { ok: false, reason: "rights_outside_template", missing: ["command.run", "result.report", "review.request", "review.verify", "task.update", "workspace.write"] }, []],
  ])("%s", (_name, over, refused, roles) => {
    expect(seed(over as Partial<SeedInput>)).toEqual(refused);
    expect(listRoles(st.port).map(({ id }) => id)).toEqual(roles);
    expect(st.port.all("SELECT id FROM pipeline")).toEqual([]);
    expect(st.port.all("SELECT pipeline_id FROM pipeline_version")).toEqual([]);
    expect(st.port.all("SELECT action FROM event")).toEqual(roles.length === 0 ? [] : [{ action: "role.seeded" }]);
  });

  it("при появлении каталога обычные роли и конвейер добавляются к уже посеянной роли специалиста", () => {
    seed({ catalog: null });
    expect(listRoles(st.port).map(({ id }) => id)).toEqual(["imperium-assassinorum"]);
    expect(st.port.all("SELECT id FROM pipeline")).toEqual([]);
    expect(seed()).toEqual({ ok: true, outcome: "installed" });
    expect(listRoles(st.port)).toHaveLength(8);
  });
});
