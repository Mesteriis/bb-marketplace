// P3B-05d (05d-1): в рабочем коде субъекта не собирают литералом. Разбор синтаксиса, а не поиск текста.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

/** Строки вызовов `x.execute(raw, {…})` — в том числе под приведением, `satisfies` и скобками. */
function literalArguments(source: string): number[] {
  const file = ts.createSourceFile("probe.ts", source, ts.ScriptTarget.Latest, true);
  const unwrap = (node: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)
      ? unwrap(node.expression)
      : node;
  const found: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "execute") {
      const subject = node.arguments[1];
      if (subject !== undefined && ts.isObjectLiteralExpression(unwrap(subject))) found.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * Строки литералов агента с каналом не `tool` — `{ kind: "agent", via }` и `{ ...agent(…), via }`. Транспорт таких не
 * выдаёт; пока прежний путь литерал принимает, их отсутствие в тестах держит этот разбор (T1401).
 */
function offChannelAgents(source: string): number[] {
  const file = ts.createSourceFile("probe.ts", source, ts.ScriptTarget.Latest, true);
  const found: number[] = [];
  const named = (node: ts.ObjectLiteralExpression, name: string) => node.properties.find((p) => p.name?.getText(file) === name);
  const text = (p: ts.ObjectLiteralElementLike | undefined) =>
    p !== undefined && ts.isPropertyAssignment(p) && ts.isStringLiteralLike(p.initializer) ? p.initializer.text : undefined;
  const spreadsAgent = (p: ts.ObjectLiteralElementLike) =>
    ts.isSpreadAssignment(p) && ts.isCallExpression(p.expression) && /^(agent|kitAgent)$/.test(p.expression.expression.getText(file));
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const via = named(node, "via");
      const isAgent = text(named(node, "kind")) === "agent" || node.properties.some(spreadsAgent);
      if (isAgent && via !== undefined && text(via) !== "tool") found.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const ROOT = join(import.meta.dirname, "..");
const BOUNDARY = "core/application/transports/actor-resolution.ts";
const parsed = (source: string) => ts.createSourceFile("probe.ts", source, ts.ScriptTarget.Latest, true);
const lineOf = (file: ts.SourceFile, node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;

/** Строки приведений к типу свидетельства канала — `as` и `<T>`, в том числе внутри обёрток типа. */
function evidenceCasts(source: string): number[] {
  const file = parsed(source);
  const found: number[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && /\bChannelEvidence\b/.test(node.type.getText(file))) found.push(lineOf(file, node));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const boundaryModule = (specifier: ts.Expression): boolean => /actor-resolution/.test(specifier.getText());
const factoryNamed = (elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>): boolean =>
  elements.some((e) => !e.isTypeOnly && (e.propertyName ?? e.name).text === "createSubjectBoundary");

function exportsFactory(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly || node.moduleSpecifier === undefined) return false;
  const clause = node.exportClause;
  return clause === undefined || ts.isNamespaceExport(clause) ? boundaryModule(node.moduleSpecifier) : factoryNamed(clause.elements);
}

function importsFactory({ importClause: clause, moduleSpecifier }: ts.ImportDeclaration): boolean {
  if (clause === undefined || clause.isTypeOnly || clause.namedBindings === undefined) return false;
  return ts.isNamespaceImport(clause.namedBindings) ? boundaryModule(moduleSpecifier) : factoryNamed(clause.namedBindings.elements);
}

const namesFactory = (node: ts.ImportDeclaration | ts.ExportDeclaration): boolean =>
  (ts.isExportDeclaration(node) ? exportsFactory(node) : importsFactory(node));

/** Динамический импорт модуля границы: фабрику из него достают мимо объявлений импорта. */
const loadsBoundary = (node: ts.Node): boolean =>
  ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.some(boundaryModule);

/** Строки импорта значения фабрики границы и строки её вызова. */
function factoryUses(source: string): { imports: number[]; calls: number[] } {
  const file = parsed(source);
  const found = { imports: [] as number[], calls: [] as number[] };
  const visit = (node: ts.Node): void => {
    if (((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && namesFactory(node)) || loadsBoundary(node)) found.imports.push(lineOf(file, node));
    if (ts.isCallExpression(node) && node.expression.getText(file).split(".").pop() === "createSubjectBoundary") found.calls.push(lineOf(file, node));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Обращения к внутренним способностям границы — по символу интерфейса `SubjectBoundary`, а не по имени метода. */
function capabilityUses(program: ts.Program, files: readonly string[]): string[] {
  const checker = program.getTypeChecker();
  const declared = (symbol: ts.Symbol | undefined) =>
    (symbol?.declarations ?? []).some((d) => ts.isInterfaceDeclaration(d.parent) && d.parent.name.text === "SubjectBoundary");
  const capability = (name: string) => name === "automation" || name === "peer";
  const byName = (node: ts.PropertyAccessExpression) => capability(node.name.text) && declared(checker.getSymbolAtLocation(node.name));
  const byPattern = (node: ts.BindingElement, file: ts.SourceFile) => {
    const member = (node.propertyName ?? node.name).getText(file).replace(/^\[?["']|["']\]?$/g, "");
    return capability(member) && declared(checker.getTypeAtLocation(node.parent).getProperty(member));
  };
  // Индекс: литерал называет способность, невычислимое имя на самой границе может назвать любую.
  const byIndex = (node: ts.ElementAccessExpression) => {
    const type = checker.getTypeAtLocation(node.expression);
    const key = node.argumentExpression;
    if (!ts.isStringLiteralLike(key)) return type.getSymbol()?.name === "SubjectBoundary";
    return capability(key.text) && declared(type.getProperty(key.text));
  };
  const reaches = (node: ts.Node, file: ts.SourceFile): boolean => {
    if (ts.isPropertyAccessExpression(node)) return byName(node);
    if (ts.isElementAccessExpression(node)) return byIndex(node);
    return ts.isBindingElement(node) && byPattern(node, file);
  };
  return matching(program, files, reaches);
}

/** Единственный файл, где способности связываются с именами. */
const BINDING = "composition/application.ts";
const outsideBinding = (root: string, files: readonly string[]): string[] => files.filter((path) => relative(root, path) !== BINDING);

/** Строки `путь:строка` узлов программы, удовлетворяющих условию. */
function matching(program: ts.Program, files: readonly string[], condition: (node: ts.Node, file: ts.SourceFile) => boolean): string[] {
  const found: string[] = [];
  for (const path of files) {
    const file = program.getSourceFile(path)!;
    const visit = (node: ts.Node): void => {
      if (condition(node, file)) found.push(`${path}:${lineOf(file, node)}`);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

/** Свидетельство по типу: каждая часть объединения (кроме `undefined`) несёт его бренд. */
function isEvidence(type: ts.Type): boolean {
  const parts = (type.isUnion() ? type.types : [type]).filter((part) => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) === 0);
  return parts.length > 0 && parts.every((part) => part.getProperties().some((p) => String(p.escapedName).startsWith("__@evidenceBrand")));
}

/** Приведения к свидетельству по типам: псевдоним, часть объединения, `as never` и `as any` там, где ждут свидетельство. */
function typedCasts(program: ts.Program, files: readonly string[]): string[] {
  const checker = program.getTypeChecker();
  return matching(program, files, (node) => {
    if (!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) return false;
    const target = checker.getTypeFromTypeNode(node.type);
    const escapes = (target.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)) !== 0;
    const asked = escapes ? checker.getContextualType(node) : target;
    return asked !== undefined && isEvidence(asked);
  });
}

const OPTIONS: ts.CompilerOptions = {
  strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowImportingTsExtensions: true, noEmit: true,
};

/** Программа из файлов в памяти: проба разбора по символам. */
function virtualProgram(files: Readonly<Record<string, string>>): ts.Program {
  const host = ts.createCompilerHost(OPTIONS);
  const real = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, ...rest) =>
    name in files ? ts.createSourceFile(name, files[name]!, version, true) : real(name, version, ...rest);
  host.fileExists = (name) => name in files || ts.sys.fileExists(name);
  host.readFile = (name) => files[name] ?? ts.sys.readFile(name);
  host.directoryExists = (name) => Object.keys(files).some((file) => file.startsWith(`${name}/`)) || ts.sys.directoryExists(name);
  return ts.createProgram(Object.keys(files), OPTIONS, host);
}

let built: ts.Program | undefined;
/** Программа рабочего кода — одна на разборы по типам. */
const sourceProgram = (): ts.Program => (built ??= ts.createProgram(production(SRC), OPTIONS));

const sources = () => production(SRC).map((path) => ({ path, name: relative(SRC, path), text: readFileSync(path, "utf8") }));

describe("граница субъекта в рабочем коде (P3B-05d)", () => {
  it("(2) разбор находит приведение в любой форме", () => {
    const probe = `const a = x as ChannelEvidence;
const b = x as unknown as ChannelEvidence;
const c = <ChannelEvidence>x;
const d = x as Extract<ChannelEvidence, { channel: "cli" }>;
const e: ChannelEvidence = issue();`;
    expect(evidenceCasts(probe)).toEqual([1, 2, 3, 4]);
  });

  it("(2) приведения: в src — только в файле границы, в тестах — только в тестовом конструкторе", () => {
    expect(sources().filter((f) => evidenceCasts(f.text).length > 0).map((f) => f.name)).toEqual([BOUNDARY]);
    const checked = [...tests(SRC), ...tests(import.meta.dirname), ...production(join(import.meta.dirname, "support"))]
      .filter((path) => path !== import.meta.filename);
    expect(checked.filter((path) => evidenceCasts(readFileSync(path, "utf8")).length > 0).map((path) => relative(ROOT, path)))
      .toEqual(["tests/support/ops-kit.ts"]);
  });

  it("(5) разбор находит импорт значения фабрики и не трогает импорт типа", () => {
    const probe = `import { createSubjectBoundary } from "./actor-resolution.ts";
import type { createSubjectBoundary as T } from "./actor-resolution.ts";
import { type SubjectBoundary, createSubjectBoundary as make } from "./actor-resolution.ts";
import * as boundary from "../transports/actor-resolution.ts";
export { createSubjectBoundary } from "./actor-resolution.ts";
import type { SubjectBoundary as B } from "./actor-resolution.ts";`;
    expect(factoryUses(probe).imports).toEqual([1, 3, 4, 5]);
    expect(factoryUses(`const m = await import("../transports/actor-resolution.ts");
type T = typeof import("../transports/actor-resolution.ts");
await import("./other.ts");`).imports).toEqual([1]);
  });

  it("(5) фабрику импортирует только композиция, вызов в src один", () => {
    const outside = sources().filter((f) => !f.name.startsWith("composition/") && factoryUses(f.text).imports.length > 0);
    expect(outside.map((f) => f.name)).toEqual([]);
    expect(sources().flatMap((f) => factoryUses(f.text).calls.map(() => f.name))).toEqual(["composition/application.ts"]);
  });

  it("(14) разбор по символам находит вызов и разбор объекта, чужой одноимённый метод не трогает", () => {
    const program = virtualProgram({
      "/probe/boundary.ts": `export interface SubjectBoundary { automation(policy: string): void; peer(nodeId: string): void; }`,
      "/probe/use.ts": `import type { SubjectBoundary } from "./boundary.ts";
declare const b: SubjectBoundary;
declare const other: { peer(id: string): void };
b.automation("scheduler");
const { peer } = b;
other.peer("n");
b["automation"]("scheduler");
declare const name: "automation" | "peer";
b[name]("x");
other["peer"]("n");`,
    });
    expect(capabilityUses(program, ["/probe/use.ts"])).toEqual(["/probe/use.ts:4", "/probe/use.ts:5", "/probe/use.ts:7", "/probe/use.ts:9"]);
  });

  it("(14) вызов из другого файла композиции назван, из файла связывания — нет", () => {
    const call = `import type { SubjectBoundary } from "../boundary.ts";
export const bind = (b: SubjectBoundary) => b.automation("scheduler");`;
    const files = ["/probe/composition/application.ts", "/probe/composition/projects.ts"];
    const program = virtualProgram({
      "/probe/boundary.ts": `export interface SubjectBoundary { automation(policy: string): void; peer(credential: unknown): void; }`,
      ...Object.fromEntries(files.map((file) => [file, call])),
    });
    expect(capabilityUses(program, outsideBinding("/probe", files))).toEqual(["/probe/composition/projects.ts:2"]);
  });

  // P3B-05c (выход (1)): связывает способности один файл; какие имена он связывает — `transports-source.test.ts`.
  it("(14) внутренние способности вызываются только в файле связывания", () => {
    expect(capabilityUses(sourceProgram(), outsideBinding(SRC, production(SRC)))).toEqual([]);
  }, 60_000);

  it("(2) разбор по типам находит псевдоним, часть объединения и `as never` на месте свидетельства", () => {
    const program = virtualProgram({
      "/probe/evidence.ts": `declare const evidenceBrand: unique symbol;
export type ChannelEvidence = { readonly [evidenceBrand]: true } & ({ readonly channel: "cli" } | { readonly channel: "rpc" });`,
      "/probe/use.ts": `import type { ChannelEvidence } from "./evidence.ts";
type Alias = ChannelEvidence;
declare const x: unknown;
declare function take(evidence: ChannelEvidence | undefined): void;
export const a = x as Alias;
export const b = x as Extract<Alias, { channel: "cli" }>;
take(x as never);
take(x as any);
declare function count(n: number): void;
count(x as never);
export const c = x as string;`,
    });
    expect(typedCasts(program, ["/probe/use.ts"])).toEqual(["/probe/use.ts:5", "/probe/use.ts:6", "/probe/use.ts:7", "/probe/use.ts:8"]);
  });

  it("(2) по типам: приведения в src — только в файле границы", () => {
    const files = typedCasts(sourceProgram(), production(SRC)).map((at) => relative(SRC, at.slice(0, at.lastIndexOf(":"))));
    expect([...new Set(files)]).toEqual([BOUNDARY]);
  }, 60_000);
});

const tests = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "support" ? [] : tests(path);
    return /\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

const production = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return production(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

describe("субъект-литерал в execute", () => {
  it("разбор находит литерал в любой обёртке и не трогает переменную", () => {
    const probe = `app.execute(raw, { kind: "user" });
app.execute(raw, ({ kind: "user" }) as ResolvedActor);
app.execute(raw, subject);
deps.application.execute(raw, { ...actor } satisfies ResolvedActor);
other.run(raw, { kind: "user" });`;
    expect(literalArguments(probe)).toEqual([1, 2, 4]);
  });

  it("в src вне файлов тестов таких вызовов нет", () => {
    const files = production(SRC);
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((file) => literalArguments(readFileSync(file, "utf8")).length > 0)).toEqual([]);
  });
});

describe("агент на чужом канале в тестах", () => {
  it("разбор находит такой литерал и не трогает канал `tool` и пользователя", () => {
    const probe = `run({ kind: "agent", id: "a", via: "cli" });
run({ ...agent("d"), via });
run({ ...kitAgent("d"), via: "scheduler" });
run({ kind: "agent", id: "a", via: "tool" });
run({ kind: "user", id: "u", via: "cli" });
run({ ...agent("d"), assurance: "A0" });`;
    expect(offChannelAgents(probe)).toEqual([1, 2, 3]);
  });

  it("вне tests/support таких литералов нет", () => {
    const files = [...tests(SRC), ...tests(import.meta.dirname)];
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((file) => offChannelAgents(readFileSync(file, "utf8")).length > 0)).toEqual([]);
  });
});
