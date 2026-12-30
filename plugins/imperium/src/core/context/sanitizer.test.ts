// P7-08b: очиститель исходящих для хранилища — два класса данных, пределы размера, прежние значения. Значения выдуманные.
import { describe, expect, it } from "vitest";
import { createSanitizer } from "./sanitizer.ts";
import { MASK_ONLY, type SecretEntry } from "./sensitive/value-ref.ts";

const CURRENT = "SECRET-CANARY-1";
const PREVIOUS = "SECRET-CANARY-2";
const ENTRIES: readonly SecretEntry[] = [{ ref: "mcp_token", value: CURRENT }, { ref: MASK_ONLY, value: PREVIOUS }];
const clean = createSanitizer(() => ENTRIES);
/** Образец формата собран из частей: подряд в исходнике он не нужен. */
const ghp = "ghp_" + "A1b2C3d4".repeat(5);
const KEY_HEAD = "-----BEGIN " + "PRIVATE KEY-----";
const KEY_TAIL = "-----END " + "PRIVATE KEY-----";
const LIMIT = 262_144;

describe("класс «текст»", () => {
  it("известное значение — ссылкой, в том числе внутри списка, объекта и имени поля; числа и null целы", () => {
    expect(clean.text({ a: [`x ${CURRENT} y`], [CURRENT]: 7, n: null, b: true })).toEqual({ a: ["x credential_ref:mcp_token y"], "credential_ref:mcp_token": 7, n: null, b: true });
  });

  it("слова token, password и secret текст не меняют — побайтно", () => {
    const text = "const token = parse(next)\nif (token === null) return\nПоле password: z.string().min(8) не менять";
    expect(clean.text(text)).toBe(text);
    expect(clean.text({ token: "t-17", password: "z.string()", secret: "нет" })).toEqual({ token: "t-17", password: "z.string()", secret: "нет" });
    expect(clean.dirty({ token: "t-17", note: text })).toBe(false);
  });

  it("токен известного формата и парный блок ключа — отметкой, остальное прежнее", () => {
    expect(clean.text(`до ${ghp} после`)).toBe("до [redacted] после");
    expect(clean.text(`до\n${KEY_HEAD}\nAAAA\n${KEY_TAIL}\nпосле`)).toBe("до\n[redacted]\nпосле");
  });

  it("прежнее значение — отметкой, а не ссылкой; сторож его видит", () => {
    expect(clean.text(`было ${PREVIOUS}, стало ${CURRENT}`)).toBe("было [redacted], стало credential_ref:mcp_token");
    expect([clean.dirty(PREVIOUS), clean.dirty(CURRENT), clean.dirty("credential_ref:abc [redacted]")]).toEqual([true, true, false]);
  });

  it("прежнее значение пересекается с нынешним: отметка и ссылка, пустой ссылки нет", () => {
    const overlap = createSanitizer(() => [{ ref: "mcp_token", value: "abcdefgh1234" }, { ref: MASK_ONLY, value: "XY-abcdefgh" }]);
    expect(overlap.text("до XY-abcdefgh1234 после")).toBe("до [redacted] credential_ref:mcp_token после");
  });

  it("предел записи считается и до очистки: замена длинного значения ссылкой его не снимает", () => {
    const long = "z".repeat(100_000);
    const short = createSanitizer(() => [{ ref: "mcp_token", value: long }]);
    const eleven = Array.from({ length: 11 }, () => long);
    expect(short.text(eleven.slice(0, 10))).toEqual(Array.from({ length: 10 }, () => "credential_ref:mcp_token"));
    expect(short.text(eleven)).toBeNull();
  });

  it("повторная очистка ничего не меняет", () => {
    const once = clean.text(`${CURRENT} ${PREVIOUS} ${ghp} credential_ref:abc`);
    expect(clean.text(once)).toBe(once);
    expect(once).toBe("credential_ref:mcp_token [redacted] [redacted] credential_ref:abc");
  });

  it("предел строки: 262144 байта проходит, 262145 — проверить нельзя", () => {
    expect(clean.text("a".repeat(LIMIT))).toBe("a".repeat(LIMIT));
    expect(clean.text("a".repeat(LIMIT + 1))).toBeNull();
    expect(clean.text("я".repeat(LIMIT / 2 + 1))).toBeNull();
    expect(clean.dirty("a".repeat(LIMIT + 1))).toBe(true);
  });

  it.each([["латиница", "a", 1], ["кириллица", "я", 2], ["иероглиф", "中", 3], ["пара суррогатов", "😀", 4]])("предел считается в байтах UTF-8: %s", (_, letter, width) => {
    const fits = letter.repeat(Math.floor(LIMIT / width)) + "a".repeat(LIMIT % width);
    expect(clean.text(fits)).toBe(fits);
    expect(clean.text(`${fits}a`)).toBeNull();
  });

  it("предел записи: четыре строки по 262144 байта проходят, пятая в один байт — отказ", () => {
    const four = Array.from({ length: 4 }, () => "a".repeat(LIMIT));
    expect(clean.text(four)).toEqual(four);
    expect(clean.text([...four, "b"])).toBeNull();
  });

  it.each([
    ["начало без конца", `${KEY_HEAD}\nAAAA`],
    ["конец без начала", `AAAA\n${KEY_TAIL}`],
    ["два начала", `${KEY_HEAD}\n${KEY_HEAD}\n${KEY_TAIL}`],
  ])("непарная граница блока ключа (%s): проверить нельзя", (_, text) => {
    expect(clean.text(text)).toBeNull();
  });
});

describe("класс «запись диагностики»", () => {
  it("по имени поля — отметка, по значению — ссылка; прочее цело", () => {
    expect(clean.record({ password: "x9", note: "ok" })).toEqual({ password: "[redacted]", note: "ok" });
    expect(clean.record({ note: `значение ${CURRENT}` })).toEqual({ note: "значение credential_ref:mcp_token" });
    expect(clean.record(`ошибка ${PREVIOUS}`)).toBe("ошибка [redacted]");
  });

  it("обычные записи побайтно прежние", () => {
    const record = {
      v: 1, campaign_id: "c1", command_id: "cmd-1", request_hash: "ab".repeat(32), dedupe_key: "spawn:t1:1", key_state: "ok", nonce_used: false,
      entity_refs: [{ type: "task", id: "t1", rev: 2 }], title: "Проверить вход по паролю", text: "Задача: обновить token bucket",
    };
    expect(clean.record(record)).toEqual(record);
  });

  it("строка длиннее предела — метка с числом байт, соседние поля целы", () => {
    expect(clean.record({ id: "t1", body: "a".repeat(LIMIT + 1) })).toEqual({ id: "t1", body: "[redacted:oversize 262145]" });
    expect(clean.record("a".repeat(LIMIT + 1))).toBe("[redacted:oversize 262145]");
  });

  it("общий предел: свободные строки заменяются метками, идентификаторы остаются", () => {
    const long = "a".repeat(LIMIT);
    const out = clean.record({ id: "t1", parts: [long, long, long, long, "b"] });
    expect(out).toEqual({ id: "t1", parts: Array.from({ length: 4 }, () => "[redacted:oversize 262144]").concat("b") });
  });

  it("много коротких строк сверх общего предела — одна метка вместо записи", () => {
    const many = Array.from({ length: 6000 }, () => "a".repeat(200));
    expect(clean.record(many)).toBe("[redacted:oversize 1200000]");
  });

  it("непарная граница блока ключа — метка вместо строки", () => {
    expect(clean.record({ id: "t1", log: `${KEY_HEAD}\nAAAA` })).toEqual({ id: "t1", log: "[redacted]" });
  });
});

describe("список значений читается при каждом вызове", () => {
  it("новое значение действует со следующего вызова", () => {
    const list: SecretEntry[] = [];
    const live = createSanitizer(() => list);
    expect(live.text(CURRENT)).toBe(CURRENT);
    list.push({ ref: "mcp_token", value: CURRENT });
    expect(live.text(CURRENT)).toBe("credential_ref:mcp_token");
  });
});

describe("список ещё не получен", () => {
  it("«текст» проверить нельзя, запись очищается по форме и именам", () => {
    const pending = createSanitizer(() => null);
    expect([pending.text("обычный"), pending.dirty("обычный"), pending.text(null), pending.dirty(null)]).toEqual([null, true, null, false]);
    expect(pending.record({ password: "x9", note: "ok" })).toEqual({ password: "[redacted]", note: "ok" });
  });
});
