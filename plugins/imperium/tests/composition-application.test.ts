// P3B-02: композиция application — один реестр, словарь действий, закрытие регистрации после `ready`.
import { afterEach, describe, expect, it } from "vitest";
import { composeApplication } from "../src/composition/application.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { storageFail } from "../src/core/storage/sql-port.ts";
import { createUnitOfWork, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";

const open = { allow: "all" as const };
let st: TestStorage | undefined;
afterEach(() => st?.close());

const compose = (allowRole = true, wrap: (uow: UnitOfWork) => UnitOfWork = (u) => u, report: (f: { name: string; code: string }) => void = () => undefined) => {
  st = createTestStorage();
  expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  let n = 1;
  return composeApplication({
    uow: wrap(createUnitOfWork(st.port, () => null)), originNodeId: "node-1", now: () => 1000,
    newId: () => `01930000-0000-7000-8000-${String(n++).padStart(12, "0")}`, reportPersistFailure: report,
    loadSnapshot: () => ({
      layers: { organization: open, project: open, task: open, platform: open, role: allowRole ? open : { allow: [] } },
      invariantClass: "ordinary",
    }),
  });
};
const env = { command_id: "01930000-0000-7000-8000-0000000000aa", name: "task.view_it", scope: {}, payload: {}, issued_at: 1, correlation_id: "c" };
const OWNER = { kind: "user", id: "owner", via: "ui", assurance: "A2" } as const;

describe("composeApplication", () => {
  it("операция с действием из словаря исполняется через проверку права", () => {
    const c = compose();
    c.registerOperation("task.view_it", () => ({ entityRefs: [] }), "task.view");
    expect(c.application.execute(env, OWNER).status).toBe("ok");
  });
  it("слой роли не разрешает → rejected/permission_denied, обработчик не вызван", () => {
    const c = compose(false);
    let called = false;
    c.registerOperation("task.view_it", () => ((called = true), { entityRefs: [] }), "task.view");
    expect(c.application.execute(env, OWNER)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted", layer: "role" } } });
    expect(called).toBe(false);
  });
  it("действие вне словаря при регистрации — отказ", () => {
    expect(() => compose().registerOperation("task.view_it", () => ({ entityRefs: [] }), "task.peek" as never)).toThrow(/словар/);
  });
  it("registerOperation после ready — отказ", () => {
    const c = compose();
    c.ready();
    expect(() => c.registerOperation("task.view_it", () => ({ entityRefs: [] }), "task.view")).toThrow(/закрыта/);
  });
  it("M68: сбой записи отказа доходит до переданного reportPersistFailure", () => {
    const reports: { name: string; code: string }[] = [];
    let runs = 0;
    const flaky = (u: UnitOfWork): UnitOfWork => ({
      run: (fn) => (++runs === 1 ? u.run(fn) : storageFail("migration_failed", "диск")),
      read: u.read.bind(u),
    });
    const c = compose(false, flaky, (f) => { reports.push({ ...f }); });
    c.registerOperation("task.view_it", () => ({ entityRefs: [] }), "task.view");
    expect(c.application.execute(env, OWNER).error?.code).toBe("permission_denied");
    expect(reports).toEqual([{ name: "task.view_it", code: "permission_denied" }]);
  });
  it("ownerProofVerified композиции доходит до guard: govern закрыт без зависимости", () => {
    const c = compose();
    c.registerOperation("grant.go", () => ({ entityRefs: [] }), "grant.expand");
    expect(c.application.execute({ ...env, name: "grant.go" }, OWNER)).toMatchObject({ status: "rejected", error: { params: { reason: "approval_required" } } });
  });
});
