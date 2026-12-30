// P3B-07: миграция 0097, хранение версий оценки и выбор текущей и исходной ревизии (ADR-0015 §2.1).
// Ожидания — литералы из карточки, ADR-0015 и data-schema (task_estimate), правила миграций — plans/README §2.4а.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations, type MigrationDef } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { TASK_ESTIMATE_MIGRATION } from "./migrations/0097-task-estimate.ts";
import { insertEstimate, lastEstimateRev, readEstimate, readEstimates, selectRevisions, type TaskEstimate } from "./task-estimates.ts";

// База до 0097 — четыре выпущенные миграции. Выбор по номеру: набор не зависит от того, добавил ли интегратор строку 0097.
const BEFORE = MIGRATION_DEFS.filter((d) => ["0001", "0101", "0010", "0301"].includes(d.logical));
const WITH = [...BEFORE, TASK_ESTIMATE_MIGRATION];

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = (defs: readonly MigrationDef[]) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => 0 });
type Value = string | number | null;
const attempt = (sql: string, params: Value[] = []): boolean => {
  try {
    st.port.run(sql, params);
    return true;
  } catch {
    return false;
  }
};

const ROW: Record<string, Value> = {
  task_id: "t", rev: 1, min_s: 60, likely_s: 120, max_s: 300, given_by_kind: "owner", given_by_actor: "owner", given_at: 5, received_at: 5,
  plan_rev: 0, attempt_id: null, work_type: null, stages_json: "[[\"author\",1]]", hard_bounds: 0, note: null, created_at: 5, updated_at: 5, created_by: "owner",
};
const insertRaw = (over: Record<string, Value> = {}, verb = "INSERT") => {
  const row = { ...ROW, ...over };
  const columns = Object.keys(row);
  return attempt(`${verb} INTO task_estimate (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row));
};
const count = () => st.port.get<{ n: number }>("SELECT count(*) n FROM task_estimate")!.n;

const estimate = (over: Partial<TaskEstimate> = {}): TaskEstimate => ({
  task_id: "t", rev: 1, min_s: 60, likely_s: 120, max_s: 300, given_by_kind: "owner", given_by_actor: "owner", given_at: 5, received_at: 5,
  plan_rev: 0, attempt_id: null, work_type: null, stages: [["author", 1]], hard_bounds: false, note: null, ...over,
});

describe("0097: определение и обновление базы", () => {
  it("логический номер 0097, версия 5 (после 0001, 0101, 0010, 0301), группа additive", () => {
    expect([TASK_ESTIMATE_MIGRATION.logical, TASK_ESTIMATE_MIGRATION.version, TASK_ESTIMATE_MIGRATION.group]).toEqual(["0097", 5, "additive"]);
  });

  it("на пустой базе открывается версией 5, повторный запуск ничего не меняет", () => {
    expect(migrate(WITH)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 5 } });
    expect(migrate(WITH)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 5 } });
  });

  it("база версии 4 с данными обновляется, прежние строки целы", () => {
    expect(migrate(BEFORE)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 4 } });
    st.port.run("INSERT INTO campaign (id, title, state, created_at, updated_at, created_by) VALUES ('c', 'Кампания', 'active', 1, 1, 'seed')");
    expect(migrate(WITH)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 5 } });
    expect(st.port.all("SELECT id, title FROM campaign")).toEqual([{ id: "c", title: "Кампания" }]);
    expect(count()).toBe(0);
  });
});

describe("0097: таблица task_estimate", () => {
  beforeEach(() => {
    expect(migrate(WITH).ok).toBe(true);
  });

  it("колонки по data-schema, колонки аудита последними", () => {
    const columns = st.port
      .all<{ name: string; type: string; notnull: number; pk: number }>("SELECT name, type, \"notnull\", pk FROM pragma_table_info('task_estimate')")
      .map((c) => `${c.name} ${c.type}${c.pk ? " pk" : ""}${c.notnull ? " !" : ""}`);
    expect(columns).toEqual([
      "task_id TEXT pk !", "rev INTEGER pk !", "min_s INTEGER !", "likely_s INTEGER !", "max_s INTEGER !", "given_by_kind TEXT !",
      "given_by_actor TEXT !", "given_at INTEGER !", "received_at INTEGER !", "plan_rev INTEGER !", "attempt_id TEXT", "work_type TEXT",
      "stages_json TEXT !", "hard_bounds INTEGER !", "note TEXT", "created_at INTEGER !", "updated_at INTEGER !", "created_by TEXT !",
    ]);
  });

  it.each(["task_id", "rev", "min_s", "likely_s", "max_s", "given_by_kind", "given_by_actor", "given_at", "received_at", "plan_rev",
    "stages_json", "hard_bounds", "created_at", "updated_at", "created_by"])("NULL в %s отклонён", (column) => {
    expect(insertRaw({ [column]: null })).toBe(false);
    expect(count()).toBe(0);
  });

  it.each<[string, Record<string, Value>]>([
    ["rev 0", { rev: 0 }], ["min 0", { min_s: 0 }], ["min больше likely", { min_s: 121 }], ["likely больше max", { likely_s: 301 }],
    ["max 31536001", { max_s: 31_536_001 }], ["чужой вид автора", { given_by_kind: "coordinator" }], ["hard_bounds 2", { hard_bounds: 2 }],
  ])("%s отклонено", (_name, over) => {
    expect(insertRaw(over)).toBe(false);
    expect(count()).toBe(0);
  });

  it("границы 1 и 31536000 допустимы", () => {
    expect(insertRaw({ min_s: 1, likely_s: 1, max_s: 31_536_000 })).toBe(true);
  });

  it("только добавление: изменение, удаление и замещение строки отклонены", () => {
    expect(insertRaw()).toBe(true);
    expect(attempt("UPDATE task_estimate SET likely_s = 200")).toBe(false);
    expect(attempt("DELETE FROM task_estimate")).toBe(false);
    expect(insertRaw({ likely_s: 200 }, "INSERT OR REPLACE")).toBe(false);
    expect(st.port.all("SELECT rev, likely_s FROM task_estimate")).toEqual([{ rev: 1, likely_s: 120 }]);
  });
});

describe("хранение версий", () => {
  beforeEach(() => {
    expect(migrate(WITH).ok).toBe(true);
  });
  const tx = () => st.port as never;

  it("без записей: последняя ревизия 0, чтение пусто", () => {
    expect(lastEstimateRev(st.port, "t")).toBe(0);
    expect(readEstimate(st.port, "t")).toBeUndefined();
    expect(readEstimates(st.port, "t")).toEqual([]);
  });

  it("версии читаются по rev и последняя без rev, чужие задачи не смешиваются", () => {
    insertEstimate(tx(), estimate());
    const second = estimate({
      rev: 2, likely_s: 200, given_by_kind: "executor", given_by_actor: "dev", attempt_id: "a", work_type: "bug",
      stages: [["review", 1], ["qa", 2]], hard_bounds: true, note: "уточнение", plan_rev: 3, given_at: 7, received_at: 8,
    });
    insertEstimate(tx(), second);
    insertEstimate(tx(), estimate({ task_id: "other", rev: 9 }));
    expect(lastEstimateRev(st.port, "t")).toBe(2);
    expect(readEstimate(st.port, "t")).toEqual(second);
    expect(readEstimate(st.port, "t", 1)).toEqual(estimate());
    expect(readEstimate(st.port, "t", 3)).toBeUndefined();
    expect(readEstimates(st.port, "t")).toEqual([estimate(), second]);
  });
});

describe("выбор текущей и исходной ревизии (ADR-0015 §2.1)", () => {
  const key = { plan_rev: 0, stages: [["author", 1]] as const };
  const at = (rev: number, time: number, over: Partial<TaskEstimate> = {}) => estimate({ rev, given_at: time, received_at: time, ...over });
  const start = (source_ts: number, received_ts = source_ts) => ({ source_ts, received_ts });

  it("первая до старта, вторая после → исходная 1, текущая 2", () => {
    expect(selectRevisions([at(1, 10), at(2, 30)], key, 100, start(20))).toEqual({ current_rev: 2, original_rev: 1 });
  });

  it("старт 1, регистрация 2, доставка старта 3 → исходной нет на срезах 2 и 3", () => {
    const rows = [at(1, 2)];
    expect(selectRevisions(rows, key, 2, start(1, 3))).toEqual({ current_rev: 1, original_rev: null });
    expect(selectRevisions(rows, key, 3, start(1, 3))).toEqual({ current_rev: 1, original_rev: null });
  });

  it("оценка в 0 становится исходной только после подтверждения старта", () => {
    expect(selectRevisions([at(1, 0)], key, 2, start(1, 3))).toEqual({ current_rev: 1, original_rev: null });
    expect(selectRevisions([at(1, 0)], key, 3, start(1, 3))).toEqual({ current_rev: 1, original_rev: 1 });
  });

  it("равенство любого из времён исключает, без старта исходной нет", () => {
    expect(selectRevisions([at(1, 5)], key, 9, start(5))).toEqual({ current_rev: 1, original_rev: null });
    expect(selectRevisions([estimate({ given_at: 4, received_at: 5 })], key, 9, start(5))).toEqual({ current_rev: 1, original_rev: null });
    expect(selectRevisions([estimate({ given_at: 5, received_at: 4 })], key, 9, start(5))).toEqual({ current_rev: 1, original_rev: null });
    expect(selectRevisions([at(1, 5)], key, 9)).toEqual({ current_rev: 1, original_rev: null });
  });

  it("регистрация не раньше позиции старта в журнале исключает, даже если по времени раньше его источника", () => {
    expect(selectRevisions([at(1, 6)], key, 20, start(10, 6))).toEqual({ current_rev: 1, original_rev: null });
    expect(selectRevisions([at(1, 5)], key, 20, start(10, 6))).toEqual({ current_rev: 1, original_rev: 1 });
  });

  it("регистрация не раньше времени старта исключает, даже если в журнале она раньше старта", () => {
    expect(selectRevisions([estimate({ given_at: 4, received_at: 7 })], key, 20, start(5, 10))).toEqual({ current_rev: 1, original_rev: null });
  });

  it("поздняя по времени регистрации запись не становится исходной, даже если возникла раньше", () => {
    expect(selectRevisions([at(1, 1), estimate({ rev: 2, given_at: 2, received_at: 8 })], key, 9, start(5))).toEqual({ current_rev: 2, original_rev: 1 });
  });

  it("срез не видит будущих записей", () => {
    expect(selectRevisions([at(1, 1), at(2, 8)], key, 7)).toEqual({ current_rev: 1, original_rev: null });
    expect(selectRevisions([estimate({ given_at: 8, received_at: 1 })], key, 7)).toEqual({ current_rev: null, original_rev: null });
  });

  it("rev=1 автора, rev=2 ревью, rev=3 автора → действуют 3 и 2; новая plan_rev пуста", () => {
    const rows = [at(1, 1), at(2, 2, { stages: [["review", 1]] }), at(3, 3)];
    expect(selectRevisions(rows, key, 9).current_rev).toBe(3);
    expect(selectRevisions(rows, { plan_rev: 0, stages: [["review", 1]] }, 9).current_rev).toBe(2);
    expect(selectRevisions(rows, { plan_rev: 1, stages: [["author", 1]] }, 9)).toEqual({ current_rev: null, original_rev: null });
  });

  it("список стадий упорядоченный, раунд различает ключи", () => {
    const rows = [at(1, 1, { stages: [["author", 1], ["review", 1]] }), at(2, 2, { stages: [["rework", 2]] })];
    expect(selectRevisions(rows, { plan_rev: 0, stages: [["review", 1], ["author", 1]] }, 9).current_rev).toBeNull();
    expect(selectRevisions(rows, { plan_rev: 0, stages: [["rework", 1]] }, 9).current_rev).toBeNull();
    expect(selectRevisions(rows, { plan_rev: 0, stages: [["author", 1], ["review", 1]] }, 9).current_rev).toBe(1);
  });
});
