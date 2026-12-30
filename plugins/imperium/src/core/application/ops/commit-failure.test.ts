// P3B-04, T257 R-13: настоящий отказ COMMIT (отложенный внешний ключ во временной таблице теста), а не имитация порта.
// Правка задачи внутри такой единицы не сохраняется; исход — `unknown/transaction_aborted`, не `internal_error`; команда не записана.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOperationRegistry } from "../registry.ts";
import { OWNER, createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t1");
  k.st.port.run("PRAGMA foreign_keys = ON");
  k.st.port.run("CREATE TEMP TABLE r13_parent (id TEXT PRIMARY KEY)");
  k.st.port.run("CREATE TEMP TABLE r13_child (parent_id TEXT NOT NULL REFERENCES r13_parent(id) DEFERRABLE INITIALLY DEFERRED)");
});
afterEach(() => k.close());

describe("R-13: реальный отказ COMMIT", () => {
  it("правка задачи откатывается, ответ unknown/transaction_aborted, команда и событие не записаны", () => {
    const registry = createOperationRegistry();
    registry.registerOperation("task.update", (ctx) => {
      ctx.tx.updateByRev({ table: "task", key: { column: "id", value: "t1" }, rev: 1, set: { title: "Не должно сохраниться" } });
      ctx.tx.run("INSERT INTO r13_child (parent_id) VALUES ('нет-такого')");
      return { entityRefs: [{ type: "task", id: "t1", rev: 2 }], newRev: 2 };
    }, "task.update");
    const app = k.application({
      uow: k.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 5, newId: () => `id-${Math.random()}`, reportPersistFailure: () => undefined,
    });
    const r = app.execute({ command_id: "01930000-0000-7000-8000-0000000000f1", name: "task.update", scope: { task: "t1" }, payload: {}, issued_at: 1, correlation_id: "c" }, OWNER);
    expect(r).toMatchObject({ status: "unknown", event_id: null, error: { code: "transaction_aborted", retryable: true } });
    expect(k.row("SELECT title, rev FROM task WHERE id = 't1'")).toEqual({ title: "Задача t1", rev: 1 });
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM command_log")?.n).toBe(0);
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM event")?.n).toBe(0);
  });
  it("после отказа фиксации то же соединение исправно: настоящая операция выполняется сразу после отката", () => {
    const registry = createOperationRegistry();
    registry.registerOperation("task.update", (ctx) => {
      ctx.tx.run("INSERT INTO r13_child (parent_id) VALUES ('нет-такого')");
      return { entityRefs: [{ type: "task", id: "t1", rev: 1 }] };
    }, "task.update");
    const bad = k.application({ uow: k.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 5, newId: () => `id-${Math.random()}`, reportPersistFailure: () => undefined });
    const failed = bad.execute({ command_id: "01930000-0000-7000-8000-0000000000f2", name: "task.update", scope: { task: "t1" }, payload: {}, issued_at: 1, correlation_id: "c" }, OWNER);
    expect(failed.status).toBe("unknown");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM r13_child")?.n).toBe(0);
    expect(k.execute("task.update", { scope: { task: "t1" }, payload: { title: "Исправная правка" } }).status).toBe("ok");
    expect(k.row("SELECT title FROM task WHERE id = 't1'")).toEqual({ title: "Исправная правка" });
  });
});
