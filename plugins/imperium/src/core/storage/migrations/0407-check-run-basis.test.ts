// P7-06, пункт 7: миграция 0407 — ссылка подтверждения проверки и записи приёмки на запуск. Только добавление.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.ts";
import { MIGRATION_DEFS } from "./index.ts";
import { CHECK_RUN_BASIS_MIGRATION } from "./0407-check-run-basis.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";

const before = MIGRATION_DEFS.filter((def) => def.version < 13);
let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = (defs = [...before, CHECK_RUN_BASIS_MIGRATION]) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => 0 });
const tried = (sql: string): boolean => {
  try {
    st.port.run(sql);
    return true;
  } catch {
    return false;
  }
};
const basis = (kind: string, id: string, run = "r1", verb = "INSERT") =>
  `${verb} INTO check_run_basis (subject_kind, subject_id, run_id, run_no, created_at, updated_at, created_by) VALUES ('${kind}', '${id}', '${run}', 1, 1, 1, 'u1')`;

describe("0407", () => {
  it("логический номер 0407, версия 13 (после 0325), группа additive; в индексе — тринадцатой", () => {
    expect([CHECK_RUN_BASIS_MIGRATION.logical, CHECK_RUN_BASIS_MIGRATION.version, CHECK_RUN_BASIS_MIGRATION.group]).toEqual(["0407", 13, "additive"]);
    expect(MIGRATION_DEFS.slice(0, 13).at(-1)).toBe(CHECK_RUN_BASIS_MIGRATION);
  });

  it("на базе версии 12: прежние таблицы те же, ссылок нет, повторное открытие", () => {
    expect(migrate(before)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 12 } });
    expect(migrate()).toEqual({ ok: true, value: { status: "ready", schemaVersion: 13 } });
    expect(st.port.all("SELECT * FROM check_run_basis")).toEqual([]);
    expect(migrate()).toEqual({ ok: true, value: { status: "ready", schemaVersion: 13 } });
  });

  it("вид — review либо acceptance; ключ «вид, запись»; строки не правятся, не удаляются и не замещаются", () => {
    migrate();
    expect([tried(basis("review", "c1")), tried(basis("acceptance", "c1"))]).toEqual([true, true]);
    expect([tried(basis("check", "c2")), tried(basis("review", "c1")), tried(basis("review", "c1", "r2", "INSERT OR REPLACE"))]).toEqual([false, false, false]);
    expect([tried("UPDATE check_run_basis SET run_id = 'r9'"), tried("DELETE FROM check_run_basis")]).toEqual([false, false]);
    expect(st.port.all("SELECT subject_kind, run_id FROM check_run_basis ORDER BY subject_kind")).toEqual([{ subject_kind: "acceptance", run_id: "r1" }, { subject_kind: "review", run_id: "r1" }]);
  });
});
