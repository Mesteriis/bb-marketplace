// P6A-05, проверка (3) и негативные: таблица решения по праву. Вход и исход — литералы карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideGrant, type GrantRow, type GrantRequest } from "./grant.ts";
import { buildSnapshot, type BindingSnapshot } from "./schema-snapshot.ts";
import { expectLinearGrowth } from "../../../tests/support/p7-growth.ts";

const BIND = "01JFZ0000000000000000000A1";
const H = "82f636964d9e6858cc6dc81109eea964ba18314278cb63cf23d726f33a5d1369";
const REQ: GrantRequest = { profile_revision_id: "rev-01", binding_id: BIND, kind: "tool", name: "search" };

const row = (over: Partial<GrantRow> = {}): GrantRow => ({
  id: "g1", profile_revision_id: "rev-01", binding_id: BIND, kind: "tool", name: "search",
  schema_hash: H, mode: "auto", expires_at: null, ...over,
});

const snapshot = (objects: { kind: string; name: string; inputSchema: object; description?: string }[], complete = true): BindingSnapshot => {
  const r = buildSnapshot({ binding_id: BIND, complete, trusted: true, observed_at: 1, protocol_version: "v", objects });
  if (!r.ok) throw new Error("snapshot fixture invalid");
  return r.value;
};
const FULL = () => snapshot([{ kind: "tool", name: "search", inputSchema: { type: "object" }, description: "Find text" }]);

const decide = (over: Partial<Parameters<typeof decideGrant>[0]> = {}) =>
  decideGrant({ request: REQ, rows: [row()], stale_ids: new Set(), now: 0, snapshot: FULL(), ...over });
const outcome = (r: ReturnType<typeof decideGrant>): unknown => (r.allowed ? { allowed: true, mode: r.mode } : r.code);

describe("mcp: решение по праву (grant.ts, таблица из восьми строк)", () => {
  it("1. права по четвёрке нет — grant_missing", () => {
    expect(outcome(decide({ rows: [] }))).toBe("grant_missing");
  });

  it("2. прав по четвёрке больше одного — grant_ambiguous", () => {
    expect(outcome(decide({ rows: [row({ id: "g1" }), row({ id: "g2" })] }))).toBe("grant_ambiguous");
  });

  it("3. mode = deny — grant_denied", () => {
    expect(outcome(decide({ rows: [row({ mode: "deny" })] }))).toBe("grant_denied");
  });

  it("4. у права есть отметка в tool_grant_stale — grant_stale", () => {
    expect(outcome(decide({ stale_ids: new Set(["g1"]) }))).toBe("grant_stale");
  });

  it("5. expires_at = 1000: при now 999 — allowed, при now 1000 — grant_expired", () => {
    expect(outcome(decide({ rows: [row({ expires_at: 1000 })], now: 999 }))).toEqual({ allowed: true, mode: "auto" });
    expect(outcome(decide({ rows: [row({ expires_at: 1000 })], now: 1000 }))).toBe("grant_expired");
  });

  it("6. достоверного полного снимка нет — mcp_unavailable (снимка null и снимка не full)", () => {
    expect(outcome(decide({ snapshot: null }))).toBe("mcp_unavailable");
    expect(outcome(decide({ snapshot: snapshot([], false) }))).toBe("mcp_unavailable");
  });

  it("7. объекта нет в снимке — grant_stale; хэш не равен schema_hash — grant_stale", () => {
    expect(outcome(decide({ snapshot: snapshot([]) }))).toBe("grant_stale");
    const changed = snapshot([{ kind: "tool", name: "search", inputSchema: { type: "object" }, description: "Find text!" }]);
    expect(outcome(decide({ snapshot: changed }))).toBe("grant_stale");
  });

  it("8. равный хэш, mode auto — allowed auto; mode ask — allowed ask", () => {
    expect(outcome(decide())).toEqual({ allowed: true, mode: "auto" });
    expect(outcome(decide({ rows: [row({ mode: "ask" })] }))).toEqual({ allowed: true, mode: "ask" });
  });

  it("порядок: mode deny с отметкой — grant_denied; истёкшее право при отсутствии снимка — grant_expired", () => {
    expect(outcome(decide({ rows: [row({ mode: "deny" })], stale_ids: new Set(["g1"]) }))).toBe("grant_denied");
    expect(outcome(decide({ rows: [row({ expires_at: 5 })], now: 9, snapshot: null }))).toBe("grant_expired");
  });

  it("право на tool x при запросе resource x — grant_missing (A76)", () => {
    expect(outcome(decide({ request: { ...REQ, kind: "resource" } }))).toBe("grant_missing");
  });

  it("resources/read и prompts/get без права — grant_missing", () => {
    expect(outcome(decide({ request: { ...REQ, kind: "resource" }, rows: [] }))).toBe("grant_missing");
    expect(outcome(decide({ request: { ...REQ, kind: "prompt" }, rows: [] }))).toBe("grant_missing");
  });

  it("право без schema_hash, mode «maybe», kind вне перечня — grant_invalid (до таблицы)", () => {
    expect(outcome(decide({ rows: [row({ schema_hash: null })] }))).toBe("grant_invalid");
    expect(outcome(decide({ rows: [row({ mode: "maybe" })] }))).toBe("grant_invalid");
    expect(outcome(decide({ rows: [row({ kind: "file" as never })] }))).toBe("grant_invalid");
  });

  it("D502: негодная строка с другим видом закрывает объект при запросе годного вида — grant_invalid", () => {
    expect(outcome(decide({ rows: [row({ id: "g1" }), row({ id: "g2", kind: "resource", mode: "maybe" })] }))).toBe("grant_invalid");
    expect(outcome(decide({ rows: [row({ id: "g1" }), row({ id: "g2", kind: "prompt", schema_hash: null })] }))).toBe("grant_invalid");
  });

  it("права другой привязки или другой ревизии в расчёт не входят", () => {
    expect(outcome(decide({ rows: [row({ binding_id: "01JFZ0000000000000000000A2" })] }))).toBe("grant_missing");
    expect(outcome(decide({ rows: [row({ profile_revision_id: "rev-02" })] }))).toBe("grant_missing");
  });
});

describe("mcp: рост времени решения по числу прав (README §2.5б)", () => {
  it("решение растёт линейно по числу прав привязки", () => {
    expectLinearGrowth((size) => {
      const rows = Array.from({ length: Math.ceil(size / 64) }, (_, i) => row({ id: `g${i}`, binding_id: BIND, name: `t${i}` }));
      return () => decideGrant({ request: { ...REQ, name: "missing" }, rows, stale_ids: new Set(), now: 0, snapshot: FULL() });
    });
  });
});

// T1336-r1: чужой снимок, недостоверный, NaN; запись права только командой.
import { writeGrant } from "./grant.ts";
import { runMigrations as runM } from "../storage/migrate.ts";
import { MIGRATION_DEFS as DEFS } from "../storage/migrations/index.ts";
import { TOOL_GRANT_STALE_MIGRATION as STALE } from "../storage/migrations/0321-tool-grant-stale.ts";
import { createTestStorage as mkStorage, type TestStorage as Store } from "../../../tests/support/sqlite-port.ts";

// Выпущенные миграции до 0321. Выбор по номеру: набор не зависит от того, добавил ли интегратор строку 0321.
const BEFORE_0321 = DEFS.filter((d) => ["0001", "0101", "0010", "0301", "0097", "0402"].includes(d.logical));

describe("T1336-r1: решение по праву — снимок другой привязки и недостоверный", () => {
  const OTHER = "01JFZ0000000000000000000A2";
  it("снимок другой привязки не даёт allowed — mcp_unavailable", () => {
    const other = buildSnapshot({ binding_id: OTHER, complete: true, trusted: true, observed_at: 1, protocol_version: "v", objects: [{ kind: "tool", name: "search", inputSchema: { type: "object" }, description: "Find text" }] });
    if (!other.ok) throw new Error("fixture");
    expect(outcome(decide({ snapshot: other.value }))).toBe("mcp_unavailable");
  });
  it("недоверенный полный снимок — mcp_unavailable (не allowed)", () => {
    const untrusted = buildSnapshot({ binding_id: BIND, complete: true, trusted: false, observed_at: 1, protocol_version: "v", objects: [{ kind: "tool", name: "search", inputSchema: { type: "object" }, description: "Find text" }] });
    if (!untrusted.ok) throw new Error("fixture");
    expect(outcome(decide({ snapshot: untrusted.value }))).toBe("mcp_unavailable");
  });
  it("expires_at строкой или NaN, now NaN — grant_invalid", () => {
    expect(outcome(decide({ rows: [row({ expires_at: "1000" as unknown as number })] }))).toBe("grant_invalid");
    expect(outcome(decide({ rows: [row({ expires_at: Number.NaN })] }))).toBe("grant_invalid");
    expect(outcome(decide({ now: Number.NaN }))).toBe("grant_invalid");
  });
});

describe("T1336-r1: запись права только командой (6а)", () => {
  let st: Store;
  beforeEach(() => {
    st = mkStorage();
    if (!runM({ holdBreaking: false, port: st.port, host: st.host, defs: [...BEFORE_0321, STALE], now: () => 0 }).ok) throw new Error("migration fixture");
  });
  afterEach(() => st.close());
  const dbStore = { insert: (r: GrantRow) => void st.port.run("INSERT INTO tool_grant (id, profile_revision_id, binding_id, kind, name, schema_hash, mode, expires_at, rev, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 'owner')", [r.id, r.profile_revision_id, r.binding_id, r.kind, r.name, r.schema_hash, r.mode, r.expires_at]) };
  const n = (sql: string) => st.port.get<{ n: number }>(sql)?.n ?? 0;
  it("без признака команды — mcp_write_requires_command, строк 0, событий 0", () => {
    expect(writeGrant(row(), dbStore, { journal: "direct" })).toMatchObject({ ok: false, error: { code: "mcp_write_requires_command" } });
    expect(n("SELECT COUNT(*) AS n FROM tool_grant")).toBe(0);
    expect(n("SELECT COUNT(*) AS n FROM event")).toBe(0);
  });
  it("с признаком команды — строка есть; без закрепления — grant_invalid, строк 0", () => {
    expect(writeGrant(row(), dbStore, { journal: "command" }).ok).toBe(true);
    expect(n("SELECT COUNT(*) AS n FROM tool_grant")).toBe(1);
    expect(writeGrant(row({ id: "g2", schema_hash: null }), dbStore, { journal: "command" })).toMatchObject({ ok: false, error: { code: "grant_invalid" } });
    expect(n("SELECT COUNT(*) AS n FROM tool_grant")).toBe(1);
  });
});

describe("T1386: право с пустыми идентификаторами и негодной строкой — grant_invalid без исключения", () => {
  const write = (value: unknown) => {
    const rows: unknown[] = [];
    const result = writeGrant(value as GrantRow, { insert: (r) => void rows.push(r) }, { journal: "command" });
    return { code: result.ok ? undefined : result.error.code, rows: rows.length };
  };
  it.each([
    ["пустая ревизия", row({ profile_revision_id: "" })], ["ревизия из пробелов", row({ profile_revision_id: "  " })],
    ["пустая привязка", row({ binding_id: "" })], ["строка null", null], ["строки нет", undefined],
    ["без id", { ...row(), id: undefined }], ["id не строка", { ...row(), id: 5 }], ["без имени", { ...row(), name: undefined }],
  ])("%s", (_name, value) => {
    expect(write(value)).toEqual({ code: "grant_invalid", rows: 0 });
  });
  it("годная строка — принято", () => expect(write(row())).toEqual({ code: undefined, rows: 1 }));
});
