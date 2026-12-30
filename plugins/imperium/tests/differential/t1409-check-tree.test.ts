// T1409. Эталон снят на 813be4fee (до разбора checkTree в tests/support/arch-fixtures.ts).
// `fixtures` — каждое дерево, на котором checkTree вызывали architecture.test.ts и ports-contract.test.ts (кроме деревьев
// настоящего src), с полным списком нарушений; `matrix` — нарушения перебора «файл × импорт × import type».
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import golden from "./t1409-check-tree.golden.json";
import { checkTree, loadTree, type Tree } from "../support/arch-fixtures.ts";

const FILES = [
  "server.ts", "app.tsx", "src/core/domain/a.ts", "src/core/nowhere/a.ts", "src/core/domain/a.test.ts", "src/core/domain/a.d.ts", "src/ui/a.tsx", "src/ui/a.test.tsx",
  "src/adapters/bb/a.ts", "src/adapters/bb/a.test.ts", "src/adapters/bb/mcp-stdio.ts", "src/composition/a.ts", "src/other/a.ts",
] as const;

const SPECIFIERS = [
  "zod", "react", "vitest", "@get-bb/plugin-sdk", "@get-bb/plugin-sdk/app", "node:fs", "fs", "node:child_process", "better-sqlite3", "node:sqlite", "left-pad",
  "./b.ts", "./b.test.ts", "./b.test", "../domain/b.ts", "../orchestration/b.ts", "../nowhere/b.ts", "src/core/domain/b", "src/ui/b", "src/adapters/bb/b",
  "src/composition/b", "src/composition/b.test", "tests/support/b.ts", "tests/b.ts", "../../../../b.ts", "/abs/b", "file:///b", "bb-plugin-x", "plugins/x/b",
] as const;

function matrix(): Tree[] {
  const trees: Tree[] = [];
  for (const file of FILES) {
    for (const specifier of SPECIFIERS) {
      for (const keyword of ["import", "import type"]) trees.push({ [file]: `${keyword} { a } from "${specifier}";\nexport const x = 1;` });
    }
  }
  return trees;
}

describe("T1409: разбор checkTree не меняет нарушения", () => {
  it("на всех фикстурах архитектурных тестов — тот же список, порядок и тексты", () => {
    const fixtures = golden.fixtures as unknown as [Tree, string[]][];
    expect(fixtures.length).toBe(1334);
    expect(fixtures.map(([tree]) => [tree, checkTree(tree)])).toStrictEqual(fixtures);
  });

  it("на переборе «файл × импорт × import type»", () => {
    expect(matrix().map((tree) => checkTree(tree))).toStrictEqual(golden.matrix);
  });

  it("на настоящем src", () => {
    expect(checkTree(loadTree(fileURLToPath(new URL("../..", import.meta.url))))).toStrictEqual([]);
  }, 60_000);
});
