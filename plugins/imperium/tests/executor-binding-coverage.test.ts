// P3D-11 (8): попытка без связи с исполнителем не создаётся. Проверяется по исходникам: мест вставки в `execution_attempt`
// вне тестов ровно три, и каждое зовёт закрепление (`pin`) в той же функции. Новое место — сюда и с закреплением.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const INSERT = /\b(?:INSERT(?:\s+OR\s+\w+)?|REPLACE)\s+INTO\s+["`[]?execution_attempt\b/i;

const callsPin = (node: ts.Node): boolean =>
  (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "pin") || (ts.forEachChild(node, (child) => callsPin(child) || undefined) ?? false);

function sqlText(node: ts.Node, source: ts.SourceFile): string {
  if (ts.isStringLiteralLike(node)) return node.text;
  return ts.isTemplateExpression(node) ? node.getText(source) : "";
}

/** Места вставки: файл и есть ли вызов закрепления в ближайшей охватывающей функции. */
function places(file: string, text: string): { file: string; pinned: boolean }[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: { file: string; pinned: boolean }[] = [];
  const visit = (node: ts.Node, scope: ts.Node | undefined): void => {
    const inner = ts.isFunctionLike(node) ? node : scope;
    if (INSERT.test(sqlText(node, source))) found.push({ file, pinned: inner !== undefined && callsPin(inner) });
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, undefined);
  return found;
}

describe("создание попытки всегда закрепляет исполнителя", () => {
  it("в src вне тестов — три места, все с закреплением", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .flatMap((file) => places(file, readFileSync(join(SRC, file), "utf8")))
      .sort((a, b) => a.file.localeCompare(b.file));
    expect(found).toEqual([
      { file: "core/application/ops/task.ts", pinned: true },
      { file: "core/orchestration/dispatch/launch-records.ts", pinned: true },
      { file: "core/orchestration/pipeline/requeue.ts", pinned: true },
    ]);
  });

  const SQL = 'tx.run("INSERT INTO execution_attempt (id) VALUES (?)");';
  it.each<[string, string, boolean[]]>([
    ["третье место без закрепления", `function add(tx) { ${SQL} }`, [false]],
    ["другой регистр и переносы", "function add(tx) { tx.run(`insert  into\nexecution_attempt values (1)`); }", [false]],
    ["REPLACE", "function add(tx) { tx.run('INSERT OR REPLACE INTO execution_attempt values (1)'); }", [false]],
    ["закрепление в соседней функции не считается", `function add(tx) { ${SQL} } function other(pin) { pin(); }`, [false]],
    ["вставка вне функции", SQL, [false]],
    ["с закреплением", `function add(tx, pin) { ${SQL} pin(tx); }`, [true]],
  ])("%s", (_name, source, pinned) => {
    expect(places("x.ts", source).map((place) => place.pinned)).toEqual(pinned);
  });
});
