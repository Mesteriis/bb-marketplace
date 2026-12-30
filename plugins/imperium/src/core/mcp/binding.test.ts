// P6A-05, проверка (1): идентификатор инструмента `<binding_key>__<имя>`. Ожидания — литералы карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildToolId, parseToolId } from "./binding.ts";
import { expectLinearGrowth, filled } from "../../../tests/support/p7-growth.ts";

const A1 = "01JFZ0000000000000000000A1";
const A2 = "01JFZ0000000000000000000A2";
const NAME_36 = "abcdefghijklmnopqrstuvwxyz0123456789";
const NO_LIMIT = Number.MAX_SAFE_INTEGER;

const code = (r: { ok: boolean; error?: { code: string } }): string | undefined => (r.ok ? undefined : r.error?.code);
const value = (r: { ok: boolean; value?: unknown }): unknown => (r.ok ? r.value : undefined);

describe("mcp: идентификатор инструмента (binding.ts)", () => {
  it("две привязки с инструментом search дают два разных идентификатора", () => {
    expect(value(buildToolId(A1, "search", { limit: 64, nameAllowed: null }))).toBe("01JFZ0000000000000000000A1__search");
    expect(value(buildToolId(A2, "search", { limit: 64, nameAllowed: null }))).toBe("01JFZ0000000000000000000A2__search");
  });

  it("имя b__c сохраняется полностью, разбор возвращает привязку и имя b__c", () => {
    expect(value(buildToolId(A1, "b__c", { limit: 64, nameAllowed: null }))).toBe("01JFZ0000000000000000000A1__b__c");
    expect(value(parseToolId("01JFZ0000000000000000000A1__b__c"))).toEqual({ bindingKey: A1, toolName: "b__c" });
  });

  it("привязка строчными знаками, из 25 знаков, с первым знаком 8, пустое имя — tool_id_invalid", () => {
    expect(code(buildToolId(A1.toLowerCase(), "search", { limit: 64, nameAllowed: null }))).toBe("tool_id_invalid");
    expect(code(buildToolId(A1.slice(0, 25), "search", { limit: 64, nameAllowed: null }))).toBe("tool_id_invalid");
    expect(code(buildToolId(`8${A1.slice(1)}`, "search", { limit: 64, nameAllowed: null }))).toBe("tool_id_invalid");
    expect(code(buildToolId(A1, "", { limit: 64, nameAllowed: null }))).toBe("tool_id_invalid");
  });

  it("предел 64: имя из 36 знаков — идентификатор из 64 знаков принят", () => {
    const id = value(buildToolId(A1, NAME_36, { limit: 64, nameAllowed: null })) as string;
    expect(id).toBe(`01JFZ0000000000000000000A1__${NAME_36}`);
    expect(id.length).toBe(64);
  });

  it("предел 64: имя из 37 знаков — tool_id_too_long, результат не усечён", () => {
    const r = buildToolId(A1, `${NAME_36}x`, { limit: 64, nameAllowed: null });
    expect(code(r)).toBe("tool_id_too_long");
    expect(r.ok).toBe(false);
    expect(value(r)).toBeUndefined();
  });

  it("предел null — tool_id_limit_unknown", () => {
    expect(code(buildToolId(A1, "search", { limit: null, nameAllowed: null }))).toBe("tool_id_limit_unknown");
  });

  it("набор знаков имени, переданный транспортом, отсекает несовместимое имя: tool_id_invalid", () => {
    const ascii = (name: string) => /^[\x21-\x7e]+$/.test(name);
    expect(code(buildToolId(A1, "поиск", { limit: 64, nameAllowed: ascii }))).toBe("tool_id_invalid");
    expect(value(buildToolId(A1, "search", { limit: 64, nameAllowed: ascii }))).toBe("01JFZ0000000000000000000A1__search");
  });

  it("разбор: одиночное подчёркивание, пустое имя, короткая строка, первый знак 8 — tool_id_invalid", () => {
    expect(code(parseToolId("01JFZ0000000000000000000A1_search"))).toBe("tool_id_invalid");
    expect(code(parseToolId("01JFZ0000000000000000000A1__"))).toBe("tool_id_invalid");
    expect(code(parseToolId("short"))).toBe("tool_id_invalid");
    expect(code(parseToolId(`8${A1.slice(1)}__search`))).toBe("tool_id_invalid");
  });
});

describe("mcp: рост времени разбора и сборки идентификатора (README §2.5б)", () => {
  it("сборка растёт линейно по длине имени", () => {
    expectLinearGrowth((size) => {
      const name = filled("n", size);
      return () => buildToolId(A1, name, { limit: NO_LIMIT, nameAllowed: null });
    });
  });

  it("разбор растёт линейно по числу разделителей в имени", () => {
    expectLinearGrowth((size) => {
      const id = `${A1}__${filled("a__", size)}`;
      return () => parseToolId(id);
    });
  });
});

// T1336-r1 (6а): запись привязки — только командой; без признака строк 0 и событий 0.
import { writeBinding, type BindingRow } from "./binding.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { TOOL_GRANT_STALE_MIGRATION } from "../storage/migrations/0321-tool-grant-stale.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";

// Выпущенные миграции до 0321. Выбор по номеру: набор не зависит от того, добавил ли интегратор строку 0321.
const BEFORE_0321 = MIGRATION_DEFS.filter((d) => ["0001", "0101", "0010", "0301", "0097", "0402"].includes(d.logical));

describe("T1336-r1: запись привязки (6а)", () => {
  let st: TestStorage;
  beforeEach(() => {
    st = createTestStorage();
    const r = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [...BEFORE_0321, TOOL_GRANT_STALE_MIGRATION], now: () => 0 });
    if (!r.ok) throw new Error("migration fixture failed");
  });
  afterEach(() => st.close());
  const row: BindingRow = { id: A1, connection_id: "conn-1", node_id: "node-1", availability: "ok" };
  const dbStore = { insert: (r: BindingRow) => void st.port.run("INSERT INTO mcp_binding (id, connection_id, node_id, availability, rev, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 1, 0, 0, 'owner')", [r.id, r.connection_id, r.node_id, r.availability]) };
  const n = (sql: string) => st.port.get<{ n: number }>(sql)?.n ?? 0;

  it("без признака команды — mcp_write_requires_command, строк 0, событий 0", () => {
    const r = writeBinding(row, dbStore, { journal: "direct" });
    expect(r).toMatchObject({ ok: false, error: { code: "mcp_write_requires_command" } });
    expect(n("SELECT COUNT(*) AS n FROM mcp_binding")).toBe(0);
    expect(n("SELECT COUNT(*) AS n FROM event")).toBe(0);
  });

  it("с признаком команды — строка есть, событий от функции 0", () => {
    expect(writeBinding(row, dbStore, { journal: "command" }).ok).toBe(true);
    expect(n("SELECT COUNT(*) AS n FROM mcp_binding")).toBe(1);
    expect(n("SELECT COUNT(*) AS n FROM event")).toBe(0);
  });

  it("неизвестная доступность — binding_invalid, строк 0", () => {
    const r = writeBinding({ ...row, availability: "maybe" as never }, dbStore, { journal: "command" });
    expect(r).toMatchObject({ ok: false, error: { code: "binding_invalid" } });
    expect(n("SELECT COUNT(*) AS n FROM mcp_binding")).toBe(0);
  });
});

describe("T1386: обязательные поля привязки", () => {
  const good = { id: "b1", connection_id: "c1", node_id: "n1", availability: "ok" };
  const write = (value: unknown) => {
    const rows: unknown[] = [];
    const result = writeBinding(value as BindingRow, { insert: (r) => void rows.push(r) }, { journal: "command" });
    return { code: result.ok ? undefined : result.error.code, rows: rows.length };
  };
  it.each([
    ["без id", { ...good, id: undefined }], ["пустой connection_id", { ...good, connection_id: "" }],
    ["node_id из пробелов", { ...good, node_id: " " }], ["строка null", null], ["строки нет", undefined],
  ])("%s — binding_invalid, строк 0", (_name, value) => {
    expect(write(value)).toEqual({ code: "binding_invalid", rows: 0 });
  });
  it("годная строка — принято", () => expect(write(good)).toEqual({ code: undefined, rows: 1 }));
});

describe("T1386-r1: неизвестный предел длины не значит «без предела»", () => {
  const build = (limit: unknown) => buildToolId("01JFZ0000000000000000000A1", "n".repeat(500), { limit: limit as number, nameAllowed: null });
  it.each([["null", null], ["undefined", undefined], ["NaN", Number.NaN], ["Infinity", Number.POSITIVE_INFINITY], ["строка", "64"]])(
    "%s — tool_id_limit_unknown", (_name, limit) => {
      expect(build(limit)).toMatchObject({ ok: false, error: { code: "tool_id_limit_unknown" } });
    });
});
