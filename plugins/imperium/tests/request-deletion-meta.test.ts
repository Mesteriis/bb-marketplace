import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { REQUEST_META_RULES } from "../src/core/storage/delete-request-records.ts";
import { loadTree } from "./support/arch-fixtures.ts";

const WRITERS = new Set(["putMeta", "metaSet", "compareAndSetMeta", "writeMeta"]);

function keysOf(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const keys: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const [sql, args] = node.arguments;
      if (WRITERS.has(node.expression.getText(source)) && args) keys.push(args.getText(source));
      if (sql && /^["'`]\s*(?:(?:INSERT(?: OR \w+)?|REPLACE) INTO|UPDATE) meta\b/i.test(sql.getText(source))) {
        keys.push(args && ts.isArrayLiteralExpression(args) ? args.elements[0]?.getText(source) ?? "без параметров" : "SQL");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return keys;
}

it("новое место записи meta требует решения о принадлежности ключа", async () => {
  const tree = loadTree(fileURLToPath(new URL("..", import.meta.url)));
  const lines = Object.entries(tree)
    .filter(([file]) => !file.includes(".test.") && !file.includes("/migrations/"))
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([file, body]) => {
      const keys = keysOf(file, body);
      return keys.length ? [`${file}: ${keys.map(key => key.replace(/\s+/g, " ")).join(" | ")}`] : [];
    });
  await expect(lines.join("\n") + "\n").toMatchFileSnapshot("./fixtures/request-deletion-meta-writers.txt");
  const prefixes = REQUEST_META_RULES.flatMap(([, , names]) => [...names]);
  expect(prefixes).toEqual(expect.arrayContaining([
    "pipeline:introduction:", "pipeline:introduction-inventory:", "pipeline:introduction-wishes:", "review-idea:", "review-origin:",
    "pipeline:map-brief:", "pipeline:map-check:", "pipeline:map-refresh-plan:",
    "pipeline:scheme-base:", "pipeline:scheme-check:", "pipeline:scheme-whole:", "pipeline:scheme-advice:", "pipeline:scheme-map-deleted:", "pipeline:compose-basis:",
    "specialist:", "pipeline:whole-check:", "pipeline:change-intake:", "attempt-role:", "attempt-role-catalog:", "task_graph_rev:",
  ]));
  expect(prefixes).not.toContain("review-print:"); // Срок жизни отпечатка задаёт проект.
  expect(prefixes).not.toContain("code-graph:disabled:"); // Настройка построителя принадлежит машине.
  expect(new Set(prefixes).size).toBe(prefixes.length);
});
