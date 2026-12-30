// P3D-01c, проверка (5): в процессе один реестр операций, одна проверка прав, один `execute` и один диспетчер.
// Сторож читает синтаксическое дерево: комментарии, пробелы и переносы на него не влияют.
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { loadTree } from "./support/arch-fixtures.ts";

const APPLICATION = "src/composition/application.ts";
const ROOT = "src/composition/root.ts";
/** Фабрика → файл объявления, единственный файл использования и его форма (вызов либо передача значением). */
const FACTORIES: Readonly<Record<string, { readonly def: string; readonly home: string; readonly use: "call" | "value" }>> = {
  createOperationRegistry: { def: "src/core/application/registry.ts", home: APPLICATION, use: "call" },
  createApplication: { def: "src/core/application/execute.ts", home: APPLICATION, use: "call" },
  createPermissionGuard: { def: "src/core/application/permissions/guard.ts", home: APPLICATION, use: "call" },
  createDispatcher: { def: "src/core/orchestration/dispatcher/dispatcher.ts", home: "src/adapters/bb/imperium-start.ts", use: "call" },
  composeApplication: { def: APPLICATION, home: ROOT, use: "value" },
};
/** Модули фабрик: целиком (`* from`, `* as`, `import()`) их не берут — имя фабрики тогда в тексте не видно. */
const MODULES = new Set(Object.values(FACTORIES).map((factory) => factory.def));

type Role = "declaration" | "import" | "call" | "value";
interface Scan {
  /** Имя → файл → роли всех упоминаний: идентификатором или строкой. */
  readonly mentions: Record<string, Record<string, Role[]>>;
  readonly violations: string[];
}

function roleOf(node: ts.Node): Role {
  const parent = node.parent;
  if ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) && parent.name === node) return "declaration";
  if (ts.isImportSpecifier(parent) && parent.propertyName === undefined) return "import";
  return ts.isCallExpression(parent) && parent.expression === node ? "call" : "value";
}

/** Спецификатор модуля, который берут целиком. */
function wholeModuleOf(node: ts.Node): ts.Expression | undefined {
  if (ts.isExportDeclaration(node) && (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause))) return node.moduleSpecifier;
  if (ts.isImportDeclaration(node)) {
    const bindings = node.importClause?.namedBindings;
    return bindings !== undefined && ts.isNamespaceImport(bindings) ? node.moduleSpecifier : undefined;
  }
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
}

function visitNode(file: string, node: ts.Node, scan: Scan): void {
  if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && Object.hasOwn(FACTORIES, node.text)) {
    (scan.mentions[node.text]![file] ??= []).push(roleOf(node));
  }
  const spec = wholeModuleOf(node);
  if (spec !== undefined && ts.isStringLiteralLike(spec) && MODULES.has(posix.join(posix.dirname(file), spec.text).replace(/(\.ts)?$/, ".ts"))) {
    scan.violations.push(`${file}: весь модуль ${spec.text}`);
  }
  ts.forEachChild(node, (child) => visitNode(file, child, scan));
}

/** В файле объявления — только объявление; в файле использования — импорт без псевдонима и одно использование. */
function judge(name: string, byFile: Readonly<Record<string, Role[]>>): string[] {
  const { def, home, use } = FACTORIES[name]!;
  const violations = Object.keys(byFile).filter((file) => file !== def && file !== home).map((file) => `${file}: упоминание ${name} вне своих файлов`);
  for (const [file, expected] of [[def, ["declaration"]], [home, [use, "import"].sort()]] as const) {
    const found = [...(byFile[file] ?? [])].sort();
    if (found.join() !== expected.join()) violations.push(`${file}: ${name} — [${found.join(", ")}], нужно [${expected.join(", ")}]`);
  }
  return violations;
}

function check(tree: Readonly<Record<string, string>>): string[] {
  const scan: Scan = { mentions: Object.fromEntries(Object.keys(FACTORIES).map((name) => [name, {}])), violations: [] };
  for (const [file, source] of Object.entries(tree)) {
    if (/\.test\./.test(file) || !/\.tsx?$/.test(file)) continue;
    visitNode(file, ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true), scan);
  }
  for (const name of Object.keys(FACTORIES)) scan.violations.push(...judge(name, scan.mentions[name]!));
  return [...new Set(scan.violations)].sort();
}

const real = () => loadTree(fileURLToPath(new URL("..", import.meta.url)));

describe("единственный реестр по исходникам", () => {
  it("в src/** и server.ts каждая фабрика использована один раз на своём месте", () => {
    expect(check(real())).toEqual([]);
  });

  it.each([
    ["второй createApplication", "export const a = (d: any) => createApplication(d);", "src/adapters/bb/x.ts: упоминание createApplication вне своих файлов"],
    ["перенос строки перед скобкой и вызов через объект", "export const a = (m: any) => m.createDispatcher\n  ({});", "src/adapters/bb/x.ts: упоминание createDispatcher вне своих файлов"],
    ["импорт под другим именем", 'import { createOperationRegistry as make } from "../../core/application/registry.ts";\nexport const a = make;', "src/adapters/bb/x.ts: упоминание createOperationRegistry вне своих файлов"],
    ["реэкспорт имени", 'export { createPermissionGuard } from "../../core/application/permissions/guard.ts";', "src/adapters/bb/x.ts: упоминание createPermissionGuard вне своих файлов"],
    ["реэкспорт модуля целиком", 'export * from "../../core/application/registry.ts";', "src/adapters/bb/x.ts: весь модуль ../../core/application/registry.ts"],
    ["composeApplication вне корня", "export const a = (composeApplication: unknown) => composeApplication;", "src/adapters/bb/x.ts: упоминание composeApplication вне своих файлов"],
  ])("проба: %s краснит сторож", (_label, source, violation) => {
    expect(check({ ...real(), "src/adapters/bb/x.ts": source })).toEqual([violation]);
  });

  // Обходы из ревью T1369: вызов не виден в тексте, но имя фабрики (или весь модуль) упомянуто.
  const from = '"../../core/application/execute.ts"';
  it.each([
    ["псевдоним переменной", `import { createApplication } from ${from};\nconst mk = createApplication;\nexport const a = (d: any) => mk(d);`],
    ["передача значением", `import { createApplication } from ${from};\nexport const a = (use: any) => use(createApplication);`],
    ["вызов через call", "export const a = (createApplication: any, d: any) => createApplication.call(null, d);"],
    ["вызов в скобках", "export const a = (m: any, d: any) => (m.createApplication)(d);"],
    ["утверждение не-null", "export const a = (m: any, d: any) => m.createApplication!(d);"],
    ["доступ по строковому ключу", 'export const a = (m: any, d: any) => m["createApplication"](d);'],
    ["ключ шаблонной строкой", "export const a = (m: any, d: any) => m[`createApplication`](d);"],
    ["разбор динамического импорта", `export const a = async () => { const { createApplication: mk } = await import(${from}); return mk; };`],
    ["экспорт под другим именем через const", "export const a = (createApplication: any) => { const mk = createApplication; return mk; };"],
  ])("проба: %s краснит сторож", (_label, source) => {
    expect(check({ ...real(), "src/adapters/bb/x.ts": source })).toContain("src/adapters/bb/x.ts: упоминание createApplication вне своих файлов");
  });

  it.each([
    ["export * as", `export * as m from ${from};`],
    ["import * as", `import * as m from ${from};\nexport const a = m;`],
    ["динамический импорт целиком", `export const a = () => import(${from});`],
  ])("проба: весь модуль фабрики через %s краснит сторож", (_label, source) => {
    expect(check({ ...real(), "src/adapters/bb/x.ts": source })).toEqual(["src/adapters/bb/x.ts: весь модуль ../../core/application/execute.ts"]);
  });

  it("проба: composeApplication строковым ключом краснит сторож", () => {
    expect(check({ ...real(), "src/adapters/bb/x.ts": 'export const a = (m: any) => m["composeApplication"];' }))
      .toEqual(["src/adapters/bb/x.ts: упоминание composeApplication вне своих файлов"]);
  });

  it.each([
    ["второй composeApplication в корне", "src/composition/root.ts", "\nexport const second = composeApplication;\n"],
    ["псевдоним в своём файле фабрики", "src/composition/application.ts", "\nexport const mk = createApplication;\n"],
    ["второй вызов в доме диспетчера", "src/adapters/bb/imperium-start.ts", "\nexport const again = (d: any) => createDispatcher(d);\n"],
  ])("проба: %s краснит сторож", (_label, file, extra) => {
    const tree = real();
    expect(check({ ...tree, [file]: tree[file] + extra })).not.toEqual([]);
  });

  it("упоминание в комментарии не считается", () => {
    expect(check({ ...real(), "src/adapters/bb/x.ts": "// composeApplication, createApplication(\n/* createDispatcher */ export const a = 1;" })).toEqual([]);
  });
});

describe("server.ts (проверка (6))", () => {
  const source = () => ts.createSourceFile("server.ts", real()["server.ts"]!, ts.ScriptTarget.Latest, true);

  it("регистраций ровно две, по порядку: ядро Rust, затем корень композиции", () => {
    const registrations: string[] = [];
    const imports: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) imports.push((node.moduleSpecifier as ts.StringLiteral).text);
      if (ts.isVariableDeclaration(node) && node.name.getText() === "registrations" && node.initializer !== undefined && ts.isArrayLiteralExpression(node.initializer)) {
        registrations.push(...node.initializer.elements.map((element) => element.getText()));
      }
      ts.forEachChild(node, visit);
    };
    visit(source());
    expect(registrations).toEqual([
      '{ name: "rust-core", register: (bb: BbPluginApi) => composeRustCore(bb, coreRegistrations) }',
      '{ name: "imperium", register: registerImperium }',
    ]);
    expect(imports.filter((from) => from.includes("composition"))).toEqual([
      // Ядро графа подключается строкой в перечне регистраций ядра Rust (К6, T1575).
      "./src/composition/graph-core.ts", "./src/composition/registrations.ts", "./src/composition/root.ts", "./src/composition/rust-core.ts",
    ]);
  });
});
