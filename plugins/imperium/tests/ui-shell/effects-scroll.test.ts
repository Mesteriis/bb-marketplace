// D1067: в Chrome 153 `scrollIntoView` и соседи отдают Promise. Стрелка эффекта без фигурных скобок вернула бы его React как
// функцию очистки: при размонтировании React зовёт не функцию, и панель пустеет. Сторож узкий: остальные краткие эффекты
// (focus, connect) возвращают то, что и должны.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const EFFECTS = new Set(["useEffect", "useLayoutEffect"]);
const SCROLLS = new Set(["scrollIntoView", "scrollTo", "scrollBy", "scroll"]);

const nameOf = (callee: ts.Expression): string =>
  ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";

const scrolls = (node: ts.Node): boolean =>
  (ts.isCallExpression(node) && SCROLLS.has(nameOf(node.expression))) || (ts.forEachChild(node, (child) => scrolls(child) || undefined) ?? false);

/** Lines of effects whose braceless arrow returns what a scroll call gives. */
function returnedScrolls(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && EFFECTS.has(nameOf(node.expression))) {
      const effect = node.arguments[0];
      if (effect !== undefined && ts.isArrowFunction(effect) && !ts.isBlock(effect.body) && scrolls(effect.body)) {
        found.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return found;
}

const sources = (): string[] => ["app.tsx", ...readdirSync(join(ROOT, "src/ui"), { recursive: true, encoding: "utf8" })
  .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path)).map((path) => join("src/ui", path))];

describe("эффект не отдаёт React результат прокрутки (D1067)", () => {
  it("сторож видит прокрутку без скобок в любом виде и не трогает остальное", () => {
    const bad = [
      "useEffect(() => box.current?.scrollIntoView?.({ block: \"start\" }), []);",
      "useLayoutEffect(() => (open ? list.scrollTo(0, 0) : undefined), [open]);",
      "React.useEffect(() => window.scrollBy(0, 1));",
      "useEffect(() => node.scroll({ top: 0 }), []);",
    ];
    const good = [
      "useEffect(() => { box.current?.scrollIntoView?.({ block: \"start\" }); }, []);",
      "useEffect(() => note.current?.focus(), []);",
      "useEffect(() => persistence?.connect(), [persistence]);",
      "useEffect(() => forget, []);",
    ];
    expect(bad.map((code) => returnedScrolls("a.tsx", code))).toEqual(bad.map(() => ["a.tsx:1"]));
    expect(good.flatMap((code) => returnedScrolls("a.tsx", code))).toEqual([]);
  });

  it("в app.tsx и src/ui таких эффектов нет", () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(80);
    expect(files.flatMap((path) => returnedScrolls(path, readFileSync(join(ROOT, path), "utf8")))).toEqual([]);
  });
});
