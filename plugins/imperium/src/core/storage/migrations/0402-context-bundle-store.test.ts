// P7-01b: миграция 0402 — новая таблица пунктов пакета `context_bundle_entry`. Ожидания — литералы из карточки.
// Перечни значений переписаны вручную: модуль storage не импортирует context; сверку с константами делает store.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations, type MigrationDef } from "../migrate.ts";
import { SqlConstraintError } from "../sql-port.ts";
import { CONTEXT_BUNDLE_STORE_MIGRATION } from "./0402-context-bundle-store.ts";
import { MIGRATION_DEFS } from "./index.ts";

// Выпущенные миграции до 0402. Выбор по номеру: набор не зависит от того, добавил ли интегратор строку 0402.
const BEFORE = MIGRATION_DEFS.filter((d) => ["0001", "0101", "0010", "0301", "0097"].includes(d.logical));
const WITH = [...BEFORE, CONTEXT_BUNDLE_STORE_MIGRATION];

type Value = string | number | null;

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = (defs: readonly MigrationDef[]) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => 0 });

const insert = (table: string, row: Record<string, Value>) => {
  const columns = Object.keys(row).map((c) => `"${c}"`).join(", ");
  const marks = Object.keys(row).map(() => "?").join(", ");
  st.port.run(`INSERT INTO ${table} (${columns}) VALUES (${marks})`, Object.values(row));
};

const ENTRY: Record<string, Value> = {
  id: "e1", bundle_id: "b", source_id: "s1", kind: "doc", category: "task", source_uri: "imperium://doc/s1", version: "1",
  commit: null, hash: null, revision: null, scope: "p1", author: "u1", access: "project", size_bytes: 10,
  knowledge_status: null, summarizes: null, included: "inline", created_at: 1, updated_at: 1, created_by: "u1",
};

const entries = () => st.port.get<{ n: number }>("SELECT count(*) n FROM context_bundle_entry")!.n;

/** Итог вставки и приращение строк: отказ обязан быть ограничением схемы с приращением 0 (README §2.4а). */
function attempt(over: Record<string, Value>): [string, number] {
  const before = entries();
  try {
    insert("context_bundle_entry", { ...ENTRY, ...over });
  } catch (error) {
    return [error instanceof SqlConstraintError ? "constraint_violation" : String(error), entries() - before];
  }
  return ["accepted", entries() - before];
}

const ACCEPTED: [string, number] = ["accepted", 1];
const REFUSED: [string, number] = ["constraint_violation", 0];

describe("0402: определение и обновление базы", () => {
  it("логический номер 0402, версия 6 (после пяти выпущенных), группа additive", () => {
    const m = CONTEXT_BUNDLE_STORE_MIGRATION;
    expect([m.logical, m.version, m.group]).toEqual(["0402", 6, "additive"]);
  });

  it("на пустой базе открывается версией 6, повторный запуск ничего не меняет", () => {
    expect(migrate(WITH)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 6 } });
    expect(migrate(WITH)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 6 } });
  });

  it("прежние таблицы пакета не тронуты: колонки и строки до и после совпадают", () => {
    expect(migrate(BEFORE)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 5 } });
    insert("context_bundle", { id: "old-b", task_id: "t", contract_rev_id: "cr", state: "current", created_at: 1, updated_at: 1, created_by: "seed" });
    insert("context_bundle_item", { id: "old-i", bundle_id: "old-b", kind: "doc", included: "by_ref", created_at: 1, updated_at: 1, created_by: "seed" });
    const snapshot = () => ["context_bundle", "context_bundle_item"].map((table) => ({
      columns: st.port.all(`PRAGMA table_info(${table})`),
      rows: st.port.all(`SELECT * FROM ${table}`),
    }));
    const before = snapshot();
    expect(before.map((t) => [t.columns.length, t.rows.length])).toEqual([[11, 1], [14, 1]]);
    expect(migrate(WITH)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 6 } });
    expect(snapshot()).toEqual(before);
  });
});

describe("0402: схема context_bundle_entry", () => {
  beforeEach(() => {
    migrate(WITH);
  });

  it("колонки, их тип и обязательность — перечень из карточки; аудит последним", () => {
    const columns = st.port.all<{ name: string; type: string; notnull: number; pk: number }>("PRAGMA table_info(context_bundle_entry)");
    expect(columns.map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
      ["id", "TEXT", 1, 1],
      ["bundle_id", "TEXT", 1, 0],
      ["source_id", "TEXT", 1, 0],
      ["kind", "TEXT", 1, 0],
      ["category", "TEXT", 1, 0],
      ["source_uri", "TEXT", 1, 0],
      ["version", "TEXT", 0, 0],
      ["commit", "TEXT", 0, 0],
      ["hash", "TEXT", 0, 0],
      ["revision", "INTEGER", 0, 0],
      ["scope", "TEXT", 1, 0],
      ["author", "TEXT", 1, 0],
      ["access", "TEXT", 1, 0],
      ["size_bytes", "INTEGER", 1, 0],
      ["knowledge_status", "TEXT", 0, 0],
      ["summarizes", "TEXT", 0, 0],
      ["included", "TEXT", 1, 0],
      ["created_at", "INTEGER", 1, 0],
      ["updated_at", "INTEGER", 1, 0],
      ["created_by", "TEXT", 1, 0],
    ]);
  });

  it("каждый вид, категория, статус знания и способ включения из перечня принимаются", () => {
    const kinds = ["brief", "requirement", "contract", "decision", "artifact", "file", "doc"];
    for (const kind of kinds) expect(attempt({ id: `k-${kind}`, source_id: `k-${kind}`, kind })).toEqual(ACCEPTED);
    for (const category of ["rules", "knowledge", "profile", "task"]) expect(attempt({ id: `c-${category}`, source_id: `c-${category}`, category })).toEqual(ACCEPTED);
    for (const status of ["proposed", "verified", "stale", "revoked"]) expect(attempt({ id: `n-${status}`, source_id: `n-${status}`, knowledge_status: status })).toEqual(ACCEPTED);
    expect(attempt({ id: "i-ref", source_id: "i-ref", included: "by_ref" })).toEqual(ACCEPTED);
  });

  it("summarizes заполнена тогда и только тогда, когда kind='summary'", () => {
    expect(attempt({ kind: "summary", summarizes: "b1" })).toEqual(ACCEPTED);
    expect(attempt({ id: "e2", source_id: "s2", kind: "summary", summarizes: null })).toEqual(REFUSED);
    expect(attempt({ id: "e3", source_id: "s3", kind: "doc", summarizes: "b1" })).toEqual(REFUSED);
  });

  it.each([
    ["kind", "transcript"],
    ["category", "other"],
    ["knowledge_status", "draft"],
    ["included", "copy"],
    ["revision", 0],
    ["revision", 1.5],
    ["revision", "x"],
    ["size_bytes", -1],
    ["size_bytes", 1.5],
    ["size_bytes", "x"],
  ] as const)("%s = %j отвергается", (column, value) => {
    expect(attempt({ [column]: value })).toEqual(REFUSED);
  });

  it("revision пуста при size_bytes = 0 — принята; revision = 1 — принята", () => {
    expect(attempt({ revision: null, size_bytes: 0 })).toEqual(ACCEPTED);
    expect(attempt({ id: "e2", source_id: "s2", revision: 1 })).toEqual(ACCEPTED);
  });

  it("пара (bundle_id, source_id) уникальна; тот же источник в другом пакете допустим", () => {
    expect(attempt({})).toEqual(ACCEPTED);
    expect(attempt({ id: "e2" })).toEqual(REFUSED);
    expect(attempt({ id: "e3", bundle_id: "b2" })).toEqual(ACCEPTED);
  });

  it("повтор id отвергается", () => {
    expect(attempt({})).toEqual(ACCEPTED);
    expect(attempt({ source_id: "s2" })).toEqual(REFUSED);
  });

  it.each([
    "id", "bundle_id", "source_id", "kind", "category", "source_uri", "scope", "author", "access", "size_bytes", "included",
    "created_at", "updated_at", "created_by",
  ])("NULL в %s отвергается", (column) => {
    expect(attempt({ [column]: null })).toEqual(REFUSED);
  });
});
