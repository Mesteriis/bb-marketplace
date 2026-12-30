import { expect, it } from "vitest";
import { strictEncode, strictParse } from "./strict-json.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const literals: [string, string, number][] = [
  ['1,,"b"', "trailing_data", 1], ['[1,,"b"]', "trailing_comma", 3],
  ["[,1]", "trailing_comma", 1], ["[1,]", "trailing_comma", 2], ['{"a":1,}', "trailing_comma", 6],
  ["{", "syntax", 1], ["[", "syntax", 1], ["[1,", "syntax", 3], ['{"a"', "syntax", 4],
  ['"abc', "syntax", 4], ['"\\', "bad_escape", 1], ['"\\u12', "bad_escape", 1],
  ["tru", "literal", 0], ["-", "number_format", 0], ["trueX", "literal", 0],
  ["{}\ufeff", "trailing_data", 2], ["[\ufeff]", "syntax", 1], ["\ufeff{}", "bom", 0],
  ["[1x]", "syntax", 2], ["1x", "trailing_data", 1], ["[9007199254740992x]", "number_range", 1],
  ['{"a":0x10}', "syntax", 6], ['{"a":1_000}', "syntax", 6], ['{"a":1;"b":2}', "syntax", 6],
  ["[1-2]", "syntax", 2], ["1+2", "trailing_data", 1], ["+1", "number_format", 0],
  [".5", "number_format", 0], ["01", "number_format", 0], ["1e3", "number_format", 0],
  ["- 1", "number_format", 0], ["9007199254740992.0", "number_format", 0],
  ['{"a":１}', "syntax", 5], ['{"a":٣}', "syntax", 5], ["[ｔｒｕｅ]", "syntax", 1],
  ["[-é]", "number_format", 1], ["-E", "literal", 0], ['{"a":1', "syntax", 6],
  ['"\\u0041', "syntax", 7], ["[".repeat(64), "syntax", 64],
  ["{}\0", "trailing_data", 2], ["{}\u00a0", "trailing_data", 2], ["1\ufeff", "trailing_data", 1],
  ["/* c */{}", "comment", 0], ['{"a":1 /* c */}', "comment", 7], ["{/**/}", "comment", 1],
  ['{"a":/}', "comment", 5], ["[1/]", "comment", 2], ["/**/1", "comment", 0], ["{} /", "comment", 3],
  ["[1,}", "syntax", 3], ['{"a":1,]', "syntax", 7],
  ['["\\ud800\\u12G4"]', "lone_surrogate", 2], ['["\\ud800\\x"]', "lone_surrogate", 2],
  ['"\\ud800', "lone_surrogate", 1], ['"\\ud800"', "lone_surrogate", 1],
  ['"\\a"', "bad_escape", 1], ['"\\\'"', "bad_escape", 1], ['"\\0"', "bad_escape", 1], ['"\\ "', "bad_escape", 1],
  [",", "trailing_comma", 0], [",1", "trailing_comma", 0], ["  ,", "trailing_comma", 2],
  ["[ , 1]", "trailing_comma", 2], ['{"a":1, ,}', "trailing_comma", 8], ['{"a": ,}', "trailing_comma", 6],
];

it.each(literals)("ADR13:T577 %j → %s, %i", (input, code, offset) => {
  expect(() => strictParse(bytes(input))).toThrow(expect.objectContaining({ code, offset }));
});

it.each([["c0a2", 0], ["c341", 0], ["7b7dff", 2]] as const)("ADR13:T577-15 %s", (hex, offset) => {
  expect(() => strictParse(Buffer.from(hex, "hex"))).toThrow(expect.objectContaining({ code: "invalid_utf8", offset }));
});

it("ADR13:T577-18 длинное целое", () => {
  expect(() => strictParse(bytes("9".repeat(2000)))).toThrow(expect.objectContaining({ code: "number_range", offset: 0 }));
});

it("ADR13: байтовый предел", () => {
  const size = expect.objectContaining({ code: "size_limit", offset: 0 });
  expect(() => strictParse(bytes("[]"), 1)).toThrow(size);
  expect(() => strictEncode([], 1)).toThrow(size);
});

it("ADR13:T577-13 ровно миллион токенов", () => {
  expect(strictParse(bytes("[" + "0,".repeat(999_998) + "0]"))).toHaveLength(999_999);
});

it.each([
  ["0,", 999_999, "0,0]", 1_999_999],
  ["{},", 999_999, "{}]", 2_999_998],
  ["0,", 999_999, "01]", 1_999_999],
  ["0,", 999_998, '{"a":0}]', 1_999_998],
] as const)("ADR13:T577-13/17 %s × %i затем %s", (unit, count, tail, offset) => {
  expect(() => strictParse(bytes("[" + unit.repeat(count) + tail))).toThrow(
    expect.objectContaining({ code: "size_limit", offset, params: { what: "elements" } }),
  );
}, 30_000);

it("ADR13:T577-17 глубина раньше числа токенов", () => {
  expect(() => strictParse(bytes("[".repeat(64) + "0,".repeat(999_936) + "["))).toThrow(
    expect.objectContaining({ code: "depth", offset: 1_999_936 }),
  );
});

it("ADR13:T577-13 объект с ключом на границе миллиона токенов", () => {
  expect(strictParse(bytes("[" + "0,".repeat(999_996) + '{"a":0}]'))).toHaveLength(999_997);
});

it.each(['"s"', "true", "false", "null"])("ADR13:T577-13 %s как последний и первый лишний токен", (scalar) => {
  expect(strictParse(bytes("[" + "0,".repeat(999_998) + scalar + "]"))).toHaveLength(999_999);
  expect(() => strictParse(bytes("[" + "0,".repeat(999_999) + scalar + "]"))).toThrow(
    expect.objectContaining({ code: "size_limit", offset: 1_999_999, params: { what: "elements" } }),
  );
});
