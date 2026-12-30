// P6A-10b (13): чтения ролей и моделей — порядок, форма, отсутствие каталога; чтения не пишут.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { insertRole } from "../../storage/profiles.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { readModels, readRoles } from "./roster-roles.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

describe("readRoles", () => {
  it("роли в порядке имени, затем идентификатора, формой экрана", () => {
    expect(uow.run((tx) => {
      for (const [id, name] of [["r3", "Б"], ["r2", "А"], ["r1", "Б"]]) {
        insertRole(tx, { id: id!, name: name!, nameKey: `${name}-${id}`, department: "mechanicus", permissions: ["task.view", "workspace.write"] }, { at: 1, by: "owner" });
      }
    })).toMatchObject({ ok: true });
    const role = (roleId: string, name: string) => ({ roleId, name, department: "mechanicus", permissions: ["task.view", "workspace.write"], rev: 1 });
    expect(uow.read(readRoles)).toEqual([role("r2", "А"), role("r1", "Б"), role("r3", "Б")]);
  });

  it("ролей нет — пустой перечень, событий и строк не прибавляется", () => {
    expect(uow.read(readRoles)).toEqual([]);
    expect(st.port.all("SELECT id FROM event")).toEqual([]);
  });
});

describe("readModels", () => {
  it("порядок — провайдер, затем модель", () => {
    const choice = (providerId: string, modelId: string) => ({ providerId, modelId });
    expect(readModels({ models: [choice("codex", "a"), choice("claude-code", "b"), choice("claude-code", "a")], unreadable: ["pi"] }))
      .toEqual({ ok: true, value: [choice("claude-code", "a"), choice("claude-code", "b"), choice("codex", "a")] });
  });

  it("каталог не получен — отказ чтения", () => {
    expect(readModels(null)).toEqual({ ok: false, code: "catalog_unavailable" });
    expect(readModels(undefined)).toEqual({ ok: false, code: "catalog_unavailable" });
    expect(readModels({ models: [], unreadable: ["codex"] })).toEqual({ ok: false, code: "catalog_unavailable" });
    expect(readModels({ models: [], unreadable: [] })).toEqual({ ok: true, value: [] });
  });
});
