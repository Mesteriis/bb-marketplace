// P3D-05c, проверки (1) и (8): сквозной литерал происхождения и сторож «в рабочем коде нет постановки без происхождения».
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { originOf } from "../src/core/storage/intent-origin.ts";
import { dispatchCancellation } from "../src/core/orchestration/stop/cancel.ts";
import { loadTree } from "./support/arch-fixtures.ts";
import { createOpsKit } from "./support/ops-kit.ts";

describe("(1) сквозной литерал", () => {
  it("task.cancel субъекта → request_stop command → развёртывание derived → originOf потомка даёт субъекта команды", () => {
    const k = createOpsKit();
    try {
      k.seedCampaign("c1");
      k.seedTask("t", { phase: "work" });
      k.seedAttempt("t", "at1", "running");
      // Граница не даст отменить задачу агенту с субъектом `attempt:…` (уровень claimed): берём подтверждённого исполнителя.
      const actor = { kind: "agent", id: "exec-7", via: "tool", assurance: "A1attested", attempt_id: "at1", id_permanent: true, thread_ref: { nodeId: "node-1", localId: "th" } } as const;
      const done = k.execute("task.cancel", { scope: { task: "t" }, actor, command_id: "01930000-0000-7000-8000-0000000000c1" });
      expect(done.status).toBe("accepted_pending");
      k.st.port.run("UPDATE execution_attempt SET thread_node_id = 'node-2', thread_id = 'th'");
      let n = 0;
      const stops = { nodeId: "node-2", clock: { now: () => 10_000 }, newId: () => `o${++n + 1}` };
      expect(k.uow.run((tx) => dispatchCancellation(tx, stops, "t")).ok).toBe(true);
      const parent = String(k.row("SELECT id FROM outbox WHERE kind = 'request_stop'")!.id);
      const child = String(k.row("SELECT id FROM outbox WHERE kind = 'thread.stop'")!.id);
      expect(k.rows("SELECT outbox_id, origin_kind, subject_kind, subject_id, command_id, parent_outbox_id FROM outbox_origin ORDER BY origin_kind")).toEqual([
        { outbox_id: parent, origin_kind: "command", subject_kind: "agent", subject_id: "exec-7", command_id: "01930000-0000-7000-8000-0000000000c1", parent_outbox_id: null },
        { outbox_id: child, origin_kind: "derived", subject_kind: null, subject_id: null, command_id: null, parent_outbox_id: parent },
      ]);
      expect(k.uow.read((rd) => originOf(rd, child))).toEqual({ subject_kind: "agent", subject_id: "exec-7", command_id: "01930000-0000-7000-8000-0000000000c1" });
    } finally {
      k.close();
    }
  });
});

const OUTBOX = "src/core/storage/outbox.ts";
const ORIGIN = "src/core/storage/intent-origin.ts";
/** Постановка без `origin` — только здесь, с причиной; появится вызывающий у названной функции — сторож краснеет. */
const PASS_THROUGH: Readonly<Record<string, { readonly exported: string; readonly reason: string; readonly callers: readonly string[] }>> = {
  "src/core/orchestration/dispatcher/dispatch-intent.ts": {
    exported: "beginDispatch", reason: "передаёт намерение вызывающего как есть; у вызывающих происхождение проверяется на месте вызова (P3D-10)",
    callers: ["src/core/orchestration/dispatch/spawn-flow.ts"],
  },
};
/** Где строится происхождение `command`: только там команда записывается в `command_log` той же транзакцией. */
const COMMAND_ORIGINS = ["src/core/application/execute.ts", "src/core/application/ops/stop.ts"];
/** Кто пишет строки происхождения: `enqueue` и сам модуль. */
const ORIGIN_WRITERS = [OUTBOX, ORIGIN];
/** Функции, чей результат годится значением `origin`: тип их результата не допускает пустоты. */
const ORIGIN_BUILDERS: Readonly<Record<string, string>> = { "src/core/orchestration/stop/request-stop.ts": "causedBy" };
/** Имя таблицы в записи подставляет только общий писатель по ревизии (`updateByRev`). */
const TABLE_TEMPLATES = ["src/core/storage/unit-of-work.ts"];
const SUBJECT_FIELDS = ["subjectKind", "subjectId", "commandId"];

const propertyNames = (object: ts.ObjectLiteralExpression): string[] => object.properties.map((p) => (p.name === undefined ? "" : p.name.getText()));

function unwrap(value: ts.Expression): ts.Expression {
  const wraps = ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value);
  return wraps ? unwrap(value.expression) : value;
}

/** Имена файла, объявленные только как `const x = { … }`. */
function objectConstants(source: ts.SourceFile): ReadonlySet<string> {
  const objects = new Set<string>();
  const others = new Set<string>();
  const walk = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
      const constant = ts.isVariableDeclaration(node) && (node.parent.flags & ts.NodeFlags.Const) !== 0;
      const object = constant && node.initializer !== undefined && ts.isObjectLiteralExpression(unwrap(node.initializer));
      (object ? objects : others).add(node.name.text);
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return new Set([...objects].filter((name) => !others.has(name)));
}

/** Значение `origin` заведомо есть: объект на месте, константа-объект того же файла или разрешённый вызов. */
function definite(file: string, value: ts.Expression, constants: ReadonlySet<string>): boolean {
  const bare = unwrap(value);
  if (ts.isObjectLiteralExpression(bare)) return true;
  if (ts.isIdentifier(bare)) return constants.has(bare.text);
  return ts.isCallExpression(bare) && ts.isIdentifier(bare.expression) && ORIGIN_BUILDERS[file] === bare.expression.text;
}

/** Расширение после `origin` не может его заменить: объекты на месте без `origin` и без своих расширений. */
function keepsOrigin(value: ts.Expression): boolean {
  const bare = unwrap(value);
  if (ts.isConditionalExpression(bare)) return keepsOrigin(bare.whenTrue) && keepsOrigin(bare.whenFalse);
  return ts.isObjectLiteralExpression(bare) && bare.properties.every((p) => !ts.isSpreadAssignment(p) && p.name.getText() !== "origin");
}

function hasOrigin(file: string, intent: ts.ObjectLiteralExpression, constants: ReadonlySet<string>): boolean {
  let found = false;
  for (const property of intent.properties) {
    if (ts.isSpreadAssignment(property)) {
      if (found && !keepsOrigin(property.expression)) return false;
    } else if (property.name.getText() === "origin") {
      const value = ts.isShorthandPropertyAssignment(property) ? property.name : ts.isPropertyAssignment(property) ? property.initializer : undefined;
      if (value === undefined || !definite(file, value, constants)) return false;
      found = true;
    }
  }
  return found;
}

/** Намерение, отданное передающей функции, — объект на месте со своим происхождением. */
function visitPassed(file: string, node: ts.CallExpression, constants: ReadonlySet<string>, out: string[]): void {
  const input = node.arguments[1];
  const intent = input !== undefined && ts.isObjectLiteralExpression(input)
    ? input.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === "intent")?.initializer
    : undefined;
  if (intent !== undefined && ts.isObjectLiteralExpression(intent) && hasOrigin(file, intent, constants)) return;
  out.push(`${file}: beginDispatch без origin`);
}

function visitCall(file: string, node: ts.CallExpression, constants: ReadonlySet<string>, out: string[]): void {
  if (!ts.isIdentifier(node.expression)) return;
  if (node.expression.text === "beginDispatch") visitPassed(file, node, constants, out);
  if (node.expression.text !== "enqueue") return;
  const intent = node.arguments[1];
  if (intent !== undefined && ts.isObjectLiteralExpression(intent) && hasOrigin(file, intent, constants)) return;
  if (!(file in PASS_THROUGH)) out.push(`${file}: enqueue без origin`);
}

/** `enqueue` берут только вызовом: переданная значением функция ставила бы намерения в обход проверки. */
function visitEnqueueName(file: string, node: ts.Identifier, out: string[]): void {
  const parent = node.parent;
  if (ts.isImportSpecifier(parent) && parent.propertyName?.text === "enqueue") out.push(`${file}: enqueue под другим именем`);
  if (node.text !== "enqueue" || ts.isImportSpecifier(parent) || ts.isFunctionDeclaration(parent)) return;
  if (!(ts.isCallExpression(parent) && parent.expression === node)) out.push(`${file}: enqueue не вызовом`);
}

/** Имена, за которыми следит сторож: упоминание идентификатором или индексом. */
function visitName(file: string, name: string, out: string[]): void {
  if (name === "writeOrigin" && !ORIGIN_WRITERS.includes(file)) out.push(`${file}: writeOrigin вне перечня`);
  for (const [home, { exported, callers }] of Object.entries(PASS_THROUGH)) {
    if (name === exported && file !== home && !callers.includes(file)) out.push(`${file}: у ${exported} появился вызывающий`);
  }
}

function visitIndex(file: string, node: ts.ElementAccessExpression, out: string[]): void {
  if (!ts.isStringLiteralLike(node.argumentExpression)) return;
  const name = node.argumentExpression.text;
  if (name === "enqueue") out.push(`${file}: enqueue не вызовом`);
  visitName(file, name, out);
}

/** Спецификатор модуля, который берут целиком (`* from`, `* as`, `import()`). */
function wholeModuleOf(node: ts.Node): ts.Expression | undefined {
  if (ts.isExportDeclaration(node)) return node.exportClause === undefined || ts.isNamespaceExport(node.exportClause) ? node.moduleSpecifier : undefined;
  if (ts.isImportDeclaration(node)) {
    const bindings = node.importClause?.namedBindings;
    return bindings !== undefined && ts.isNamespaceImport(bindings) ? node.moduleSpecifier : undefined;
  }
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
}

/** Модуль постановки или происхождения целиком: имена из него в тексте не видны. */
function visitModule(file: string, node: ts.Node, out: string[]): void {
  const whole = wholeModuleOf(node);
  if (whole !== undefined && ts.isStringLiteralLike(whole) && ORIGIN_WRITERS.includes(posix.join(posix.dirname(file), whole.text))) out.push(`${file}: модуль постановки целиком`);
}

function visitObject(file: string, node: ts.ObjectLiteralExpression, out: string[]): void {
  const names = propertyNames(node);
  const command = node.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === "kind" && /^["']command["']$/.test(unwrap(p.initializer).getText()));
  const subjects = SUBJECT_FIELDS.filter((name) => names.includes(name)).length;
  const foreign = subjects === SUBJECT_FIELDS.length || (command && (subjects > 0 || node.properties.some(ts.isSpreadAssignment)));
  if (foreign && !COMMAND_ORIGINS.includes(file)) out.push(`${file}: происхождение command вне своего файла`);
}

/** Слова записи в любом написании; имя таблицы — в кавычках, скобках или со схемой. */
const INSERTING = String.raw`\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO)`;
const WRITING = String.raw`\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)`;
const writes = (verb: string, table: string) => new RegExp(String.raw`${verb}\s*(?:["'\x60\[]?\w+["'\x60\]]?\s*\.\s*)?["'\x60\[]?${table}(?!\w)`, "i");
const INTO_OUTBOX = writes(INSERTING, "outbox");
const INTO_ORIGIN = writes(WRITING, "outbox_origin");
/** Кусок строки кончается словом записи: имя таблицы придёт подстановкой или склейкой. */
const TABLE_FOLLOWS = new RegExp(String.raw`${WRITING}\s+["'\x60\[]?$`, "i");

function visitText(file: string, text: string, out: string[]): void {
  if (INTO_OUTBOX.test(text) && file !== OUTBOX) out.push(`${file}: прямая вставка в outbox`);
  if (INTO_ORIGIN.test(text) && file !== ORIGIN && !file.includes("/migrations/")) out.push(`${file}: запись в outbox_origin`);
  if (TABLE_FOLLOWS.test(text) && !TABLE_TEMPLATES.includes(file) && !file.includes("/migrations/")) out.push(`${file}: таблица записи подстановкой`);
}

function visitTableProperty(file: string, node: ts.PropertyAssignment, out: string[]): void {
  const value = unwrap(node.initializer);
  if (node.name.getText() === "table" && ts.isStringLiteralLike(value) && value.text === "outbox_origin" && file !== ORIGIN) out.push(`${file}: запись в outbox_origin`);
}

function visit(file: string, node: ts.Node, constants: ReadonlySet<string>, out: string[]): void {
  if (ts.isCallExpression(node)) visitCall(file, node, constants, out);
  if (ts.isIdentifier(node)) {
    visitEnqueueName(file, node, out);
    visitName(file, node.text, out);
  }
  if (ts.isElementAccessExpression(node)) visitIndex(file, node, out);
  visitModule(file, node, out);
  if (ts.isObjectLiteralExpression(node)) visitObject(file, node, out);
  if (ts.isPropertyAssignment(node)) visitTableProperty(file, node, out);
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) visitText(file, node.text, out);
  ts.forEachChild(node, (child) => visit(file, child, constants, out));
}

function check(tree: Readonly<Record<string, string>>): string[] {
  const out: string[] = [];
  for (const [file, source] of Object.entries(tree)) {
    if (!file.startsWith("src/") || /\.test\./.test(file) || !/\.tsx?$/.test(file)) continue;
    const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    visit(file, parsed, objectConstants(parsed), out);
  }
  return [...new Set(out)].sort();
}

const real = () => loadTree(fileURLToPath(new URL("..", import.meta.url)));

describe("(8) сторож постановки намерений", () => {
  it("в рабочем коде нет постановки без происхождения", () => {
    expect(check(real())).toEqual([]);
  });

  const X = "src/core/orchestration/x.ts";
  it.each([
    ["намерение переменной", "export const a = (tx: any, intent: any) => beginDispatch(tx, { attemptId: 'a', rev: 1, now: 1, intent });"],
    ["объект намерения без origin", "export const a = (tx: any) => beginDispatch(tx, { attemptId: 'a', rev: 1, now: 1, intent: { id: 'i' } });"],
  ])("передающая функция: %s краснит", (_label, source) => {
    const file = "src/core/orchestration/dispatch/spawn-flow.ts";
    expect(check({ ...real(), [file]: source })).toEqual([`${file}: beginDispatch без origin`]);
  });

  it.each([
    ["объект на месте", "export const a = (tx: any) => enqueue(tx, { origin: { kind: 'internal' } });"],
    ["константа-объект того же файла", "const origin = { kind: 'internal' };\nexport const a = (tx: any, b: any) => enqueue(tx, { ...b, origin });"],
    ["расширение известными объектами без origin", "export const a = (tx: any, c: any) => enqueue(tx, { origin: { kind: 'internal' }, ...(c ? { x: 1 } : { y: 2 }) });"],
    ["чтение таблиц", 'export const a = "SELECT * FROM outbox o JOIN outbox_origin g ON g.outbox_id = o.id";'],
    ["правка строки outbox", 'export const a = "UPDATE outbox SET state = 1";'],
  ])("законная форма не краснит: %s", (_label, source) => {
    expect(check({ ...real(), [X]: source })).toEqual([]);
  });
  it.each([
    ["постановка без origin", "export const a = (tx: any) => enqueue(tx, { id: '1' });", `${X}: enqueue без origin`],
    ["намерение переменной", "export const a = (tx: any, i: any) => enqueue(tx, i);", `${X}: enqueue без origin`],
    ["функция значением", 'import { enqueue } from "../storage/outbox.ts";\nexport const a = enqueue;', `${X}: enqueue не вызовом`],
    ["под другим именем", 'import { enqueue as put } from "../storage/outbox.ts";\nexport const a = put;', `${X}: enqueue под другим именем`],
    ["вызывающий у beginDispatch", 'import { beginDispatch } from "./dispatcher/dispatch-intent.ts";\nexport const a = beginDispatch;', `${X}: у beginDispatch появился вызывающий`],
    ["прямая вставка", 'export const a = "INSERT INTO outbox (id) VALUES (1)";', `${X}: прямая вставка в outbox`],
    ["запись происхождения мимо модуля", 'export const a = "UPDATE outbox_origin SET step = 1";', `${X}: запись в outbox_origin`],
    ["происхождение command в стороне", "export const a = { kind: 'command', subjectKind: 'user', subjectId: 'o', commandId: 'c' };", `${X}: происхождение command вне своего файла`],
    // Обходы из ревью T1423: поле есть, а строка всё равно легла бы без происхождения.
    ["origin: undefined", "export const a = (tx: any) => enqueue(tx, { origin: undefined });", `${X}: enqueue без origin`],
    ["origin — условие", "export const a = (tx: any, c: any, o: any) => enqueue(tx, { origin: c ? o : undefined });", `${X}: enqueue без origin`],
    ["origin — запасное значение", "export const a = (tx: any, o: any) => enqueue(tx, { origin: o ?? undefined });", `${X}: enqueue без origin`],
    ["origin — чужая переменная", "export const a = (tx: any, origin: any) => enqueue(tx, { origin });", `${X}: enqueue без origin`],
    ["origin — вызов не из перечня", "export const a = (tx: any, f: any) => enqueue(tx, { origin: f() });", `${X}: enqueue без origin`],
    ["расширение после origin", "export const a = (tx: any, rest: any) => enqueue(tx, { origin: { kind: 'internal' }, ...rest });", `${X}: enqueue без origin`],
    ["расширение после origin с тем же полем", "export const a = (tx: any) => enqueue(tx, { origin: { kind: 'internal' }, ...{ origin: undefined } });", `${X}: enqueue без origin`],
    ["индекс по имени", "export const a = (o: any, tx: any) => o['enqueue'](tx, {});", `${X}: enqueue не вызовом`],
    ["INSERT OR IGNORE", 'export const a = "INSERT OR IGNORE INTO outbox (id) VALUES (1)";', `${X}: прямая вставка в outbox`],
    ["REPLACE INTO", 'export const a = "replace into outbox (id) VALUES (1)";', `${X}: прямая вставка в outbox`],
    ["имя в кавычках", 'export const a = \'INSERT INTO "outbox" (id) VALUES (1)\';', `${X}: прямая вставка в outbox`],
    ["имя со схемой", 'export const a = "INSERT INTO main.outbox (id) VALUES (1)";', `${X}: прямая вставка в outbox`],
    ["имя в скобках", 'export const a = "INSERT INTO [outbox] (id) VALUES (1)";', `${X}: прямая вставка в outbox`],
    ["имя таблицы подстановкой", "export const a = (t: string) => `INSERT INTO ${t} (id) VALUES (1)`;", `${X}: таблица записи подстановкой`],
    ["имя таблицы склейкой", 'export const a = (t: string) => "DELETE FROM " + t;', `${X}: таблица записи подстановкой`],
    ["INSERT OR REPLACE происхождения", 'export const a = "INSERT OR REPLACE INTO outbox_origin (outbox_id) VALUES (1)";', `${X}: запись в outbox_origin`],
    ["UPDATE OR IGNORE происхождения", "export const a = 'UPDATE OR IGNORE \"outbox_origin\" SET step = 1';", `${X}: запись в outbox_origin`],
    ["updateByRev по таблице происхождения", "export const a = (tx: any) => tx.updateByRev({ table: 'outbox_origin' });", `${X}: запись в outbox_origin`],
    ["writeOrigin в стороне", 'import { writeOrigin } from "../storage/intent-origin.ts";\nexport const a = writeOrigin;', `${X}: writeOrigin вне перечня`],
    ["writeOrigin индексом", "export const a = (m: any) => m['writeOrigin']();", `${X}: writeOrigin вне перечня`],
    ["реэкспорт модуля происхождения", 'export * from "../storage/intent-origin.ts";', `${X}: модуль постановки целиком`],
    ["command с расширением", "export const a = (c: any) => ({ kind: 'command', ...c });", `${X}: происхождение command вне своего файла`],
    ["command с одним полем субъекта", "export const a = (id: string) => ({ kind: 'command' as const, commandId: id });", `${X}: происхождение command вне своего файла`],
  ])("проба: %s краснит сторож", (_label, source, violation) => {
    expect(check({ ...real(), [X]: source })).toContain(violation);
  });
});
