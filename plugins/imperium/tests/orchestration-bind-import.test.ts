// P3D-03 (T294 Р3-2, R-05 T322): `bindInTx` принимает источник `spawn_response` и обходит проверки принадлежности. Любое упоминание идентификатора
// в продуктовом коде вне `dispatch/registry.ts` и `dispatch/spawn-flow.ts` — нарушение (именованный импорт, `import * as`, реэкспорт, доступ по строке,
// динамический импорт). Обработчики событий и сверка идут через `bindObservedThread` (event | reconcile). Тесты (`*.test.ts`) не проверяются.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const OWNERS = ["src/core/orchestration/dispatch/registry.ts", "src/core/orchestration/dispatch/spawn-flow.ts"];
const MENTION = /\bbindInTx\b/;
/** Пространство имён или реэкспорт всего `registry` — путь к `bindInTx` без упоминания имени. */
const REGISTRY_PATH = String.raw`["'](?:[^"']*\/)?registry(?:\.ts)?["']`;
const NAMESPACE = new RegExp(String.raw`\bimport\s*\*\s*as\s+\w+\s+from\s*${REGISTRY_PATH}|export\s*\*\s*(?:as\s+\w+\s+)?from\s*${REGISTRY_PATH}|\bimport\s*\(\s*${REGISTRY_PATH}`);

/** Нарушения в виртуальном дереве «путь → исходник»: пути вне владельцев и тестов, где есть упоминание или обход. */
export function violations(tree: Readonly<Record<string, string>>): string[] {
  return Object.entries(tree)
    .filter(([path]) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) && !OWNERS.includes(path))
    .filter(([, source]) => { const code = stripComments(source); return MENTION.test(code) || NAMESPACE.test(code); })
    .map(([path]) => path);
}

describe("bindInTx закрыт для чужих модулей", () => {
  it("в реальном дереве src вне registry.ts и spawn-flow.ts упоминаний и обходов нет", () => {
    const tree: Record<string, string> = {};
    for (const f of walk(join(root, "src"))) tree[relative(root, f)] = readFileSync(f, "utf8");
    expect(violations(tree)).toEqual([]);
    expect(MENTION.test(stripComments(tree[OWNERS[1] as string] ?? ""))).toBe(true);
  });

  it.each([
    ["M1 именованный импорт", 'import { bindInTx, readDispatch } from "./registry.ts";\nbindInTx(tx, d, o);'],
    ["M2 импорт пространства имён", 'import * as reg from "./registry.ts";\nreg.bindInTx(tx, d, o);'],
    ["M2 пространство имён без упоминания имени", 'import * as reg from "./registry.ts";\nObject.values(reg);'],
    ["M3 реэкспорт по имени", 'export { bindInTx } from "./registry.ts";'],
    ["M3 реэкспорт всего", 'export * from "./registry.ts";'],
    ["доступ по строке", 'const f = reg["bindInTx"];'],
    ["динамический импорт", 'const m = await import("./registry.ts");'],
    ["S-10 вложенный каталог", 'import * as r from "../registry.ts";'],
    ["S-10 без расширения", 'import * as r from "../../dispatch/registry";'],
    ["S-10 динамический из вложенного", 'const m = await import("../registry.ts");'],
    ["импорт типа", 'import type { bindInTx } from "./registry.ts";'],
  ])("фикстура %s ловится", (_name, source) => {
    expect(violations({ "src/core/orchestration/dispatch/reconcile.ts": source })).toEqual(["src/core/orchestration/dispatch/reconcile.ts"]);
  });

  it("фикстуры: владельцы, тесты, комментарии и именованный импорт других функций не нарушение", () => {
    expect(violations({ [OWNERS[0] as string]: "export function bindInTx() {}", [OWNERS[1] as string]: 'import { bindInTx } from "./registry.ts";' })).toEqual([]);
    expect(violations({ "src/core/orchestration/dispatch/x.test.ts": 'import { bindInTx } from "./registry.ts";' })).toEqual([]);
    expect(violations({ "src/core/orchestration/dispatch/x.ts": '// bindInTx — только spawn-flow\n/* bindInTx */\nimport { bindObservedThread } from "./registry.ts";' })).toEqual([]);
  });
});
