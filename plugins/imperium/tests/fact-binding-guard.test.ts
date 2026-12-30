// P3B-13 (ревью T1453, п. 2): реестр принимает под защищённое имя всё, что привязано `bindFactHandler`, поэтому привязывать
// вправе ровно одно место — обёртка фактов. Проверяется по исходникам: каждое упоминание имени в `src`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const NAME = "bindFactHandler";

const mentioned = (node: ts.Node): boolean => (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === NAME;

/** Чем является упоминание: импортом, объявлением, вызовом в названной функции либо иным. */
function kindOf(node: ts.Node, within: string): string {
  const { parent } = node;
  if (ts.isImportSpecifier(parent)) return "import";
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return "declaration";
  return ts.isCallExpression(parent) && parent.expression === node ? `call in ${within}` : "other";
}

const functionName = (node: ts.Node): string | undefined => (ts.isFunctionDeclaration(node) ? node.name?.text : undefined);

/** Упоминания имени в файле: идентификатор (импорт, переименование, вызов, доступ через модуль) либо строка с ним. */
function mentions(file: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node, owner: string): void => {
    const within = functionName(node) ?? owner;
    if (mentioned(node)) found.push(`${file}: ${kindOf(node, within)}`);
    ts.forEachChild(node, (child) => visit(child, within));
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), "module");
  return found;
}

const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .sort();

describe("привязка обёртки фактов", () => {
  it("объявлена в реестре, импортирована и вызвана только обёрткой фактов", () => {
    expect(sources.flatMap((file) => mentions(file, readFileSync(join(SRC, file), "utf8")))).toEqual([
      "core/application/ops/register.ts: import",
      "core/application/ops/register.ts: call in factHandler",
      "core/application/registry.ts: declaration",
    ]);
  });

  it.each<[string, string, string[]]>([
    ["второй вызов рядом с обёрткой", `function sneak(h) { return bindFactHandler(h, {}); }`, ["x.ts: call in sneak"]],
    ["переименованный импорт", `import { bindFactHandler as bind } from "./registry.ts"; bind(h, {});`, ["x.ts: import"]],
    ["доступ через модуль", `import * as r from "./registry.ts"; r.bindFactHandler(h, {});`, ["x.ts: other"]],
    ["доступ строкой", `import * as r from "./registry.ts"; r["bindFactHandler"](h, {});`, ["x.ts: other"]],
    ["перевыдача", `export { bindFactHandler } from "./registry.ts";`, ["x.ts: other"]],
    ["значением", `const bind = bindFactHandler;`, ["x.ts: other"]],
  ])("нарушитель виден: %s", (_name, text, expected) => {
    expect(mentions("x.ts", text)).toEqual(expected);
  });
});
