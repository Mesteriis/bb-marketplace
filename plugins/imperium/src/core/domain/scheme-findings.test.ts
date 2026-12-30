import { expect, it } from "vitest";
import { schemeFindings } from "./scheme-findings.ts";
import type { BlockLink, Scheme } from "./project-scheme.ts";

const scheme: Scheme = {
  blocks: ["a", "b", "c", "d", "e", "f"].map(key => ({ key, title: key.toUpperCase(), purpose: "Часть приложения", parts: ["part-" + key] })),
  rules: [{ from: "b", to: "a", state: "forbidden", why: "Граница чтения" }],
};
const links: BlockLink[] = [
  { a: "a", b: "b", count: 1, back: 1, sample: [{ from: "a.ts", to: "b.ts", line: 4 }, { from: "b.ts", to: "a.ts", line: 7 }] },
  { a: "c", b: "d", count: 1, back: 0, sample: [{ from: "c.ts", to: "d.ts", line: 6 }] },
  { a: "d", b: "e", count: 1, back: 0, sample: [{ from: "d.ts", to: "e.ts", line: 8 }] },
  { a: "e", b: "c", count: 1, back: 0, sample: [{ from: "e.ts", to: "c.ts", line: 9 }] },
  { a: "c", b: "a", count: 1, back: 0, sample: [{ from: "c.ts", to: "a.ts", line: 10 }] },
  { a: "d", b: "a", count: 1, back: 0, sample: [{ from: "d.ts", to: "a.ts", line: 11 }] },
];

it("показывает два круга, обратную запрещённую связь, изоляцию и блок, от которого зависит большинство", () => {
  const seen = schemeFindings(scheme, links);
  expect(seen.map(({ kind, blocks, locations, parts }) => ({ kind, blocks, lines: locations.map(({ line }) => line), parts })))
    .toEqual([
      { kind: "cycle", blocks: ["a", "b"], lines: [4, 7], parts: [] },
      { kind: "cycle", blocks: ["c", "d", "e"], lines: [6, 8, 9], parts: [] },
      { kind: "forbidden", blocks: ["b", "a"], lines: [7], parts: [] },
      { kind: "isolated", blocks: ["f"], lines: [], parts: ["part-f"] },
      { kind: "hub", blocks: ["a"], lines: [7, 10, 11], parts: [] },
    ]);
  expect(schemeFindings(scheme, [...links].reverse())).toEqual(seen);
});

it("без графа не выдаёт изоляцию, с пустым успешным графом изоляция видна", () => {
  expect(schemeFindings(scheme, undefined)).toEqual([]);
  expect(schemeFindings({ blocks: [{ key: "a", title: "Первый", purpose: "Сохраняет", parts: ["one"] }], rules: [] }, []))
    .toMatchObject([{ kind: "isolated", blocks: ["a"], parts: ["one"] }]);
});

it("ребро без номера строки не даёт неподтверждённую находку и не делает блок изолированным", () => {
  const pair: Scheme = {
    blocks: [{ key: "a", title: "Приём", purpose: "Читает", parts: ["source"] }, { key: "b", title: "Ответ", purpose: "Пишет", parts: ["out"] }],
    rules: [{ from: "a", to: "b", state: "forbidden", why: "Граница" }],
  };
  expect(schemeFindings(pair, [{ a: "a", b: "b", count: 1, back: 0, sample: [{ from: "source.ts", to: "out.ts", line: null }] }])).toEqual([]);
});
