import { describe, expect, it } from "vitest";
import { CanonicalJsonError, canonicalize, MAX_JSON_DEPTH, utf8Decode, utf8Encode } from "./canonical-json.ts";

// Литералы перенесены вручную из RFC 8785 §3.2.3 (пример) и §3.2.2/3.2.4.
describe("canonicalize (RFC 8785)", () => {
  it("пример RFC 8785 §3.2.3 даёт ровно указанную строку", () => {
    const input = JSON.parse(
      '{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001],"string":"\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"/","literals":[null,true,false]}',
    );
    expect(canonicalize(input)).toBe(
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
    );
  });

  it("ключи сортируются по кодовым единицам UTF-16 (RFC 8785 §3.2.3, второй пример)", () => {
    const input = { "\u20ac": "Euro Sign", "\r": "Carriage Return", "\ufb33": "Hebrew Letter Dalet With Dagesh", "1": "One", "\ud83d\ude00": "Emoji: Grinning Face", "\u0080": "Control", "\u00f6": "Latin Small Letter O With Diaeresis" };
    expect(canonicalize(input)).toBe(
      '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}',
    );
  });

  it("порядок ключей на входе не влияет, пробелов нет", () => {
    expect(canonicalize({ b: [1, { z: 1, a: 2 }], a: "x" })).toBe('{"a":"x","b":[1,{"a":2,"z":1}]}');
    expect(canonicalize({ a: "x", b: [1, { a: 2, z: 1 }] })).toBe('{"a":"x","b":[1,{"a":2,"z":1}]}');
  });

  it("отрицательный ноль — «0»; не-JSON значения отвергаются", () => {
    expect(canonicalize([-0, 1e21, 0.1])).toBe("[0,1e+21,0.1]");
    expect(() => canonicalize({ a: Number.NaN })).toThrow();
    expect(() => canonicalize({ a: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => canonicalize({ a: undefined })).toThrow();
    expect(() => canonicalize({ a: 1n })).toThrow();
    expect(() => canonicalize(() => 1)).toThrow();
  });
});

describe("UTF-8 без TextEncoder", () => {
  it("кодирует литеральные байты", () => {
    expect([...utf8Encode("aй€😀")]).toEqual([0x61, 0xd0, 0xb9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]);
    expect(utf8Decode(Uint8Array.from([0x61, 0xd0, 0xb9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]))).toBe("aй€😀");
  });

  it("строгий разбор: обрыв, короткая форма, суррогат, лишний байт → null", () => {
    for (const bad of [[0xd0], [0xe2, 0x82], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf5, 0x80, 0x80, 0x80], [0x80], [0xff], [0xe2, 0x28, 0xa1]]) {
      expect(utf8Decode(Uint8Array.from(bad)), JSON.stringify(bad)).toBeNull();
    }
    expect(utf8Decode(new Uint8Array(0))).toBe("");
  });
});

// Литералы — RFC 8785 Appendix B (IEEE-754 бит-образ → каноническая запись).
describe("числа: RFC 8785 Appendix B", () => {
  const view = new DataView(new ArrayBuffer(8));
  const fromHex = (hex: string): number => {
    view.setBigUint64(0, BigInt(`0x${hex}`));
    return view.getFloat64(0);
  };
  const vectors: [string, string][] = [
    ["0000000000000000", "0"], ["8000000000000000", "0"], ["0000000000000001", "5e-324"], ["8000000000000001", "-5e-324"],
    ["7fefffffffffffff", "1.7976931348623157e+308"], ["ffefffffffffffff", "-1.7976931348623157e+308"],
    ["4340000000000000", "9007199254740992"], ["c340000000000000", "-9007199254740992"], ["4430000000000000", "295147905179352830000"],
    ["44b52d02c7e14af5", "9.999999999999997e+22"], ["44b52d02c7e14af6", "1e+23"], ["44b52d02c7e14af7", "1.0000000000000001e+23"],
    ["444b1ae4d6e2ef4e", "999999999999999700000"], ["444b1ae4d6e2ef4f", "999999999999999900000"], ["444b1ae4d6e2ef50", "1e+21"],
    ["3eb0c6f7a0b5ed8c", "9.999999999999997e-7"], ["3eb0c6f7a0b5ed8d", "0.000001"],
    ["41b3de4355555553", "333333333.3333332"], ["41b3de4355555554", "333333333.33333325"], ["41b3de4355555555", "333333333.3333333"],
    ["41b3de4355555556", "333333333.3333334"], ["41b3de4355555557", "333333333.33333343"], ["becbf647612f3696", "-0.0000033333333333333333"],
  ];
  it.each(vectors)("%s → %s", (hex, expected) => {
    expect(canonicalize(fromHex(hex))).toBe(expected);
  });
});

describe("строгость канонизации (I-JSON)", () => {
  it("одиночный суррогат в строке и в ключе отвергается; пара допустима", () => {
    expect(() => canonicalize({ a: "\ud800" })).toThrow(CanonicalJsonError);
    expect(() => canonicalize({ a: "\udc00x" })).toThrow(CanonicalJsonError);
    expect(() => canonicalize({ "\ud800": 1 })).toThrow(CanonicalJsonError);
    expect(canonicalize("\ud83d\ude00")).toBe('"\ud83d\ude00"');
  });

  it("NFC и NFD дают разные строки (нормализации нет)", () => {
    expect(canonicalize("\u00e9")).not.toBe(canonicalize("e\u0301"));
    expect(canonicalize("e\u0301")).toBe('"e\u0301"');
  });

  it("не простые объекты (Date, Map, класс) отвергаются", () => {
    class C { x = 1; }
    expect(() => canonicalize(new Date(0))).toThrow(CanonicalJsonError);
    expect(() => canonicalize(new Map())).toThrow(CanonicalJsonError);
    expect(() => canonicalize(new C())).toThrow(CanonicalJsonError);
    expect(canonicalize(Object.assign(Object.create(null), { a: 1 }))).toBe('{"a":1}');
  });

  it("глубина: предел 64 включительно, 65 — CanonicalJsonError, а не переполнение стека", () => {
    expect(MAX_JSON_DEPTH).toBe(64);
    const nest = (n: number): unknown => { let v: unknown = 1; for (let i = 0; i < n; i += 1) v = [v]; return v; };
    expect(canonicalize(nest(64))).toBe("[".repeat(64) + "1" + "]".repeat(64));
    expect(() => canonicalize(nest(65))).toThrow(CanonicalJsonError);
    expect(() => canonicalize(nest(100000))).toThrow(CanonicalJsonError);
  });
});

describe("UTF-8: короткие формы и границы", () => {
  it("короткие формы, значения выше U+10FFFF и суррогаты → null", () => {
    for (const bad of [[0xe0, 0x80, 0x80], [0xe0, 0x9f, 0xbf], [0xc1, 0xbf], [0xf0, 0x80, 0x80, 0x80], [0xf0, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xed, 0xbf, 0xbf]]) {
      expect(utf8Decode(Uint8Array.from(bad)), JSON.stringify(bad)).toBeNull();
    }
  });
  it("нижние и верхние границы длин принимаются", () => {
    expect(utf8Decode(Uint8Array.from([0xc2, 0x80]))).toBe("\u0080");
    expect(utf8Decode(Uint8Array.from([0xdf, 0xbf]))).toBe("\u07ff");
    expect(utf8Decode(Uint8Array.from([0xe0, 0xa0, 0x80]))).toBe("\u0800");
    expect(utf8Decode(Uint8Array.from([0xed, 0x9f, 0xbf]))).toBe("\ud7ff");
    expect(utf8Decode(Uint8Array.from([0xf0, 0x90, 0x80, 0x80]))).toBe("\ud800\udc00");
    expect(utf8Decode(Uint8Array.from([0xf4, 0x8f, 0xbf, 0xbf]))).toBe("\udbff\udfff");
  });
});
