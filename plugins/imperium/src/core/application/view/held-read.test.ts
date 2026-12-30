// D1186: задачи удержанных намерений — чтобы панель назвала, что продолжится после «Продолжить».
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlValue } from "../../storage/sql-port.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { readHeldTasks } from "./held-read.ts";

let st: TestStorage;
let attempts = 0;
const put = (table: string, row: Record<string, SqlValue>) => {
  const all = { created_at: 1, updated_at: 1, created_by: "seed", ...row };
  const columns = Object.keys(all);
  st.port.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(all));
};
const task = (id: string, title: string, project: string) =>
  put("task", { id, title, project_id: project, campaign_id: "k1", phase: "work", availability: "runnable" });
/** Удержанное намерение пуска задачи: строка очереди, отправка и попытка с общей корреляцией. */
const launch = (outbox: string, taskId: string) => {
  put("execution_attempt", { id: `a-${outbox}`, task_id: taskId, assignment_id: "as", attempt_no: ++attempts, node_id: "n1", fence_epoch: 1, fence_attempt: 1, execution_state: "dispatching" });
  put("remote_dispatch", { dispatch_id: `d-${outbox}`, cluster_id: "c", assignment_id: "as", attempt_id: `a-${outbox}`, epoch: 1, fence_epoch: 1, fence_attempt: 1, correlation_id: `co-${outbox}`, payload_hash: "h", side: "controller", state: "intent" });
  put("outbox", { id: outbox, kind: "thread.spawn", effect_class: "mutating", payload_json: "{}", dedupe_key: outbox, correlation_id: `co-${outbox}`, state: "pending" });
};

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  task("t1", "Выгрузка", "p1");
  task("t2", "Отчёт", "p2");
  launch("o1", "t1");
  launch("o2", "t2");
  launch("o3", "t1");
  put("outbox", { id: "o4", kind: "thread.send", effect_class: "mutating", payload_json: "{}", dedupe_key: "o4", state: "pending" });
});
afterEach(() => st.close());

const read = (ids: readonly string[], allows: (project: string) => boolean = () => true) => {
  return createUnitOfWork(st.port, () => null).read((reader) => readHeldTasks(reader, ids, allows));
};

describe("задачи удержанного", () => {
  it("по порядку списка, каждая один раз; строка без пуска задачи не называет", () => {
    expect(read(["o1", "o2", "o3", "o4", "нет"])).toEqual([{ taskId: "t1", title: "Выгрузка" }, { taskId: "t2", title: "Отчёт" }]);
  });
  it("задача чужого проекта не называется", () => {
    expect(read(["o1", "o2"], (project) => project === "p2")).toEqual([{ taskId: "t2", title: "Отчёт" }]);
  });
  it("пустой список — пусто", () => {
    expect(read([])).toEqual([]);
  });
});
