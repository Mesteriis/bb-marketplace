// P6A-05, проверка (2) и (8): закрепление объекта поставщика и снимок привязки. Хэши — литералы карточки
// (посчитаны вне кода: printf '%s' '<строка>' | shasum -a 256).
import { describe, expect, it } from "vitest";
import { buildSnapshot, schemaHash } from "./schema-snapshot.ts";
import { expectLinearGrowth } from "../../../tests/support/p7-growth.ts";

const H_WITH_DESCRIPTION = "82f636964d9e6858cc6dc81109eea964ba18314278cb63cf23d726f33a5d1369";
const H_NO_DESCRIPTION = "8a0432e0a3a93e82035ba3f6b26f76c68125ce6417fe13b9f0968026efc671f5";
const H_EMPTY_DESCRIPTION = "8ddd78ed6df8fbec53871a20b5ecf712c9f5e9628fb107b4ec94609dae798eb0";
const SEARCH = { kind: "tool", name: "search", inputSchema: { type: "object" }, description: "Find text" };

const value = (r: { ok: boolean; value?: unknown }): unknown => (r.ok ? r.value : undefined);
const code = (r: { ok: boolean; error?: { code: string } }): string | undefined => (r.ok ? undefined : r.error?.code);

describe("mcp: закрепление объекта (schema-snapshot.ts)", () => {
  it("tool search с описанием «Find text» — хэш из карточки", () => {
    expect(value(schemaHash(SEARCH))).toBe(H_WITH_DESCRIPTION);
  });

  it("то же без описания — null в канонической строке, хэш из карточки", () => {
    expect(value(schemaHash({ kind: "tool", name: "search", inputSchema: { type: "object" } }))).toBe(H_NO_DESCRIPTION);
  });

  it("пустое описание отличается от отсутствующего: хэш из карточки", () => {
    expect(value(schemaHash({ ...SEARCH, description: "" }))).toBe(H_EMPTY_DESCRIPTION);
    expect(H_EMPTY_DESCRIPTION).not.toBe(H_NO_DESCRIPTION);
  });

  it("смена только annotations или last_seen — хэш прежний", () => {
    const base = value(schemaHash(SEARCH));
    expect(value(schemaHash({ ...SEARCH, annotations: { readOnlyHint: true } }))).toBe(base);
    expect(value(schemaHash({ ...SEARCH, last_seen: 1_700_000_000 }))).toBe(base);
  });

  it("tool без inputSchema — snapshot_invalid", () => {
    expect(code(schemaHash({ kind: "tool", name: "search", description: "Find text" }))).toBe("snapshot_invalid");
  });

  it("resource без uri и resource_template без uriTemplate — snapshot_invalid", () => {
    expect(code(schemaHash({ kind: "resource", name: "doc" }))).toBe("snapshot_invalid");
    expect(code(schemaHash({ kind: "resource_template", name: "doc" }))).toBe("snapshot_invalid");
  });

  it("объект без имени — snapshot_invalid", () => {
    expect(code(schemaHash({ kind: "tool", inputSchema: {} }))).toBe("snapshot_invalid");
  });

  it("prompt с аргументом без name — snapshot_invalid, снимок не принят", () => {
    expect(code(schemaHash({ kind: "prompt", name: "p", arguments: [{ description: "d", required: true }] }))).toBe("snapshot_invalid");
  });

  it("вид вне перечня — snapshot_invalid", () => {
    expect(code(schemaHash({ kind: "file", name: "x", inputSchema: {} }))).toBe("snapshot_invalid");
  });

  it("смена описания меняет хэш (поле закрепления)", () => {
    expect(value(schemaHash({ ...SEARCH, description: "Find text!" }))).not.toBe(H_WITH_DESCRIPTION);
  });
});

describe("mcp: снимок привязки (схема поставщика, §4 и (8))", () => {
  it("снимок записывает observed_at, версию протокола и хэши объектов", () => {
    const r = buildSnapshot({ binding_id: "b1", complete: true, trusted: true, observed_at: 1000, protocol_version: "2025-06-18", objects: [SEARCH] });
    expect(r).toEqual({
      ok: true,
      value: {
        binding_id: "b1",
        status: "full",
        observed_at: 1000,
        protocol_version: "2025-06-18",
        objects: [{ kind: "tool", name: "search", schema_hash: H_WITH_DESCRIPTION, description_hash: expect.stringMatching(/^[0-9a-f]{64}$/) }],
      },
    });
  });

  it("неполный или недостоверный снимок — статус не full", () => {
    const partial = buildSnapshot({ binding_id: "b1", complete: false, trusted: true, observed_at: 1, protocol_version: "v", objects: [] });
    const untrusted = buildSnapshot({ binding_id: "b1", complete: true, trusted: false, observed_at: 1, protocol_version: "v", objects: [] });
    expect(value(partial) && (value(partial) as { status: string }).status).toBe("partial");
    expect(value(untrusted) && (value(untrusted) as { status: string }).status).toBe("untrusted");
  });

  it("один недопустимый объект — весь снимок не принят: snapshot_invalid", () => {
    const r = buildSnapshot({ binding_id: "b1", complete: true, trusted: true, observed_at: 1, protocol_version: "v", objects: [SEARCH, { kind: "tool", name: "x" }] });
    expect(code(r)).toBe("snapshot_invalid");
  });
});

describe("mcp: рост времени закрепления и снимка (README §2.5б, по каждому измерению)", () => {
  it("хэш растёт линейно по размеру схемы входа", () => {
    expectLinearGrowth((size) => {
      const inputSchema = Object.fromEntries(Array.from({ length: Math.ceil(size / 16) }, (_, i) => [`k${i}`, i]));
      return () => schemaHash({ kind: "tool", name: "search", inputSchema });
    });
  });

  it("хэш промпта растёт линейно по числу аргументов", () => {
    expectLinearGrowth((size) => {
      const args = Array.from({ length: Math.ceil(size / 16) }, (_, i) => ({ name: `a${i}`, description: "d", required: true }));
      return () => schemaHash({ kind: "prompt", name: "p", arguments: args });
    });
  });

  it("снимок растёт линейно по числу объектов", () => {
    expectLinearGrowth((size) => {
      const objects = Array.from({ length: Math.ceil(size / 64) }, (_, i) => ({ kind: "tool", name: `t${i}`, inputSchema: {} }));
      return () => buildSnapshot({ binding_id: "b1", complete: true, trusted: true, observed_at: 1, protocol_version: "v", objects });
    });
  });
});

// T1336-r1: дубли объектов, пустые и нестроковые имена.
describe("T1336-r1: снимок — дубли и имена", () => {
  const base = { binding_id: "01JFZ0000000000000000000A1", complete: true, trusted: true, observed_at: 1, protocol_version: "v" };
  it("два объекта одного вида и имени — snapshot_invalid, снимок не принят", () => {
    const o = { kind: "tool", name: "search", inputSchema: { type: "object" } };
    expect(code(buildSnapshot({ ...base, objects: [o, { ...o, description: "x" }] }))).toBe("snapshot_invalid");
  });
  it("пустое имя объекта — snapshot_invalid", () => {
    expect(code(buildSnapshot({ ...base, objects: [{ kind: "tool", name: "", inputSchema: {} }] }))).toBe("snapshot_invalid");
  });
  it("name аргумента промпта — число или пустая строка — snapshot_invalid", () => {
    expect(code(schemaHash({ kind: "prompt", name: "p", arguments: [{ name: 5, description: "d", required: true }] }))).toBe("snapshot_invalid");
    expect(code(schemaHash({ kind: "prompt", name: "p", arguments: [{ name: "", description: "d", required: true }] }))).toBe("snapshot_invalid");
  });
});
