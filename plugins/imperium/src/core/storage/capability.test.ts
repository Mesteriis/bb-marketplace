// P3A-09: таблица adapter_capability (миграция 0010, версия 3) и порт записи recordCapability/listCapability.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CAPABILITY_DETAIL_CODES, type CapabilityRow } from "../ports/index.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { INITIAL_MIGRATION } from "./migrations/0001-initial.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { listCapability, recordCapability } from "./capability.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { SqlConstraintError } from "./sql-port.ts";

// Тесты 0010 не зависят от последней версии (P3A-04g): префикс из трёх миграций (0001, 0101, 0010), число 3 зафиксировано здесь.
const RELEASED_DEFS = MIGRATION_DEFS.slice(0, 3);

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: RELEASED_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

const row = (over: Partial<CapabilityRow> = {}): CapabilityRow => ({
  nodeId: "n1", surface: "B5/thread.created", available: true, detail: "host_rejected", probedAt: 100, sdkVersion: "0.6.255", ...over,
});
const count = () => st.port.get("SELECT COUNT(*) AS n FROM adapter_capability");

describe("миграция 0010", () => {
  it("(1) на пустой базе применяется как третий выпуск: версия 3, колонки и ключ — литералы", () => {
    expect(RELEASED_DEFS.map((d) => [d.logical, d.version, d.group])).toEqual([["0001", 1, "additive"], ["0101", 2, "additive"], ["0010", 3, "additive"]]);
    expect(st.port.get("SELECT value FROM meta WHERE key = 'schema_version'")).toEqual({ value: "3" });
    const cols = st.port.all<{ name: string; type: string; notnull: number; pk: number }>("SELECT name, type, \"notnull\", pk FROM pragma_table_info('adapter_capability') ORDER BY cid");
    expect(cols).toEqual([
      { name: "node_id", type: "TEXT", notnull: 1, pk: 1 },
      { name: "surface", type: "TEXT", notnull: 1, pk: 2 },
      { name: "available", type: "INTEGER", notnull: 0, pk: 0 },
      { name: "detail", type: "TEXT", notnull: 1, pk: 0 },
      { name: "probed_at", type: "INTEGER", notnull: 1, pk: 0 },
      { name: "sdk_version", type: "TEXT", notnull: 0, pk: 0 },
    ]);
  });

  it("(8) DDL: detail NOT NULL с CHECK на восемь кодов, CHECK длины node_id и surface (data-schema §7)", () => {
    const ddl = st.port.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'adapter_capability'")?.sql ?? "";
    expect(ddl).toContain("detail TEXT NOT NULL CHECK (detail IN ('found','found_partial','absent','accepted','host_rejected','probe_failed','not_probed','client_reported'))");
    expect(ddl).toContain("CHECK (length(node_id) > 0)");
    expect(ddl).toContain("CHECK (length(surface) > 0)");
  });

  it("0010 применяется и поверх базы версии 2 (хвост из 2 операторов)", () => {
    const s2 = createTestStorage();
    try {
      expect(runMigrations({ holdBreaking: false, port: s2.port, host: s2.host, defs: RELEASED_DEFS.slice(0, 2), now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
      expect(runMigrations({ holdBreaking: false, port: s2.port, host: s2.host, defs: RELEASED_DEFS, now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 3 } });
      expect(s2.host.appliedCount()).toBe(90);
    } finally {
      s2.close();
    }
  });
});

describe("recordCapability", () => {
  it("(2) повтор по (узел, поверхность) → одна строка, второе значение перезаписывает", () => {
    expect(uow.run((tx) => recordCapability(tx, row({ available: true, detail: "host_rejected", probedAt: 100 })))).toEqual({ ok: true, value: undefined });
    expect(uow.run((tx) => recordCapability(tx, row({ available: false, detail: "absent", probedAt: 200, sdkVersion: null })))).toEqual({ ok: true, value: undefined });
    expect(count()).toEqual({ n: 1 });
    expect(st.port.get("SELECT node_id, surface, available, detail, probed_at, sdk_version FROM adapter_capability")).toEqual({
      node_id: "n1", surface: "B5/thread.created", available: 0, detail: "absent", probed_at: 200, sdk_version: null,
    });
  });

  it("true → 1, false → 0, null → NULL; другая поверхность и другой узел — отдельные строки", () => {
    uow.run((tx) => recordCapability(tx, row({ surface: "B1", available: true, detail: "found" })));
    uow.run((tx) => recordCapability(tx, row({ surface: "B10", available: null, detail: "not_probed" })));
    uow.run((tx) => recordCapability(tx, row({ nodeId: "n2", surface: "B1", available: false, detail: "absent" })));
    expect(st.port.all("SELECT node_id, surface, available FROM adapter_capability ORDER BY node_id, surface")).toEqual([
      { node_id: "n1", surface: "B1", available: 1 },
      { node_id: "n1", surface: "B10", available: null },
      { node_id: "n2", surface: "B1", available: 0 },
    ]);
  });

  it("(3) CHECK таблицы: available = 2 отказ на уровне схемы, NULL допустим", () => {
    const insert = (available: number | null) =>
      st.port.run("INSERT INTO adapter_capability (node_id, surface, available, detail, probed_at, sdk_version) VALUES ('n1','B1',?,'not_probed',1,NULL)", [available]);
    expect(() => insert(2)).toThrow(SqlConstraintError);
    expect(() => insert(null)).not.toThrow();
    expect(count()).toEqual({ n: 1 });
  });

  it("CHECK таблицы: пустой node_id или surface отказ на уровне схемы (QA N2)", () => {
    const insert = (node: string, surface: string) =>
      st.port.run("INSERT INTO adapter_capability (node_id, surface, available, detail, probed_at, sdk_version) VALUES (?,?,NULL,'not_probed',1,NULL)", [node, surface]);
    expect(() => insert("", "B1")).toThrow(SqlConstraintError);
    expect(() => insert("n1", "")).toThrow(SqlConstraintError);
    expect(count()).toEqual({ n: 0 });
  });

  it("(4) поверхность вне схемы CapabilityRowSchema отвергается, строки нет", () => {
    for (const surface of ["X9", "B5/", "B5/nope", "B99", "b1", "B5/событие /x"]) {
      expect(uow.run((tx) => recordCapability(tx, row({ surface, detail: "absent" })))).toMatchObject({ ok: false, error: { code: "invalid_argument", reason: "capability_row_invalid" } });
    }
    expect(count()).toEqual({ n: 0 });
  });

  it("(4а) событие B5/<имя> и обычные поверхности B1…B22, U1…U6, U1a принимаются", () => {
    for (const surface of ["B1", "B22", "U1", "U6", "U1a", "B5/thread.created", "B5/message.queued"]) {
      expect(uow.run((tx) => recordCapability(tx, row({ surface })))).toEqual({ ok: true, value: undefined });
    }
    expect(count()).toEqual({ n: 7 });
    expect(uow.run((tx) => recordCapability(tx, row({ surface: "B5/message.sent" })))).toMatchObject({ ok: false, error: { reason: "capability_row_invalid" } });
  });

  it("(5) detail вне закрытого перечня или длиннее 64 символов → invalid_argument, текст хоста не записан", () => {
    const hostText = "Host said: token=abc123";
    for (const detail of [hostText, "x".repeat(65), "a".repeat(64), "", "HOST_REJECTED", "host_rejected "]) {
      expect(uow.run((tx) => recordCapability(tx, row({ detail: detail as CapabilityRow["detail"] })))).toMatchObject({ ok: false, error: { code: "invalid_argument", reason: "capability_detail_invalid" } });
    }
    expect(count()).toEqual({ n: 0 });
    expect(JSON.stringify(st.port.all("SELECT * FROM adapter_capability"))).not.toContain("abc123");
  });

  it("закрытый перечень кодов — литерал, каждый код принимается", () => {
    expect([...CAPABILITY_DETAIL_CODES]).toEqual(["found", "found_partial", "absent", "accepted", "host_rejected", "probe_failed", "not_probed", "client_reported"]);
    for (const detail of CAPABILITY_DETAIL_CODES) {
      expect(uow.run((tx) => recordCapability(tx, row({ detail: detail as CapabilityRow["detail"] })))).toEqual({ ok: true, value: undefined });
    }
  });

  it("неверные probedAt/nodeId/sdkVersion отвергаются; отказ откатывает единицу целиком", () => {
    expect(uow.run((tx) => recordCapability(tx, row({ probedAt: -1 })))).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(uow.run((tx) => recordCapability(tx, row({ nodeId: "" })))).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(uow.run((tx) => recordCapability(tx, row({ sdkVersion: "" })))).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    const mixed = uow.run((tx) => {
      recordCapability(tx, row({ surface: "B1", detail: "found" }));
      recordCapability(tx, row({ surface: "B2", detail: "сырой текст хоста" as CapabilityRow["detail"] }));
    });
    expect(mixed).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(count()).toEqual({ n: 0 });
  });

  it("в безопасном режиме запись отказывает safe_mode", () => {
    const blocked = createUnitOfWork(st.port, () => "backup_required");
    expect(blocked.run((tx) => recordCapability(tx, row()))).toMatchObject({ ok: false, error: { code: "safe_mode" } });
    expect(count()).toEqual({ n: 0 });
  });
});

describe("listCapability", () => {
  it("возвращает строки узла по поверхности, типы как у CapabilityRow; чужой узел и пустая база — пусто", () => {
    expect(uow.read((rd) => listCapability(rd, "n1"))).toEqual({ rows: [], invalid: 0 });
    uow.run((tx) => recordCapability(tx, row({ surface: "B2", available: false, detail: "absent", sdkVersion: null, probedAt: 7 })));
    uow.run((tx) => recordCapability(tx, row({ surface: "B1", available: true, detail: "found", probedAt: 5 })));
    uow.run((tx) => recordCapability(tx, row({ surface: "B10", available: null, detail: "not_probed", probedAt: 6 })));
    uow.run((tx) => recordCapability(tx, row({ nodeId: "n2", surface: "B1", detail: "found" })));
    expect(uow.read((rd) => listCapability(rd, "n1"))).toEqual({
      rows: [
        { nodeId: "n1", surface: "B1", available: true, detail: "found", probedAt: 5, sdkVersion: "0.6.255" },
        { nodeId: "n1", surface: "B10", available: null, detail: "not_probed", probedAt: 6, sdkVersion: "0.6.255" },
        { nodeId: "n1", surface: "B2", available: false, detail: "absent", probedAt: 7, sdkVersion: null },
      ],
      invalid: 0,
    });
  });

  it("(6) available = NULL с detail = not_probed пишется и читается как есть; NULL и вне перечня в detail — отказ CHECK, ничего не выводится", () => {
    expect(uow.run((tx) => recordCapability(tx, row({ surface: "U1", available: null, detail: "not_probed", sdkVersion: null })))).toEqual({ ok: true, value: undefined });
    expect(uow.read((rd) => listCapability(rd, "n1"))).toEqual({
      rows: [{ nodeId: "n1", surface: "U1", available: null, detail: "not_probed", probedAt: 100, sdkVersion: null }],
      invalid: 0,
    });
    const insert = (detail: string | null) =>
      st.port.run("INSERT INTO adapter_capability (node_id, surface, available, detail, probed_at, sdk_version) VALUES ('n1','B2',1,?,1,NULL)", [detail]);
    expect(() => insert(null)).toThrow(SqlConstraintError);
    expect(() => insert("Host said: secret")).toThrow(SqlConstraintError);
    expect(() => insert("FOUND")).toThrow(SqlConstraintError);
    expect(() => insert("found")).not.toThrow();
  });

  it("(7) недопустимая строка пропускается и считается, исключения нет", () => {
    const raw = (surface: string, detail: string) =>
      st.port.run("INSERT INTO adapter_capability (node_id, surface, available, detail, probed_at, sdk_version) VALUES ('n1',?,1,?,1,NULL)", [surface, detail]);
    raw("B1", "found");
    raw("X9", "found");
    raw("B5/old.event", "accepted");
    raw("B2", "absent");
    const out = uow.read((rd) => listCapability(rd, "n1"));
    expect(out.rows.map((r) => r.surface)).toEqual(["B1", "B2"]);
    expect(out.invalid).toBe(2);
  });
});

describe("база версии 1 без 0010", () => {
  it("таблицы нет до применения миграции (контроль, что тест таблицы не проходит сам)", () => {
    const s1 = createTestStorage();
    try {
      runMigrations({ holdBreaking: false, port: s1.port, host: s1.host, defs: [INITIAL_MIGRATION], now: () => 0 });
      expect(s1.port.get("SELECT 1 AS present FROM sqlite_master WHERE name = 'adapter_capability'")).toBeUndefined();
    } finally {
      s1.close();
    }
  });
});
