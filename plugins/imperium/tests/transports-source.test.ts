// P3B-05 (T1252 п.1 и п.3): то, что проверяется по исходникам. Обработчик ожидающей операции не может появиться при заглушке
// вместо схемы, а уровень доверия среди транспортов назначает только разрешатель субъекта.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { EXPOSURE, PENDING_OPERATIONS } from "../src/core/application/transports/exposure.ts";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const TRANSPORTS = join(SRC, "core/application/transports");

const sources = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  .map((file) => join(dir, file));

/** Весь код плагина вне транспортов: обработчик или приведение типа могут появиться в адаптере, оркестрации, федерации. */
const outside = () => sources(SRC).filter((file) => !file.startsWith(TRANSPORTS));
const holding = (files: string[], needle: string) => files.filter((file) => readFileSync(file, "utf8").includes(needle))
  .map((file) => file.slice(SRC.length));

/** Где регистрируются операции: здесь считается любое имя, и вне таблицы транспортов тоже. */
const HANDLERS = ["core/application/", "composition/"].map((dir) => join(SRC, dir));

/**
 * Имена, под которыми операции регистрируются: `name: "…"` в наборах определений и `registerOperation("…"`. В остальном
 * коде имя без точки — не операция (так названы инструменты), если его нет в таблице.
 */
function registered(): string[] {
  const found = outside().flatMap((file) => {
    const strict = HANDLERS.some((dir) => file.startsWith(dir));
    return [...readFileSync(file, "utf8").matchAll(/(?:\bname:\s*|registerOperation\(\s*)"([a-z_]+(?:\.[a-z_]+)*)"/g)]
      .map((m) => m[1]!)
      .filter((name) => strict || name.includes(".") || Object.hasOwn(EXPOSURE, name));
  });
  return [...new Set(found)].sort();
}

describe("исходники транспортов", () => {
  it("обработчики есть ровно у этих операций", () => {
    expect(registered()).toStrictEqual([
      "attempt.start", "campaign.create", "campaign.finish", "campaign.pause", "campaign.resume", "change.analyze", "change.create", "change.decide", "check.run", "context.request", "criteria.modify", "effects.release", "freeze_new", "launch.settings.set", "launch.unfreeze", "node.admit_local", "pipeline.archive", "pipeline.copy", "pipeline.create", "pipeline.run.accept", "pipeline.run.choose", "pipeline.run.create", "pipeline.run.delete", "pipeline.run.delete.selected", "pipeline.run.pause", "pipeline.run.repeat", "pipeline.run.resume", "pipeline.run.return", "pipeline.run.start", "pipeline.run.stop", "pipeline.run.update", "pipeline.save", "profile.archive", "profile.create", "profile.edit", "profile.publish", "profile.trial", "profile.validate", "project.bind", "project.introduce", "project.scheme.compose", "project.unbind", "question.answer", "request_stop", "result.report", "review.reject", "review.request", "review.verify", "role.copy", "role.create", "role.resources.set", "role.save", "task.accept", "task.archive", "task.assign",
      "task.cancel", "task.create", "task.dependency_add", "task.dependency_replace", "task.estimate.get", "task.estimate.set", "task.pause", "task.resume", "task.transition",
      "task.update", "team.limits.set", "view.filter", "view.history", "view.search",
    ]);
  });

  it("ни у одной ожидающей операции обработчика нет: появился — заглушку заменяют схемой и убирают из списка", () => {
    expect(registered().filter((name) => Object.hasOwn(PENDING_OPERATIONS, name))).toStrictEqual([]);
  });

  it("охват: весь src, включая адаптеры и оркестрацию", () => {
    const files = outside().map((file) => file.slice(SRC.length));
    for (const dir of ["adapters/", "core/orchestration/", "core/application/ops/", "composition/", "ui/"]) {
      expect(files.some((file) => file.startsWith(dir)), dir).toBe(true);
    }
  });

  it("уровень не называет ни один транспорт: его ставит только функция установления", () => {
    expect(holding(sources(TRANSPORTS), "assurance:")).toStrictEqual([]);
    expect(readFileSync(`${SRC}core/application/subject.ts`, "utf8")).toContain("assurance:");
  });

  it("приведения к свидетельству нет нигде, кроме границы субъекта; прежнего типа субъекта нет", () => {
    expect(holding(sources(SRC), "as unknown as ChannelEvidence")).toStrictEqual(["core/application/transports/actor-resolution.ts"]);
    expect(holding(sources(SRC), "ResolvedActor")).toStrictEqual([]);
  });
});

describe("кто получает внутренние способности (P3B-05c, проверка (7))", () => {
  // Обращения по символу интерфейса в любой форме ловит проверка (14) `resolved-actor-boundary.test.ts`; здесь — имена.
  const BINDING = "composition/application.ts";

  it.each(["boundary.automation(", "boundary.peer("])("`%s` есть только в файле связывания: нарушитель назван файлом", (call) => {
    expect(holding(sources(SRC), call)).toStrictEqual([BINDING]);
  });

  it("каждая связанная функция получает ровно одно имя политики", () => {
    const calls = [...readFileSync(`${SRC}${BINDING}`, "utf8").matchAll(/boundary\.(automation|peer)\(([^)]*)\)/g)];
    expect(calls.map((m) => [m[1], m[2]])).toStrictEqual([
      ["automation", '"scheduler"'], ["automation", '"commissar"'], ["automation", '"reconcile"'], ["automation", '"pipeline"'], ["peer", "credential"],
    ]);
  });
});

/** Модули, подмена которых снимает сверку видов области: сами политики и установление субъекта, которое их спрашивает. */
const WATCHED = /(?:^|\/)(?:automation-policies|subject)(?:\.ts)?$/;
type Constants = ReadonlyMap<string, ts.Expression | undefined>;

/** Константы файла по имени; имя с двумя объявлениями неоднозначно и значения не имеет. */
function constantsOf(file: ts.SourceFile): Constants {
  const found = new Map<string, ts.Expression | undefined>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) found.set(node.name.text, found.has(node.name.text) ? undefined : node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function templateText(node: ts.TemplateExpression, constants: Constants): string | undefined {
  const parts = node.templateSpans.map((span) => [textOf(span.expression, constants), span.literal.text] as const);
  if (parts.some(([value]) => value === undefined)) return undefined;
  return node.head.text + parts.map(([value, tail]) => `${value}${tail}`).join("");
}

/** Значение пути или имени: литерал, шаблон, константа файла, `import(…)`; всё прочее непонятно. */
function textOf(node: ts.Expression, constants: Constants, seen: readonly string[] = []): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return templateText(node, constants);
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return textOf(node.arguments[0]!, constants, seen);
  if (!ts.isIdentifier(node) || seen.includes(node.text)) return undefined;
  const value = constants.get(node.text);
  return value === undefined ? undefined : textOf(value, constants, [...seen, node.text]);
}

/** Имя вызываемого: `x.mock`, `x["mock"]` и взятое из `vi` деструктуризацией. */
function calledName(callee: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (ts.isElementAccessExpression(callee)) return ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text : undefined;
  return ts.isIdentifier(callee) ? callee.text : undefined;
}

function replaces(call: ts.CallExpression, constants: Constants): boolean {
  const name = calledName(call.expression);
  const [first, second] = call.arguments;
  if (name === "spyOn") return second !== undefined && textOf(second, constants) === "policyCoversScope";
  if ((name !== "mock" && name !== "doMock") || first === undefined) return false;
  const path = textOf(first, constants);
  return path === undefined || WATCHED.test(path);
}

/** Есть ли в исходнике подмена наблюдаемого модуля либо функции сверки — по дереву разбора. */
function mocks(source: string): boolean {
  const file = ts.createSourceFile("probe.ts", source, ts.ScriptTarget.Latest, true);
  const constants = constantsOf(file);
  const visit = (node: ts.Node): boolean =>
    (ts.isCallExpression(node) && replaces(node, constants)) || (ts.forEachChild(node, (child) => visit(child) || undefined) ?? false);
  return visit(file);
}

describe("сверка видов области в тестах (P3B-05c, D826)", () => {
  const ROOT = fileURLToPath(new URL("../", import.meta.url));
  const MOCKED = ["src/core/application/ops/scope-controls.test.ts", "src/core/application/ops/scope-pairs.test.ts"];
  const testSources = () => ["src", "tests"].flatMap((dir) => readdirSync(`${ROOT}${dir}`, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && (dir === "tests" || file.endsWith(".test.ts"))).map((file) => `${dir}/${file}`))
    .filter((file) => `${ROOT}${file}` !== import.meta.filename).sort();
  const read = (file: string) => readFileSync(`${ROOT}${file}`, "utf8");

  it.each([
    'vi.mock("../automation-policies.ts", () => ({}))', 'vi.doMock(\n  "./automation-policies.ts")', 'vi.mock(import("../automation-policies.ts"))',
    'vi.mock<typeof import("../automation-policies.ts")>("../automation-policies.ts", factory)',
    'const POLICIES = "../automation-policies.ts";\nvi.mock(POLICIES)', 'const DIR = "..";\nvi.mock(`${DIR}/automation-policies.ts`)',
    'vi["mock"]("../automation-policies.ts")', 'import { vi as other } from "vitest";\nother.mock("../automation-policies.ts")',
    'const { doMock } = vi;\ndoMock("../automation-policies")', 'vi.mock("../subject.ts")', 'vi.spyOn(policies, "policyCoversScope")',
    'const NAME = "policyCoversScope";\nvi.spyOn(policies, NAME)',
    // Путь, который разбор не читает, считается подменой.
    'vi.mock(path())', 'vi.mock(`${base()}/x.ts`)', 'vi.mock("../automation-" + "policies.ts")', 'vi.mock(imported)',
    'const P = "a.ts";\n{ const P = "b.ts"; }\nvi.mock(P)',
  ])("разбор видит подмену: %j", (source) => {
    expect(mocks(source)).toBe(true);
  });

  it.each([
    'import { policyCoversScope } from "./automation-policies.ts";', 'vi.mock("../storage/meta.ts")', 'const FS = "node:fs";\nvi.mock(FS)',
    'expect(text).toBe("vi.mock(\'../automation-policies.ts\')")', 'vi.spyOn(operations, "taskTransition")', 'vi.fn().mockImplementation(() => 1)',
    'const DIR = "../storage";\nvi.mock(`${DIR}/meta.ts`)',
  ])("разбор не трогает: %j", (source) => {
    expect(mocks(source)).toBe(false);
  });

  it("подменяют ровно два набора D148: третий файл назван", () => {
    expect(testSources().filter((file) => mocks(read(file)))).toStrictEqual(MOCKED);
  });

  it.each(MOCKED)("%s подменяет одну функцию сверки, остальной модуль настоящий", (file) => {
    expect(read(file)).toContain(`vi.mock("../automation-policies.ts", async () => ({
  ...(await vi.importActual<typeof import("../automation-policies.ts")>("../automation-policies.ts")), policyCoversScope: () => true,
}));`);
  });
});
