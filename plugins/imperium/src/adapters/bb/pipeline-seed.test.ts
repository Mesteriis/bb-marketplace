// К1-seed (T1575): вызов посева при старте — старт его не ждёт, отказ повторяется, выгрузка повторы снимает.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEPARTMENT_TEMPLATES } from "../../core/application/permissions/templates.ts";
import { actionSubjects, isPermissionAction } from "../../core/application/permissions/vocab.ts";
import { newProjectPipeline } from "../../core/orchestration/pipeline/builtin-new-project.ts";
import { readPipelines, readVersion, saveVersion } from "../../core/orchestration/pipeline/store.ts";
import type { ModelCatalog } from "../../core/ports/roster.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { listRoles } from "../../core/storage/profiles.ts";
import { readRoleVersion, readRoleVersions, saveRoleVersion, writeAttemptRoleVersion, readAttemptRoleVersion } from "../../core/storage/role-versions.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { createPipelineSeed } from "./pipeline-seed.ts";

const CATALOG: ModelCatalog = {
  models: ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"].map((modelId) => ({ providerId: "claude-code", modelId })), unreadable: [],
};

let st: TestStorage;
beforeEach(() => {
  vi.useFakeTimers();
  st = createTestStorage();
  runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
});
afterEach(() => {
  vi.useRealTimers();
  st.close();
});

function stand(answers: readonly (ModelCatalog | null | Error)[], denied?: string) {
  const left = [...answers];
  const catalog = vi.fn(async () => {
    const next = left.length > 1 ? left.shift()! : left[0]!;
    if (next instanceof Error) throw next;
    return next;
  });
  const lines: string[] = [];
  const disposers: (() => void)[] = [];
  let stopping = false;
  const uow = createUnitOfWork(st.port, () => null);
  const context = {
    bb: {
      log: { info: (line: string) => void lines.push(line), warn: (line: string) => void lines.push(line), error: (line: string) => void lines.push(line) },
      onDispose: (fn: () => void) => void disposers.push(fn),
    },
    storage: { uow, safeMode: { current: () => null } },
    nodeId: "node-1", clock: { now: () => 100 }, stopping: () => stopping,
  };
  const seed = createPipelineSeed({
    catalog, templates: DEPARTMENT_TEMPLATES,
    grantable: (action) => action !== denied && isPermissionAction(action) && actionSubjects(action).includes("agent"),
  });
  seed.transports(context as never);
  const dispose = () => {
    stopping = true;
    for (const fn of disposers) fn();
  };
  return { seed, catalog, lines, dispose };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
const MINUTE = 60_000;

it("обновляет неизменённую роль новой версией, сохраняет изменённую и закрепление старой попытки", async () => {
  const uow = createUnitOfWork(st.port, () => null);
  const roles = [
    ["imperium-architect", "Архитектор"], ["imperium-reviewer", "Ревьюер"],
  ] as const;
  expect(uow.run(tx => {
    for (const [id, name] of roles) tx.run(`INSERT INTO agent_role(id,name,name_key,department,permissions_json,created_at,updated_at,created_by)
      VALUES (?,?,?,'mechanicus','["task.view"]',1,1,'imperium')`, [id, name, name.toLowerCase()]);
    const old = readRoleVersion(tx, "imperium-architect")!;
    writeAttemptRoleVersion(tx, "at-old", { roleId: old.roleId, version: 1, roleHash: old.hash, briefHash: "brief", profileRevisionId: "profile" }, { at: 1, by: "seed" });
    const reviewer = readRoleVersion(tx, "imperium-reviewer")!;
    saveRoleVersion(tx, reviewer, { duties: "Проверь ответы API", instructions: "", selected: { skills: ["мой-навык"], servers: [] } }, { at: 2, by: "owner" });
  }).ok).toBe(true);
  const first = stand([CATALOG]);
  await settle();
  first.dispose();
  const second = stand([CATALOG]);
  await settle();
  second.dispose();

  const versions = readRoleVersions(st.port, "imperium-architect");
  expect(versions).toMatchObject([
    { version: 2, strict: true, builtins: ["Bash", "Edit", "Glob", "Grep", "Read", "Skill", "Write"], toolsetOrigin: "default",
      bridge: ["imperium_code_graph"], selected: { skills: ["api-and-interface-design", "architecture-principles"], servers: [] } },
    { version: 1, hash: "5d7a7d4d49d1362445d446a2dac7eda9a1a647c6500ac70f7bdceef3e22c8531", selected: { skills: [], servers: [] } },
  ]);
  expect(versions[1]?.strict).toBeUndefined();
  expect(readAttemptRoleVersion(st.port, "at-old")).toMatchObject({ version: 1, roleHash: "5d7a7d4d49d1362445d446a2dac7eda9a1a647c6500ac70f7bdceef3e22c8531" });
  expect(readRoleVersion(st.port, "imperium-reviewer")).toMatchObject({ version: 2, duties: "Проверь ответы API", selected: { skills: ["мой-навык"] } });
  expect(st.port.all("SELECT action,payload_json FROM event WHERE action='role.toolset_defaulted'")).toEqual([
    { action: "role.toolset_defaulted", payload_json: "{}" },
  ]);
  expect(readRoleVersion(st.port, "imperium-acceptor")).toMatchObject({ version: 1, strict: true, builtins: ["Glob", "Grep", "Read"],
    selected: { skills: [], servers: [] } });
});

describe("посев «Нового проекта»", () => {
  const rows = () => readPipelines(st.port).map(({ id, state, head_version }) => [id, state, head_version]).sort();

  it("два старта дают по одной версии; у обсуждения есть опрос, план, анализ и выбор", async () => {
    for (let i = 0; i < 2; i++) {
      const { dispose } = stand([CATALOG]);
      await settle();
      dispose();
    }
    expect(rows()).toEqual([["development", "active", 1], ["existing-project", "active", 1], ["new-project", "active", 1], ["project-scheme", "active", 1]]);
    const discussion = readVersion(st.port, "new-project", 1)!;
    expect(discussion.limits).toEqual({ cards: 16, runHours: 2 });
    expect(discussion.stages.map(({ kind }) => kind)).toEqual(["agent", "plan", "fanout", "agent", "agent", "agent", "agent", "owner"]);
    expect(discussion.stages.slice(0, 7)).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "Опрос", waitOwner: true, produces: "docs/imperium/{run}/questions.md" }),
      expect.objectContaining({ title: "План исследования", produces: "docs/imperium/{run}/plan.json" }),
      expect.objectContaining({ title: "Анализ", parallel: 3, verify: [{ kind: "commands" }] }),
      expect.objectContaining({ title: "Сравнение", produces: "docs/imperium/{run}/compare.md" }),
      expect.objectContaining({ title: "Проба", produces: "docs/imperium/{run}/trial.md" }),
      expect.objectContaining({ title: "Предложение", produces: "docs/imperium/{run}/brief.md" }),
      expect.objectContaining({ title: "Спор", verify: [] }),
    ]));
    expect(discussion.stages[7]).toMatchObject({ title: "Выбор", decision: "new-project", produces: "docs/imperium/{run}/RESULT.md" });
    expect(discussion.stages[2]).toMatchObject({ roles: [
      { role: "imperium-product", model: { provider_id: "claude-code", model_id: "claude-haiku-5-5" } },
      { role: "imperium-code", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-6" } },
      { role: "imperium-tech", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-6" } },
      { role: "imperium-scout", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-6" } },
    ] });
    expect(listRoles(st.port).find((role) => role.id === "imperium-opponent"))
      .toMatchObject({ department: "mechanicus", permissions: ["task.view", "result.report"] });
    const development = readVersion(st.port, "development", 1)!;
    expect(development.stages).toHaveLength(5);
    expect(development.stages[4]).toEqual({ kind: "owner", key: "dev-acceptance", title: "Приёмка", produces: "docs/imperium/{run}/RESULT.md",
      live: { role: "imperium-acceptor", model: { provider_id: "claude-code", model_id: "claude-haiku-5-5" }, returns: 2, cardMinutes: 30 } });
  });

  it.each([
    ["imperium", "active", "active", 2],
    ["owner", "active", "active", 1],
    ["imperium", "archived", "archived", 1],
  ])("следующий старт обновляет только нетронутую активную версию (%s, %s)", async (author, state, expectedState, version) => {
    const modelsByFamily = { sonnet: "claude-sonnet-5-6", opus: "claude-opus-5-6", haiku: "claude-haiku-5-5" };
    const { id, name, definition } = newProjectPipeline((family) => ({ provider_id: "claude-code", model_id: modelsByFamily[family] }));
    const uow = createUnitOfWork(st.port, () => null);
    expect(uow.run((tx) => saveVersion(tx, { id, name, definition, base_version: 0 }, { actor: author, now: 1 })))
      .toEqual({ ok: true, value: { ok: true, version: 1 } });
    const first = stand([CATALOG]);
    await settle();
    first.dispose();
    st.port.run("UPDATE pipeline SET state = ? WHERE id = 'new-project'", [state]);
    const models = [...CATALOG.models, { providerId: "claude-code", modelId: "claude-sonnet-5-7" }];
    const next = stand([{ models, unreadable: [] }]);
    await settle();
    next.dispose();
    expect(rows()).toEqual([["development", "active", 2], ["existing-project", "active", 2], ["new-project", expectedState, version], ["project-scheme", "active", 2]]);
  });

  it("отказ в правах «Разработки» не мешает поставить «Новый проект»", async () => {
    const { seed, dispose } = stand([CATALOG], "review.verify");
    await settle();
    dispose();
    expect(rows()).toEqual([["existing-project", "active", 1], ["new-project", "active", 1], ["project-scheme", "active", 1]]);
    expect(seed.refusal("development")).toEqual({ reason: "rights_outside_template", missing: ["review.verify"] });
    expect(seed.refusal("new-project")).toBeNull();
  });

  it("отказ записи даёт причину для своего id, второй конвейер остаётся доступен", async () => {
    st.port.run("CREATE TRIGGER refuse_seed BEFORE INSERT ON pipeline WHEN NEW.id = 'new-project' BEGIN SELECT RAISE(ABORT, 'тестовый отказ'); END");
    const { seed, dispose } = stand([CATALOG]);
    await settle();
    dispose();
    expect(rows()).toEqual([["development", "active", 1], ["existing-project", "active", 1], ["project-scheme", "active", 1]]);
    expect(seed.refusal("development")).toBeNull();
    expect(seed.refusal("new-project")).toEqual({ reason: "storage_unavailable", missing: [] });
  });
});

describe("посев при старте", () => {
  it("старт не ждёт каталога; конвейер появляется, повторов нет", async () => {
    const { seed, catalog } = stand([CATALOG]);
    expect(seed.status()).toBeNull();
    await settle();
    expect(seed.status()).toEqual({ ok: true, outcome: "installed" });
    expect(readPipelines(st.port).map((p) => p.name).sort()).toEqual(["Знакомство с проектом", "Новый проект", "Разработка", "Схема проекта"]);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(catalog).toHaveBeenCalledTimes(1);
  });

  it("каталог не получен или сломан — причина названа один раз, чтение повторяется до удачи", async () => {
    const { seed, catalog, lines } = stand([null, new Error("host"), null, CATALOG]);
    await settle();
    expect(seed.status()).toEqual({ ok: false, reason: "catalog_unavailable" });
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(lines.filter((line) => line.includes("catalog_unavailable"))).toEqual([
      "Конвейер «Разработка» не поставлен: catalog_unavailable",
      "Конвейер «Новый проект» не поставлен: catalog_unavailable",
      "Конвейер «Знакомство с проектом» не поставлен: catalog_unavailable",
      "Конвейер «Схема проекта» не поставлен: catalog_unavailable",
    ]);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect([seed.status(), catalog.mock.calls.length]).toEqual([{ ok: true, outcome: "installed" }, 4]);
  });

  it("паузы повтора: 1, 2, 5, 10 минут и дальше по 10", async () => {
    const { catalog } = stand([null]);
    await settle();
    const calls = async (minutes: number) => {
      await vi.advanceTimersByTimeAsync(minutes * MINUTE - 1);
      const before = catalog.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);
      return [before, catalog.mock.calls.length];
    };
    expect([await calls(1), await calls(2), await calls(5), await calls(10), await calls(10), await calls(10)])
      .toEqual([[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7]]);
  });

  it("выгрузка снимает повторы", async () => {
    const { catalog, dispose } = stand([null]);
    await settle();
    await vi.advanceTimersByTimeAsync(MINUTE);
    dispose();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(catalog).toHaveBeenCalledTimes(2);
  });
});
