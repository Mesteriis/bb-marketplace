// P4-15: перечни в параметрах отказа — строки с JSON-массивом (P6A-10b). Подписывается ровно показанное, поэтому иная
// форма не разбирается вовсе.
import { describe, expect, it } from "vitest";
import type { ErrorParams } from "../../core/application/result.ts";
import { grantOf, parseList } from "./server-lists.ts";

describe("перечень из параметров отказа", () => {
  it("массив непустых строк без повторов по порядку — как есть", () => {
    expect(parseList('["model:m","node:n1","x-new:1"]')).toEqual(["model:m", "node:n1", "x-new:1"]);
  });
  it.each([
    ["не массив", '{"a":1}'],
    ["повтор", '["a","a"]'],
    ["пустая строка", '[""]'],
    ["число", "[1]"],
    ["не JSON", "model:m"],
    ["не по порядку", '["node:n1","model:m"]'],
    ["пустой массив", "[]"],
    ["поля нет", undefined],
    ["не строка", 5],
  ])("%s — не разобран", (_name, value) => {
    expect(parseList(value)).toBeNull();
  });
  it("подтверждение — хэш и перечень вместе, иначе ничего", () => {
    expect(grantOf({ content_hash: "h1", widened_json: '["node:n1"]' })).toEqual({ contentHash: "h1", widened: ["node:n1"] });
    const incomplete: (ErrorParams | undefined)[] = [undefined, {}, { widened_json: '["node:n1"]' }, { content_hash: "", widened_json: '["node:n1"]' }, { content_hash: "h1" }];
    for (const params of incomplete) {
      expect(grantOf(params)).toBeNull();
    }
  });
});
