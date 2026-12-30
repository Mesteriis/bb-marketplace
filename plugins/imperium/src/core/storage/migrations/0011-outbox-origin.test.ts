// P3D-05c, проверка (2): таблица происхождения намерений. Отказ ограничения измеряется по приращению строк: +0.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../migrate.ts";
import { OUTBOX_ORIGIN_MIGRATION } from "./0011-outbox-origin.ts";
import { MIGRATION_DEFS } from "./index.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

const COLUMNS = ["outbox_id", "origin_kind", "subject_kind", "subject_id", "command_id", "parent_outbox_id", "step", "node_id", "created_at", "updated_at", "created_by"] as const;
const BASE = { outbox_id: "o1", node_id: "n1", created_at: 1, updated_at: 1, created_by: "x" };
const COMMAND = { origin_kind: "command", subject_kind: "agent", subject_id: "attempt:at1", command_id: "c1" };
const DERIVED = { origin_kind: "derived", parent_outbox_id: "o0" };
const INTERNAL = { origin_kind: "internal", step: "spawn" };

const put = (over: Record<string, unknown>): boolean => {
  const row: Record<string, unknown> = { ...BASE, ...over };
  try {
    st.port.run(`INSERT INTO outbox_origin (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`, COLUMNS.map((c) => (row[c] ?? null) as string | number | null));
    return true;
  } catch {
    return false;
  }
};
const rows = () => st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox_origin")!.n;

describe("0011: определение и регистрация", () => {
  it("логический номер 0011, версия 8, additive, в индексе миграций — восьмой", () => {
    expect([OUTBOX_ORIGIN_MIGRATION.logical, OUTBOX_ORIGIN_MIGRATION.version, OUTBOX_ORIGIN_MIGRATION.group]).toEqual(["0011", 8, "additive"]);
    expect(MIGRATION_DEFS[7]).toBe(OUTBOX_ORIGIN_MIGRATION);
  });
});

describe("0011: ограничения", () => {
  it.each([["command", COMMAND], ["derived", DERIVED], ["internal", INTERNAL]])("верная строка %s принимается", (_name, row) => {
    expect([put(row), rows()]).toEqual([true, 1]);
  });

  it.each([
    ["command без субъекта (вид)", { ...COMMAND, subject_kind: null }],
    ["command без субъекта (идентификатор)", { ...COMMAND, subject_id: null }],
    ["command без команды", { ...COMMAND, command_id: null }],
    ["command с пустым субъектом", { ...COMMAND, subject_id: "" }],
    ["command с родителем", { ...COMMAND, parent_outbox_id: "o0" }],
    ["command с шагом", { ...COMMAND, step: "spawn" }],
    ["derived без родителя", { ...DERIVED, parent_outbox_id: null }],
    ["derived с субъектом", { ...DERIVED, subject_id: "a" }],
    ["internal без шага", { ...INTERNAL, step: null }],
    ["internal с пустым шагом", { ...INTERNAL, step: "" }],
    ["internal с командой", { ...INTERNAL, command_id: "c1" }],
    ["незнакомый вид", { ...INTERNAL, origin_kind: "other" }],
    ["без узла", { ...INTERNAL, node_id: null }],
    ["пустой узел", { ...INTERNAL, node_id: "" }],
    ["без outbox_id", { ...INTERNAL, outbox_id: null }],
  ])("%s → отказ, строк +0", (_name, row) => {
    expect([put(row), rows()]).toEqual([false, 0]);
  });

  it("повтор outbox_id → отказ, строк +0", () => {
    expect(put(INTERNAL)).toBe(true);
    expect([put(COMMAND), rows()]).toEqual([false, 1]);
  });
});
