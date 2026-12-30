// P7-14, выход (1) и проверка (16): миграция 0406 — ожидание критерия, запуск проверки и его итоги. Только добавление.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.ts";
import { MIGRATION_DEFS } from "./index.ts";
import { CHECK_EVIDENCE_MIGRATION } from "./0406-check-evidence.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";

const before = MIGRATION_DEFS.filter((def) => def.version < 11);
const AUDIT = "created_at, updated_at, created_by";
const AUDIT_VALUES = "1, 1, 'u1'";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = (defs = [...before, CHECK_EVIDENCE_MIGRATION]) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => 0 });
const tried = (sql: string): boolean => {
  try {
    st.port.run(sql);
    return true;
  } catch {
    return false;
  }
};
const columns = (table: string) => st.port.all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`).map((column) => column.name);
const rows = (table: string) => st.port.all(`SELECT * FROM ${table}`);

const expectation = (kind: string, value: string, version = 1) =>
  `INSERT INTO criterion_check (criterion_id, criterion_version, path, expect_kind, expect_value, ${AUDIT}) VALUES ('k1', ${version}, 'A.md', '${kind}', ${value}, ${AUDIT_VALUES})`;
const run = (id: string, no: number, complete: number, candidate: string) =>
  `INSERT INTO check_run (run_id, task_id, attempt_id, run_no, command_id, candidate, simulated, complete, version_sources_json, ${AUDIT}) VALUES ('${id}', 't1', 'at1', ${no}, 'c1', ${candidate}, 0, ${complete}, '{}', ${AUDIT_VALUES})`;
const result = (criterion: string, value: string) =>
  `INSERT INTO check_result (run_id, criterion_id, criterion_version, criterion_text, result, reason, evidence_id, size_bytes, sha256, ${AUDIT}) VALUES ('r1', '${criterion}', 1, 'т', '${value}', NULL, NULL, NULL, NULL, ${AUDIT_VALUES})`;

describe("0406: определение", () => {
  it("логический номер 0406, версия 11 (после 0341), группа additive; в индексе — после 0341", () => {
    expect([CHECK_EVIDENCE_MIGRATION.logical, CHECK_EVIDENCE_MIGRATION.version, CHECK_EVIDENCE_MIGRATION.group]).toEqual(["0406", 11, "additive"]);
    expect(MIGRATION_DEFS.indexOf(CHECK_EVIDENCE_MIGRATION)).toBeGreaterThan(MIGRATION_DEFS.findIndex((def) => def.logical === "0341"));
  });

  it("(16) на наполненной базе: прежние критерии и доказательства дословно, покрытий нет, повторное открытие", () => {
    expect(migrate(before)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 10 } });
    st.port.run(`INSERT INTO criterion (id, task_id, text, version, mandatory, ${AUDIT}) VALUES ('k0', 't0', 'старый', 3, 1, ${AUDIT_VALUES})`);
    st.port.run(`INSERT INTO evidence (id, task_id, level, applicability, result, ${AUDIT}) VALUES ('e0', 't0', 'claimed', 'current', 'pass', ${AUDIT_VALUES})`);
    const old = [rows("criterion"), rows("evidence")];
    expect(migrate()).toEqual({ ok: true, value: { status: "ready", schemaVersion: 11 } });
    expect([rows("criterion"), rows("evidence")]).toEqual(old);
    expect([rows("criterion_check"), rows("check_run"), rows("check_result")]).toEqual([[], [], []]);
    expect(migrate()).toEqual({ ok: true, value: { status: "ready", schemaVersion: 11 } });
  });
});

describe("0406: таблицы", () => {
  beforeEach(() => void migrate());

  it("колонки; аудит — последними", () => {
    expect(columns("criterion_check")).toEqual(["criterion_id", "criterion_version", "path", "expect_kind", "expect_value", "created_at", "updated_at", "created_by"]);
    expect(columns("check_run")).toEqual(["run_id", "task_id", "attempt_id", "run_no", "command_id", "candidate", "simulated", "complete", "version_sources_json", "created_at", "updated_at", "created_by"]);
    expect(columns("check_result")).toEqual(["run_id", "criterion_id", "criterion_version", "criterion_text", "result", "reason", "evidence_id", "size_bytes", "sha256", "created_at", "updated_at", "created_by"]);
  });

  it("ожидание: вид из закрытого перечня; значение есть у всех видов, кроме exists; версия критерия — одна запись", () => {
    expect([tried(expectation("exists", "NULL")), tried(expectation("contains", "'x'", 2)), tried(expectation("sha256", "'ab'", 3))]).toEqual([true, true, true]);
    expect([
      tried(expectation("regex", "'x'", 4)), tried(expectation("exists", "'x'", 5)), tried(expectation("contains", "NULL", 6)),
      tried(expectation("exists", "NULL", 1)),
    ]).toEqual([false, false, false, false]);
  });

  it("запуск: номер в задаче единственен и не меньше 1; кандидат есть ровно у полного", () => {
    expect([tried(run("r1", 1, 1, "'files:a'")), tried(run("r2", 2, 0, "NULL"))]).toEqual([true, true]);
    expect([
      tried(run("r3", 1, 0, "NULL")), tried(run("r4", 0, 0, "NULL")), tried(run("r5", 5, 1, "NULL")), tried(run("r6", 6, 0, "'files:a'")),
      tried(run("r1", 7, 0, "NULL")),
    ]).toEqual([false, false, false, false, false]);
    expect(rows("check_run")).toHaveLength(2);
  });

  it("итог: один на критерий запуска, результат из закрытого перечня", () => {
    expect([tried(result("k1", "pass")), tried(result("k2", "blocked"))]).toEqual([true, true]);
    expect([tried(result("k1", "fail")), tried(result("k3", "not_run"))]).toEqual([false, false]);
  });

  it.each(["criterion_check", "check_run", "check_result"])("%s: строки только добавляются", (table) => {
    st.port.run(expectation("exists", "NULL"));
    st.port.run(run("r1", 1, 0, "NULL"));
    st.port.run(result("k1", "pass"));
    const stored = rows(table);
    expect([
      tried(`UPDATE ${table} SET created_by = 'u2'`), tried(`DELETE FROM ${table}`),
      tried(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`),
    ]).toEqual([false, false, false]);
    expect(rows(table)).toEqual(stored);
  });
});
