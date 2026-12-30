// P3D-02b (6): запись в задачу и в состояние попытки после ожидания хоста идёт только через шлюз `current-work.ts`.
// Тест читает исходники — поэтому он лежит в tests/, а не в src/core (там node:fs запрещён).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "src/core/orchestration/dispatch");
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

function property(object: ts.ObjectLiteralExpression, name: string) {
  return object.properties.find(p => p.name?.getText().replace(/^["']|["']$/g, "") === name);
}

function safeAttemptField(field: ts.ObjectLiteralElementLike): boolean {
  if (!ts.isPropertyAssignment(field) && !ts.isShorthandPropertyAssignment(field)) return false;
  const name = field.name;
  return (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text !== "execution_state";
}

type Lookup = (name: string) => ts.Expression | undefined;

function checkUpdate(arg: ts.Expression | undefined, valueOf: Lookup): string | undefined {
  const options = arg && ts.isIdentifier(arg) ? valueOf(arg.text) : arg;
  if (!options || !ts.isObjectLiteralExpression(options)) return "updateByRev unknown";
  if (options.properties.some(ts.isSpreadAssignment)) return "updateByRev spread";
  const table = property(options, "table");
  if (!table || !ts.isPropertyAssignment(table) || !ts.isStringLiteralLike(table.initializer)) return "updateByRev unknown";
  if (table.initializer.text === "task") return "updateByRev task";
  if (table.initializer.text !== "execution_attempt") return;
  const set = property(options, "set");
  if (set && !(ts.isPropertyAssignment(set) && ts.isObjectLiteralExpression(set.initializer) &&
    set.initializer.properties.every(safeAttemptField))) {
    return "updateByRev execution_attempt.execution_state";
  }
}

/** Имя вызываемого метода: `a.m`, `a["m"]`. */
function memberName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

interface Binding {
  readonly value?: ts.Expression;
  /** Имя метода, если переменная — его псевдоним. */
  readonly method?: string;
}

/** Связывания объявления: простое имя с его значением либо деструктуризация `{ m: f }`. */
function declared(node: ts.VariableDeclaration | ts.ParameterDeclaration): [string, Binding][] {
  if (ts.isObjectBindingPattern(node.name)) {
    return node.name.elements.flatMap((e): [string, Binding][] => (ts.isIdentifier(e.name) ? [[e.name.text, { method: (e.propertyName ?? e.name).getText() }]] : []));
  }
  if (!ts.isIdentifier(node.name)) return [];
  const raw = node.initializer;
  const value = raw && ts.isAsExpression(raw) ? raw.expression : raw;
  return [[node.name.text, value === undefined ? {} : { value, ...methodIn(value) }]];
}

function methodIn(value: ts.Expression): { readonly method?: string } {
  const method = memberName(value);
  return method === undefined ? {} : { method };
}

/** Объект, у которого берётся метод: `a.m` → `a`. */
const ownerOf = (node: ts.Expression): ts.Expression => (node as ts.PropertyAccessExpression).expression;

interface Callee {
  readonly name: string;
  /** Аргументы, уже связанные через `.bind`. */
  readonly bound: readonly ts.Expression[];
}

/** Что вызывается на самом деле: `a.m`, `a["m"]`, псевдоним (и по цепочке), `.bind`. */
function callee(expr: ts.Expression, find: (name: string) => Binding | undefined, depth = 0): Callee {
  if (depth < 10 && ts.isCallExpression(expr) && memberName(expr.expression) === "bind") {
    const inner = callee(ownerOf(expr.expression), find, depth + 1);
    return { name: inner.name, bound: [...inner.bound, ...expr.arguments.slice(1)] };
  }
  const binding = ts.isIdentifier(expr) ? find(expr.text) : undefined;
  if (binding?.method !== undefined) return { name: binding.method, bound: [] };
  const value = binding?.value;
  if (depth < 10 && value && (ts.isIdentifier(value) || ts.isCallExpression(value) && memberName(value.expression) === "bind")) return callee(value, find, depth + 1);
  return { name: memberName(expr) ?? expr.getText(), bound: [] };
}

/** Метод и аргументы вызова с учётом `.call` и `.apply`; аргументы `.apply` идут массивом и считаются неизвестными. */
function invoked(node: ts.CallExpression, find: (name: string) => Binding | undefined): Callee {
  const via = memberName(node.expression);
  if (via !== "call" && via !== "apply") {
    const direct = callee(node.expression, find);
    return { name: direct.name, bound: [...direct.bound, ...node.arguments] };
  }
  const inner = callee(ownerOf(node.expression), find);
  return { name: inner.name, bound: via === "call" ? [...inner.bound, ...node.arguments.slice(1)] : [] };
}

const isAssignment = (node: ts.Node): node is ts.BinaryExpression & { left: ts.Identifier } =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left);

const opensScope = (node: ts.Node): boolean => ts.isBlock(node) || ts.isFunctionLike(node) || ts.isForStatement(node) || ts.isForOfStatement(node);

function inspectCalls(source: string): string[] {
  const tree = ts.createSourceFile("probe.ts", source, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  const scopes: Map<string, Binding>[] = [new Map()];
  const scopeOf = (name: string) => [...scopes].reverse().find((s) => s.has(name));
  const find = (name: string): Binding | undefined => scopeOf(name)?.get(name);
  function checkCall(node: ts.CallExpression) {
    const { name, bound } = invoked(node, find);
    if (name === "moveAttempt") violations.push(name);
    if (name !== "updateByRev") return;
    const violation = checkUpdate(bound[0], (n) => find(n)?.value);
    if (violation) violations.push(violation);
  }
  function visit(node: ts.Node) {
    const scoped = opensScope(node);
    if (scoped) scopes.push(new Map());
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) for (const [name, binding] of declared(node)) scopes.at(-1)!.set(name, binding);
    if (isAssignment(node)) (scopeOf(node.left.text) ?? scopes.at(-1)!).set(node.left.text, { value: node.right, ...methodIn(node.right) });
    if (ts.isCallExpression(node)) checkCall(node);
    ts.forEachChild(node, visit);
    if (scoped) scopes.pop();
  }
  visit(tree);
  return violations;
}

/** Прямые записи в `task` и в состояние попытки (запись `thread_id` и прочих столбцов попытки — наблюдение, не смена текущей работы). */
export function directWrites(raw: string): string[] {
  const source = stripComments(raw);
  const found: string[] = [];
  if (/\bUPDATE\s+["`]?task["`]?\s/i.test(source)) found.push("UPDATE task");
  // Столбцы SET идут до конца строки-литерала: порядок столбцов не важен.
  if (/\bUPDATE\s+["`]?execution_attempt["`]?\s+SET\s+[^"'`]*\bexecution_state\b/i.test(source)) found.push("UPDATE execution_attempt SET execution_state");
  found.push(...inspectCalls(raw));
  if (/\btransitionAttempt\b/.test(source)) found.push("transitionAttempt");
  return found;
}

const read = (name: string): string => readFileSync(join(DIR, name), "utf8");

describe("шлюз текущей работы: обход невозможен", () => {
  it("spawn-flow.ts не пишет в task и в execution_state попытки напрямую", () => {
    expect(directWrites(read("spawn-flow.ts"))).toEqual([]);
  });
  it.each(["registry.ts", "reconcile.ts"])("%s меняет текущую работу только через шлюз", (name) => {
    expect(directWrites(read(name))).toEqual([]);
  });
  it("обнаруживает вызов moveAttempt из applyModelMismatch", () => {
    expect(directWrites("function applyModelMismatch() { moveAttempt(tx, id, to, now) }")).toEqual(["moveAttempt"]);
  });
  it("после ожидания хоста распознаёт вложенный ключ и разрешает шлюз", () => {
    expect(directWrites('await readHost(); tx.updateByRev({table:"task", key:{id}, rev, set:{availability}})')).toEqual(["updateByRev task"]);
    expect(directWrites('tx.updateByRev ({ table : "task", key:{id}, rev, set:{availability} })')).toEqual(["updateByRev task"]);
    expect(directWrites('tx.updateByRev({table:"execution_attempt",key:{id:")"},rev,set:{execution_state}})')).toEqual(["updateByRev execution_attempt.execution_state"]);
    expect(directWrites('await readHost(); changeCurrentWork(tx, response, change, now)')).toEqual([]);
  });
  it("T1380-r1: .call, .apply, .bind, цепочка псевдонимов и присваивание после объявления отвергаются", () => {
    const task = 'const options = {table:"task",key:{id},rev,set:{availability}};';
    const probe = (body: string) => directWrites(`await readHost(); ${task} ${body}`);
    expect(probe("tx.updateByRev.call(tx, options)")).toEqual(["updateByRev task"]);
    expect(probe("const f = tx.updateByRev; f.call(tx, options)")).toEqual(["updateByRev task"]);
    expect(probe("tx.updateByRev.apply(tx, [options])")).toEqual(["updateByRev unknown"]);
    expect(probe("const f = tx.updateByRev.bind(tx); f(options)")).toEqual(["updateByRev task"]);
    expect(probe("tx.updateByRev.bind(tx)(options)")).toEqual(["updateByRev task"]);
    expect(probe("const f = tx.updateByRev.bind(tx, options); f()")).toEqual(["updateByRev task"]);
    expect(probe("const f = tx.updateByRev; const g = f; const h = g; h(options)")).toEqual(["updateByRev task"]);
    expect(probe("let f; f = tx.updateByRev; f(options)")).toEqual(["updateByRev task"]);
    expect(directWrites("const m = moveAttempt; m.call(null, tx, id, to, now)")).toEqual(["moveAttempt"]);
    expect(probe("changeCurrentWork.call(null, tx, response, change, now); const g = changeCurrentWork.bind(null, tx); g(response, change, now)")).toEqual([]);
  });
  it("проверка ловит нарушения (фикстуры точных форм)", () => {
    expect(directWrites('tx.run("UPDATE task SET availability = ? WHERE id = ?", [])')).toEqual(["UPDATE task"]);
    expect(directWrites('tx.run(`UPDATE "task" SET availability = ?`, [])')).toEqual(["UPDATE task"]);
    expect(directWrites('tx.updateByRev({ table: "task", key: k, rev: 1, set: {} })')).toEqual(["updateByRev task"]);
    expect(directWrites('tx.run("UPDATE execution_attempt SET execution_state = ?", [])')).toHaveLength(1);
    expect(directWrites('tx.run("UPDATE execution_attempt SET updated_at = ?, execution_state = ? WHERE id = ?", [])')).toHaveLength(1);
    expect(directWrites('tx.updateByRev({\n  table: "execution_attempt",\n  key: { column: "id", value: attemptId },\n  rev: a.rev,\n  set: { execution_state: to, updated_at: now },\n});')).toEqual(["updateByRev execution_attempt.execution_state"]);
    expect(directWrites('import { transitionAttempt } from "x"')).toEqual(["transitionAttempt"]);
  });
  it("проверка пропускает допустимое: привязку thread_id и комментарии", () => {
    expect(directWrites('tx.run("UPDATE execution_attempt SET thread_node_id = ?, thread_id = ?, updated_at = ? WHERE id = ?", [])')).toEqual([]);
    expect(directWrites('tx.updateByRev({ table: "remote_dispatch", key: { column: "dispatch_id", value: id }, rev: 1, set: { state: "bound" } })')).toEqual([]);
    expect(directWrites("// UPDATE task SET x\n/* table: 'task' */ const a = 1;")).toEqual([]);
  });
  it("запись в task и в состояние попытки в current-work.ts есть (проверка не пустая)", () => {
    expect(directWrites(read("current-work.ts")).length).toBeGreaterThan(0);
  });
});

it("распознаёт переменную set и доступ по строковому ключу", () => {
  expect(directWrites('const set={execution_state:"unknown"};tx.updateByRev({table:"execution_attempt",key,rev,set})')).toEqual(["updateByRev execution_attempt.execution_state"]);
  expect(directWrites('tx["updateByRev"]({table:"task",key,rev,set:{}})')).toEqual(["updateByRev task"]);
});

it("разрешает статические поля привязки и обнаруживает execution_state при spread", () => {
  expect(directWrites('tx.updateByRev({table:"execution_attempt",key,rev,set:{thread_id,"thread_node_id":node}})')).toEqual([]);
  expect(directWrites('tx.updateByRev({table:"execution_attempt",key,rev,set:{...changes}})')).toEqual(["updateByRev execution_attempt.execution_state"]);
});

it("T655-06: проверяет вынесенный объект, динамическую таблицу и spread", () => {
  expect(directWrites('const arg={table:"task",key,rev,set:{availability}}; tx.updateByRev(arg)')).toEqual(["updateByRev task"]);
  expect(directWrites('const opts={table:"task",key,rev,set:{availability}} as const; tx.updateByRev(opts)')).toEqual(["updateByRev task"]);
  expect(directWrites('const options={table:"execution_attempt",key,rev,set:{execution_state}}; tx.updateByRev(options)')).toEqual(["updateByRev execution_attempt.execution_state"]);
  expect(directWrites("tx.updateByRev({table,key,rev,set})")).toHaveLength(1);
  expect(directWrites("tx.updateByRev({...options})")).toHaveLength(1);
});

it("P3D-03d (5): псевдоним метода, деструктуризация и затенение после await отвергаются по отдельности", () => {
  const head = 'await host(); const options={table:"execution_attempt",key,rev,set:{execution_state:"unknown"}} as const; ';
  for (const tail of [
    "const f=tx.updateByRev; f(options)",
    "const {updateByRev:f}=tx; f(options)",
    '{const options={table:"event"};void options} tx.updateByRev(options)',
  ]) expect(directWrites(head + tail), tail).toEqual(["updateByRev execution_attempt.execution_state"]);
});

it("P3D-03d (5): связывание лексическое — имя из соседнего блока не действует, штатная запись через шлюз зелёная", () => {
  expect(directWrites('const options={table:"event"}; { const options={table:"task",key,rev,set:{}}; tx.updateByRev(options) } tx.updateByRev(options)')).toEqual(["updateByRev task"]);
  expect(directWrites('await host(); const f=changeCurrentWork; f(tx, response, change, now); const {get}=tx; get("SELECT 1")')).toEqual([]);
  expect(directWrites('function a(tx){ const g=tx["updateByRev"]; g({table:"task",key,rev,set:{}}) }')).toEqual(["updateByRev task"]);
  expect(directWrites('function a(){ const f=tx.updateByRev } function b(f){ f({table:"task"}) }')).toEqual([]);
});
