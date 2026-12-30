// P4-02b (8): экраны не показывают время мимо настройки пояса — в src/ui нет вызова formatDate без пояса.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Calls of `formatDate` (also under an import alias or as a property) with fewer than two arguments. */
function zonelessCalls(source: string, file = "x.tsx"): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = new Set(["formatDate"]);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) && node.propertyName?.getText() === "formatDate") names.add(node.name.getText());
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
      if (names.has(name) && node.arguments.length < 2) found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.pos).line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [join(dir, entry.name)] : [],
  );

describe("сторож пояса", () => {
  it.each([
    ["formatDate(at.getTime());"],
    ['import { formatDate as show } from "./format.ts";\nshow(1);'],
    ["format.formatDate(1);"],
    ["const s = `${formatDate(now)}`;"],
  ])("ловит: %s", (source) => {
    expect(zonelessCalls(source)).toHaveLength(1);
  });
  it("вызов с поясом и объявление функции не ловятся", () => {
    expect(zonelessCalls('formatDate(1, zone);\nexport function formatDate(ms: number, tz = "x") {}')).toEqual([]);
  });
  it("в src/ui нет вызова formatDate без пояса", () => {
    const root = join(process.cwd(), "src/ui");
    const files = sources(root);
    expect(files.length).toBeGreaterThan(10);
    expect(files.flatMap((file) => zonelessCalls(readFileSync(file, "utf8"), relative(root, file)))).toEqual([]);
  });
});
