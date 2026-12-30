import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_KEYS } from "../../core/i18n/index.ts";
import { assertComplete, mergeCatalogAreas, ru } from "./ru.ts";
import { createTranslator, t } from "./translator.ts";

describe("completeness", () => {
  it("every core key has a Russian string and nothing else is defined", () => {
    expect(Object.keys(ru).sort()).toEqual([...ALL_KEYS].sort());
  });
  it("a core key without a Russian entry fails with the key name", () => {
    expect(() => assertComplete(["a.present", "a.missing"], { "a.present": "да" })).toThrow(/a\.missing/);
  });
  it("a Russian entry without a core key fails with the key name", () => {
    expect(() => assertComplete(["a.present"], { "a.present": "да", "a.stray": "нет" })).toThrow(/a\.stray/);
  });
  it("an empty or blank string fails with the key name (M23)", () => {
    expect(() => assertComplete(["a.empty"], { "a.empty": "" })).toThrow(/a\.empty/);
    expect(() => assertComplete(["a.blank"], { "a.blank": "   " })).toThrow(/a\.blank/);
  });
  it("a prototype key is not a catalogue entry (M18)", () => {
    expect(() => assertComplete(["constructor"], {})).toThrow(/constructor/);
  });
  it("the same key in two area files is rejected, naming it", () => {
    expect(() => mergeCatalogAreas({ one: { "k.dup": "а" }, two: { "k.dup": "б" } })).toThrow(/k\.dup/);
  });
  it("no string mentions the retired name", () => {
    const text = Object.entries(ru).map(([k, v]) => `${k} ${v}`).join("\n");
    // Split literals: tests/identity.test.ts forbids the retired name anywhere in src/**.
    const retired = new RegExp(["gu", "ild|гиль", "ди"].join(""), "i");
    expect(retired.test(text)).toBe(false);
  });
  it("no Latin words except the acronym MCP and the product names Claude Code, Mac and Touch ID (R06, D1204)", () => {
    for (const [key, value] of Object.entries(ru)) {
      const letters = value.replace(/\{[^}]*\}/g, "").replaceAll("Claude Code", "").replaceAll("Touch ID", "").replaceAll("Mac", "");
      expect(/\b(?!MCP\b)[A-Za-z]{3,}\b/.test(letters), key).toBe(false);
    }
  });
});

describe("template validation (R-08)", () => {
  it("rejects a plural placeholder with two forms, naming the key", () => {
    expect(() => assertComplete(["k.two"], { "k.two": "{count|задача|задачи}" })).toThrow(/k\.two/);
  });
  it("rejects a plural placeholder with four forms", () => {
    expect(() => assertComplete(["k.four"], { "k.four": "{n|а|б|в|г}" })).toThrow(/k\.four/);
  });
  it("rejects an unbalanced brace", () => {
    expect(() => assertComplete(["k.open"], { "k.open": "Всего {count" })).toThrow(/k\.open/);
    expect(() => assertComplete(["k.close"], { "k.close": "Всего count}" })).toThrow(/k\.close/);
  });
  it("accepts parameters and three-form plurals", () => {
    expect(() => assertComplete(["k.ok"], { "k.ok": "{n} {n|задача|задачи|задач} из {name}" })).not.toThrow();
  });
});

describe("load-time check (M24)", () => {
  afterEach(() => {
    vi.doUnmock("./ru/common.ts");
    vi.resetModules();
  });
  it("importing ru.ts with a missing string fails with the key name", async () => {
    vi.resetModules();
    vi.doMock("./ru/common.ts", async () => {
      const real = await vi.importActual<typeof import("./ru/common.ts")>("./ru/common.ts");
      const { "common.yes": _dropped, ...rest } = real.COMMON_RU;
      return { COMMON_RU: rest };
    });
    await expect(import("./ru.ts")).rejects.toThrow(/common\.yes/);
  });
});

describe("t()", () => {
  it("returns a plain string", () => {
    expect(t("common.yes")).toBe("Да");
  });
  it("t('task.moved', {count}) applies the plural form", () => {
    expect(t("task.moved", { count: 3 })).toBe("Перемещено 3 задачи");
    expect(t("task.moved", { count: 1 })).toBe("Перемещена 1 задача");
    expect(t("task.moved", { count: 5 })).toBe("Перемещено 5 задач");
    expect(t("task.moved", { count: 1234 })).toBe("Перемещено 1\u00a0234 задачи");
  });
  it("throws on an unknown key in test mode, never returns an empty string", () => {
    expect(() => t("no.such.key" as never)).toThrow(/no\.such\.key/);
  });
  it("prototype keys are not found as catalogue strings, in strict and lax mode (M18)", () => {
    expect(() => t("constructor" as never)).toThrow(/constructor/);
    expect(() => t("__proto__" as never)).toThrow(/__proto__/);
    const lax = createTranslator({}, { strict: false });
    expect(lax("constructor")).toBe("constructor");
    expect(lax("toString")).toBe("toString");
  });
  it("throws on a missing parameter, naming it", () => {
    expect(() => t("task.moved", {} as never)).toThrow(/count/);
  });
  it("a non-strict translator shows the key instead of an empty string", () => {
    const lax = createTranslator({ "a.b": "текст" }, { strict: false });
    expect(lax("unknown.key")).toBe("unknown.key");
    expect(lax("a.b")).toBe("текст");
  });
});
