// P4-06, проверка (2): очередь внимания — слияние по dedupeKey и порядок. Ожидания — литералы карточки.
import { describe, expect, it } from "vitest";
import { mergeAttention } from "./merge.ts";

const item = (id: string, dedupeKey: string, rev: number, over: { dangerous?: boolean; blockedTaskIds?: string[] } = {}) =>
  ({ id, dedupeKey, rev, dangerous: false, blockedTaskIds: [] as string[], ...over });
const ids = (items: readonly { id: string }[]) => items.map((i) => i.id);

describe("mergeAttention", () => {
  it("сквозной литерал: q2 и q1 с одним ключом — остаётся q1 (rev 4); опасная r1 раньше", () => {
    expect(ids(mergeAttention([item("q2", "k1", 3), item("q1", "k1", 4), item("r1", "k2", 1, { dangerous: true })]))).toEqual(["r1", "q1"]);
  });
  it("при равной ревизии остаётся первая по порядку ответа", () => {
    expect(ids(mergeAttention([item("b", "k", 2), item("a", "k", 2)]))).toEqual(["b"]);
    expect(ids(mergeAttention([item("a", "k", 1), item("b", "k", 2), item("c", "k", 2)]))).toEqual(["b"]);
  });
  it("порядок: опасные, затем по числу блокируемых задач по убыванию, затем id сравнением строк", () => {
    const queue = [
      item("q9", "2", 1),
      item("q10", "1", 1),
      item("two", "3", 1, { blockedTaskIds: ["t1", "t2"] }),
      item("one", "4", 1, { blockedTaskIds: ["t1"] }),
      item("risk", "5", 1, { dangerous: true }),
      item("risk-blocking", "6", 1, { dangerous: true, blockedTaskIds: ["t1"] }),
    ];
    expect(ids(mergeAttention(queue))).toEqual(["risk-blocking", "risk", "two", "one", "q10", "q9"]);
  });
  it("вход не меняется", () => {
    const queue = [item("b", "2", 1), item("a", "1", 1)];
    mergeAttention(queue);
    expect(ids(queue)).toEqual(["b", "a"]);
  });
});
