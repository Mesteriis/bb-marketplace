// P3D-04 (D-4): каталог fencing не пишет в задачу и в состояние попытки в обход шлюза `changeCurrentWork` (P3D-02b).
// Парный тест к tests/current-work-gateway.test.ts (тот читает только dispatch/): здесь свой сканер, чужой файл не правится.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { OwnerConfirmation } from "../src/core/ports/owner-verifier.ts";
import { canReassign } from "../src/core/orchestration/fencing/reassign-guard.ts";
import { composeOwnerVerifier } from "../src/composition/application.ts";
import { withOwnerConfirmation } from "../src/core/application/assurance/owner-confirmation.ts";
import ts from "typescript";
import { createHarness } from "./support/dispatch-harness.ts";
import { createFakeCrypto } from "./support/fake-crypto.ts";
import { buildProof, createEnv, envelope, KDF, ownerKey, T0, verifierDeps, type Env } from "./support/assurance-kit.ts";
import { settleApproval } from "../src/core/application/assurance/owner-proof.ts";
import { giveOwnerKey } from "./support/owner-key.ts";
import { acceptResult } from "../src/core/orchestration/fencing/accept-result.ts";
import { ownerChannel } from "./support/ops-kit.ts";

/** Свидетельства панели для настройки и разблокировки: владелец экземпляра — `owner`. */
const owners = ownerChannel();

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "src/core/orchestration/fencing");
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

/** Идентификатор SQLite в любой из четырёх форм кавычек (`"x"`, `[x]`, `` `x` ``, `'x'`) и с необязательной схемой (`main.x`). */
const ident = (name: string): string => `(?:[\\w"'\`\\[\\]]+\\.)?["'\`\\[]?${name}["'\`\\]]?`;
const UPDATE_HEAD = "\\bUPDATE\\s+(?:OR\\s+\\w+\\s+)?";
const ALIAS = "(?:\\s+AS\\s+" + ident("\\w+") + ")?";
const TASK_UPDATE = new RegExp(`${UPDATE_HEAD}${ident("task")}${ALIAS}\\s+SET\\b`, "i");
const ATTEMPT_UPDATE = new RegExp(`${UPDATE_HEAD}${ident("execution_attempt")}${ALIAS}\\s+SET\\s+([\\s\\S]*?)(?:\\bWHERE\\b|;|$)`, "gi");
const STATE_ASSIGN = new RegExp(`(?:^|[\\s,])${ident("execution_state")}\\s*=`, "i");

/** Текст вызова `updateByRev(...)` до парной закрывающей скобки: многострочная форма с вложенными `{}` тоже попадает целиком. */
function updateByRevCalls(source: string): string[] {
  const calls: string[] = [];
  for (let at = source.indexOf("updateByRev("); at >= 0; at = source.indexOf("updateByRev(", at + 1)) {
    let depth = 0;
    let i = at + "updateByRev".length;
    for (; i < source.length; i++) {
      if (source[i] === "(") depth += 1;
      else if (source[i] === ")" && --depth === 0) break;
    }
    calls.push(source.slice(at, i + 1));
  }
  return calls;
}

/** Прямые записи в `task` и в `execution_state`; запись столбца `late` — история, не смена текущей работы. */
export function directWrites(raw: string): string[] {
  const source = stripComments(raw).replace(/\\(["'`])/g, "$1");
  const found: string[] = [];
  if (TASK_UPDATE.test(source)) found.push("UPDATE task");
  for (const match of source.matchAll(ATTEMPT_UPDATE)) {
    if (STATE_ASSIGN.test(match[1])) found.push("UPDATE execution_attempt SET execution_state");
  }
  for (const call of updateByRevCalls(source)) {
    if (/table:\s*["'`]task["'`]/.test(call)) found.push("updateByRev task");
    if (/table:\s*["'`]execution_attempt["'`]/.test(call) && /\bexecution_state\b/.test(call)) found.push("updateByRev execution_attempt.execution_state");
  }
  if (/\btransitionAttempt\b/.test(source)) found.push("transitionAttempt");
  return found;
}

const sources = (): [string, string][] => readdirSync(DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => [f, readFileSync(join(DIR, f), "utf8")]);
/** Чистое правило `decide-acceptance.ts` только СПРАШИВАЕТ допустимость перехода (`transitionAttempt`), не записывает его. */
const READ_ONLY_TRANSITION_CHECK = "decide-acceptance.ts";

describe("fencing: обход шлюза текущей работы невозможен", () => {
  it("каталог не пустой и содержит оба модуля карточки", () => {
    expect(sources().map(([f]) => f)).toEqual(expect.arrayContaining(["accept-result.ts", "reassign-guard.ts", "decide-acceptance.ts"]));
  });
  it.each(sources())("%s не пишет в task и в execution_state напрямую", (file, source) => {
    const writes = directWrites(source).filter((w) => !(w === "transitionAttempt" && file === READ_ONLY_TRANSITION_CHECK));
    expect(writes).toEqual([]);
  });
  it("сканер ловит нарушения (фикстуры)", () => {
    expect(directWrites('tx.run("UPDATE task SET availability = ?", [])')).toEqual(["UPDATE task"]);
    expect(directWrites('tx.updateByRev({ table: "task", key: k, rev: 1, set: {} });')).toEqual(["updateByRev task"]);
    expect(directWrites('tx.updateByRev({ table: "execution_attempt", key: k, rev: 1, set: { execution_state: to } });')).toEqual(["updateByRev execution_attempt.execution_state"]);
    expect(directWrites('tx.updateByRev({ table: "execution_attempt", key: k, rev: 1, set: { late: 1 } });')).toEqual([]);
    expect(directWrites("transitionAttempt(a, b)")).toEqual(["transitionAttempt"]);
  });
  it("сканер ловит обходы через кавычки и формы SQLite (T597-04)", () => {
    const W = "UPDATE execution_attempt SET execution_state";
    expect(directWrites('tx.run(\'UPDATE execution_attempt SET "execution_state" = ? WHERE id = ?\', [])')).toEqual([W]);
    expect(directWrites("tx.run('UPDATE [task] SET availability = ?', [])")).toEqual(["UPDATE task"]);
    expect(directWrites("tx.run('UPDATE `task` SET availability = ?', [])")).toEqual(["UPDATE task"]);
    expect(directWrites("tx.run(\"UPDATE 'task' SET availability = ?\", [])")).toEqual(["UPDATE task"]);
    expect(directWrites('tx.run("UPDATE main.task SET availability = ?", [])')).toEqual(["UPDATE task"]);
    expect(directWrites('tx.run("UPDATE OR REPLACE task SET availability = ?", [])')).toEqual(["UPDATE task"]);
    expect(directWrites('tx.run("UPDATE\n  task\n SET availability = ?", [])')).toEqual(["UPDATE task"]);
    expect(directWrites('tx.run("UPDATE [execution_attempt] SET late = 1, [execution_state] = ? WHERE id = ?", [])')).toEqual([W]);
    expect(directWrites('tx.run("UPDATE execution_attempt SET late = 1, `execution_state`=? WHERE id = ?", [])')).toEqual([W]);
  });
  it("сканер не ругается на запись late и на чтение execution_state", () => {
    expect(directWrites('tx.run("UPDATE execution_attempt SET late = 1 WHERE execution_state = ?", [])')).toEqual([]);
    expect(directWrites('tx.run("UPDATE execution_attempt SET late = 1, updated_at = ? WHERE id = ?", [])')).toEqual([]);
  });
});

it.each([
  [String.raw`tx.run("UPDATE \"task\" SET phase = ?", ["ready"])`, ["UPDATE task"]],
  ['tx.run("UPDATE [execution_attempt] AS a SET [execution_state]=?")', ["UPDATE execution_attempt SET execution_state"]],
  ['tx.run("UPDATE execution_attempt SET late=1 WHERE id=?; UPDATE [execution_attempt] SET [execution_state]=?")', ["UPDATE execution_attempt SET execution_state"]],
  ['tx.run("UPDATE execution_attempt SET late=1 WHERE id=?")', []],
] as const)("T639-02: %s", (source, expected) => {
  expect(directWrites(source)).toEqual(expected);
});

const binding = { taskId: "t1", attemptId: "a1", action: "reassign" } as const;
const literal = { owner: { assurance: "A2", proof_kind: "session" }, taskId: "t1", attemptId: "a1" };

it("P3D-04b: переназначение отклоняет подделку, чужую задачу и повтор", () => {
  const task = { id: "t1", sideEffecting: true, reassignOnTimeout: false };
  const evidence = { oldAttemptId: "a1", oldAttemptState: "running", stopConfirmations: [], isolation: null };
  const env = createEnv();
  try {
    const key = ownerKey(env);
    giveOwnerKey(env.uow, key.public_key, KDF, T0);
    const command = envelope({ name: "task.reassign", payload: { taskId: "t1", attemptId: "a1" } });
    const proof = buildProof(env, key, command);
    const ownerVerifier = composeOwnerVerifier({ ...verifierDeps(env), now: () => T0 });
    const apply = (token: OwnerConfirmation) => canReassign(task, evidence, token, { ownerVerifier });
    const denied = { outcome: "denied", code: "reassign_denied", reason: "owner_not_verified" };
    expect(apply(true as unknown as OwnerConfirmation)).toEqual(denied);
    expect(apply(literal as unknown as OwnerConfirmation)).toEqual(denied);
    expect(ownerVerifier.run((tx, verify) => {
      const result = verify(proof, command, "grant.expand");
      if (!result.ok) throw new Error(result.code);
      expect(() => withOwnerConfirmation(ownerVerifier, tx, result.value, { ...binding, taskId: "t2" }, apply)).toThrow("owner_not_verified");
      withOwnerConfirmation(ownerVerifier, tx, result.value, binding, token => {
        expect(canReassign({ ...task, id: "t2" }, evidence, token, { ownerVerifier })).toEqual(denied);
        expect(apply(token)).toEqual({ outcome: "allowed", via: "owner_decision" });
        expect(apply(token)).toEqual(denied);
      });
      settleApproval(tx, command.command_id, "ok", T0);
    }).ok).toBe(true);
  } finally {
    env.st.close();
  }
});

// Обработчиков команд с правом выпуска пока нет. Композиции нужен только ownerVerifier.
const issuers = new Set<string>();
const issuerPath = "src/core/application/assurance/owner-confirmation.ts";
const probe = "src/core/orchestration/__owner_probe_";
const compositionProbe = "src/composition/__owner_probe_";
const loaders = {
  reflectedLoader: `import p from "node:process";
    const api=Reflect.get(p,"getBuiltinModule")("module")!;
    const load=Reflect.get(api,"createRequire")(import.meta.url);
    console.log(typeof load,load("node:path").basename("/qa/ok"))`,
  reflectedBuiltin: 'import p from "node:process"; const api=Reflect.get(p,"getBuiltinModule")("module")!',
  reflectedFactory: 'const load=Reflect.get(api,"createRequire")(import.meta.url)',
  reflectedWrapped: '((Reflect as any)[(`get` as const)]! as any)?.(x, (`require` satisfies string)!)',
  reflectedArgument: 'Reflect.get(eval, "title")',
  labelRead: 'labels.eval',
  builtinNeutral: 'import { isBuiltin } from "module"',
  wrappedEval: 'const execute = (eval as any)!',
  wrappedFunction: 'const construct = (Function as any)!',
  nestedEval: 'new Proxy({}, {get(){return eval}})',
  quotedFactoryImport: 'import { "createRequire" as make } from "shim"',
  quotedEvalExport: 'export { "eval" as run } from "shim"',
  processBuiltin: 'const api=process.getBuiltinModule("module"); const key="createRequire"; api[key]',
  processBuiltinKey: 'const get=process["getBuiltinModule"]',
  processAlias: 'const p=process; p[k]',
  processGetter: 'Reflect.get(process,"mainModule")',
  functionWrapped: 'new (Function as any)("return 1")',
  mainDestructure: 'const { "mainModule": m }=obj',
  factory: 'import { createRequire } from "module"; const r = createRequire(import.meta.url)',
  factoryAlias: 'import { createRequire as make } from "node:module"; make(import.meta.url)("../core/application/assurance/owner-confirmation.ts")',
  factoryNamespace: 'import * as n from "node:module"; const m=n; const f=m.createRequire',
  factoryQuoted: 'const { "createRequire": make } = api',
  factoryKey: 'const make = api["createRequire"]',
  builtinOnly: 'import { builtinModules } from "node:module"',
  builtinStar: 'export * from "module"',
  builtinDynamic: 'import(`node:module`)',
  builtinRequire: 'require("module")',
  main: 'const m = process.mainModule',
  mainComputed: 'const k="require"; process.mainModule?.[k]("../core/application/assurance/owner-confirmation.ts")',
  mainQuoted: 'const m = process["mainModule"]',
  mainVariable: 'const k="mainModule"; process[k]',
  mainBinding: 'const {mainModule:m}=process',
  evalCall: 'eval("import(path)")',
  evalAlias: 'const run=eval',
  constructorCall: 'new Function("return import(path)")()',
  functionCall: 'Function("return import(path)")()',
  functionAlias: 'const run=Function',
  globalEval: 'globalThis["eval"]("code")',
  globalFunction: 'global["Function"]("code")',
  windowComputed: 'const k="createRequire"; window[k]',
  unresolvedExport: 'export * from "./missing"',
  F01: 'let r; ({require:r}=module); r.call(module,"../core/application/assurance/owner-confirmation.ts")',
  F02: 'let r; ({"require":r}=module); r.call(module,"../core/application/assurance/owner-confirmation.ts")',
  F03: 'const k="require"; module[k]("../core/application/assurance/owner-confirmation.ts")',
  F04: 'const m=module; m["require"]("../core/application/assurance/owner-confirmation.ts")',
  assignOnly: "let r; ({require:r}=module)",
  quotedOnly: 'let r; ({"require":r}=module)',
  aliasOnly: "const m=module",
  globalThisValue: "const m=globalThis",
  globalValue: "const m=global",
  selfValue: "const m=self",
  windowValue: "const m=window",
  requireValue: "const r=require",
  dynamicPath: "import(path)",
  ambient: "export {}; declare const module: unknown; const m=module",
  short: "const ref={module}",
  extracted: 'let r; ({nested:{"require":r}}=obj)',
  bracketValue: 'const r=obj["require"]',
  extraArg: 'require("../core/application/assurance/owner-proof.ts", self)',
  missing: 'import("./missing")',
  missingNamed: 'import { x } from "./missing"',
  malformed: "const x = ;",
  outsideUi: "const width=window.innerWidth",
  quotedExport: 'export { "withOwnerConfirmation" as "issue" } from "../core/application/assurance/owner-confirmation.ts"',
  quotedAlias: 'export { "withOwnerConfirmation" as issue } from "../core/application/assurance/owner-confirmation.ts"',
  quotedImport: 'import { "withOwnerConfirmation" as issue } from "../core/application/assurance/owner-confirmation.ts"; export { issue }',
  concat: 'const mod = import("../core/application/assurance/" + "owner-confirmation.ts")',
  variable: 'const path = "../core/application/assurance/owner-confirmation.ts"; const mod = import(path)',
  interpolate: 'const mod = import(`../core/application/assurance/${"owner-confirmation"}.ts`)',
  conditional: 'const mod = import(true ? "./a" : "./b")',
  requireCall: 'const mod = require.call(null, "../core/application/assurance/owner-confirmation.ts")',
  indirect: 'const r = require; r("../core/application/assurance/owner-confirmation.ts")',
  unrelated: 'const r = require; r("./unrelated")',
  computedRequire: 'const path = "./unrelated"; require(path)',
  moduleAlias: 'const r = module["require"]; r("./unrelated")',
  destructured: 'const { require: r } = module; r("./unrelated")',
  globalAlias: 'const r = globalThis["require"]; r("./unrelated")',
  computedDestructure: 'const { ["require"]: r } = module; r("./unrelated")',
  noArgument: 'require()',
  wrappedControl: 'const r = (require as Function); r("./unrelated")',
  moduleRequire: 'const mod = module.require("../core/application/assurance/owner-confirmation.ts")',
  bracket: 'const mod = module["require"]("../core/application/assurance/owner-confirmation.ts")',
  require: 'export const issue = require("../core/application/assurance/owner-confirmation.ts")["withOwnerConfirmation"]',
  parentheses: 'export const load = () => import(("../core/application/assurance/owner-confirmation.ts"))',
  wrapped: 'const mod = (require)(("../core/application/assurance/owner-confirmation.ts" as const)!)',
  satisfies: 'const mod = import(("../core/application/assurance/owner-confirmation" satisfies string))',
  assertion: 'const mod = require(<string>"../core/application/assurance/owner-confirmation.js")',
  template: 'const mod = import(`../core/application/assurance/owner-confirmation.ts`)',
  equals: 'import mod = require("../core/application/assurance/owner-confirmation.ts")',
  namespaceExport: 'export * as api from "../core/application/assurance/owner-confirmation.ts"',
  importType: 'type API = typeof import("../core/application/assurance/owner-confirmation.ts")',
  sideEffect: 'import "../core/application/assurance/owner-confirmation.ts"',
};
const loaderFiles: (readonly [string, string])[] = Object.entries(loaders).map(([name, source]) => [compositionProbe + name + ".ts", source] as const);
// S1–S2. Список из T966 независим от множества имён в стороже.
for (const key of ["require", "createRequire", "mainModule", "getBuiltinModule", "eval", "Function"]) {
  const cases = {
    value: `const r = ${key}`,
    dot: `p.${key}`,
    optional: `p?.${key}`,
    bracket: `p["${key}"]`,
    optionalBracket: `p?.["${key}"]`,
    binding: `const {${key}:r}=p`,
    assignment: `let r; ({"${key}":r}=p)`,
    imported: `import { "${key}" as r } from "shim"`,
    reexported: `export { "${key}" as "r" } from "shim"`,
    reflect: `Reflect.get(x,"${key}")`,
    reflectOptional: `Reflect["get"]?.(x,"${key}")`,
  };
  for (const [kind, source] of Object.entries(cases)) {
    loaderFiles.push([compositionProbe + key + "_" + kind + ".ts", source]);
  }
}
loaderFiles.push(
  ["src/nested/tests/support/arch-fixtures.ts", 'import { builtinModules } from "node:module"'],
  ["src/ui/__owner_probe_postfix.ts", "window.innerWidth++"],
  ["src/ui/__owner_probe_optional.ts", "globalThis.process.env"],
  ["src/ui/__owner_probe_write.ts", "window.innerWidth = 0"],
  ["src/ui/__owner_probe_delete.ts", "delete globalThis.process?.env"],
  ["src/ui/__owner_probe_mixed.ts", "const width = window.innerWidth; const m = window"],
  ["src/ui/__owner_probe_listen_other.ts", 'window.addEventListener("message", () => {})'],
  ["src/ui/__owner_probe_listen_name.ts", 'const n: string = "focus"; window.addEventListener(n, () => {})'],
  ["src/ui/__owner_probe_listen_value.ts", "const add = window.addEventListener"],
  ["src/core/__owner_probe_listen_outside.ts", 'window.addEventListener("focus", () => {})'],
);
const samples: Record<string, string> = {
  ...Object.fromEntries(loaderFiles),
  [compositionProbe + "reflectTitle.ts"]: 'Reflect.get(x,"title")',
  [compositionProbe + "reflectKey.ts"]: 'Reflect["get"]?.(x, "title")',
  [compositionProbe + "mentions.ts"]: 'const words=["module","node:module","createRequire","mainModule","eval","Function","require"]',
  [compositionProbe + "comments.ts"]: '// require module node:module createRequire process.mainModule eval new Function()',
  [compositionProbe + "functionType.ts"]: 'type Callback = Function',
  [compositionProbe + "process.ts"]: 'const pid=process.pid; const env=process.env',
  [compositionProbe + "builtin.ts"]: 'import { join } from "node:path"',
  [compositionProbe + "controlKeys.ts"]: 'const names={createRequire:1,eval:2,Function:3,mainModule:4}',
  "src/ui/__owner_probe_reads.ts": "typeof (window!); (window).innerWidth; window.localStorage; (globalThis as any).process?.env; window.addEventListener('focus', () => {}); window.removeEventListener('focus', () => {})",
  [compositionProbe + "labels.ts"]: 'const labels={module:"module", global:true}; // require',
  [compositionProbe + "local.ts"]: 'function local(module: string) { const window=module; return {window} }',
  [compositionProbe + "wrappedProof.ts"]: '(require as Function)(`../core/application/assurance/owner-proof.ts` as const)',
  [compositionProbe + "property.ts"]: 'const labels = { require: "загрузка" }',
  [compositionProbe + "control.ts"]: 'const mod = require("../core/application/assurance/owner-proof.ts"); import(("../core/application/assurance/owner-proof.ts"))',
  [compositionProbe + "verifier.ts"]: 'import { ownerVerifier } from "../core/application/assurance/owner-confirmation.ts"; export const v = ownerVerifier',
  [compositionProbe + "allowed.ts"]: 'export { ownerVerifier } from "../core/application/assurance/owner-confirmation.ts"',
  [compositionProbe + "allowedQuoted.ts"]: 'export { "ownerVerifier" as "v" } from "../core/application/assurance/owner-confirmation.ts"',
  [probe + "direct.ts"]: 'import { withOwnerConfirmation } from "../application/assurance/owner-confirmation.ts"',
  [probe + "alias.ts"]: 'import { withOwnerConfirmation as w } from "../application/assurance/owner-confirmation.ts"',
  [probe + "namespace.ts"]: 'import * as ns from "../application/assurance/owner-confirmation.ts"; ns.withOwnerConfirmation',
  [probe + "named.ts"]: 'export { withOwnerConfirmation as w } from "../application/assurance/owner-confirmation.ts"',
  [probe + "barrel.ts"]: 'export * from "../application/assurance/owner-confirmation.ts"',
  [probe + "dynamic.ts"]: 'const mod = import("../application/assurance/owner-confirmation.ts")',
  [probe + "unrelated.ts"]: 'function withOwnerConfirmation() {}',
};

function issuerProgram() {
  const options = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [], noLib: true, jsx: ts.JsxEmit.Preserve };
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  host.readFile = file => samples[file] ?? read(file);
  const files = ts.sys.readDirectory(".", [".ts", ".tsx", ".mts", ".cts"], ["node_modules", "dist", "**/*.test.ts", "**/*.test.tsx"]);
  for (const file of Object.keys(samples)) expect(ts.sys.fileExists(file)).toBe(false);
  // Импорт из composition может разрешить файл выдачи до его обхода по относительному пути.
  return ts.createProgram([compositionProbe + "verifier.ts", ts.sys.resolvePath(issuerPath), ...files, ...Object.keys(samples)], options, host);
}

function unwrap(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isTypeAssertionExpression(expr)
    || ts.isNonNullExpression(expr) || ts.isSatisfiesExpression(expr)) expr = expr.expression;
  return expr;
}

const restrictedNames = new Set(["require", "createRequire", "mainModule", "getBuiltinModule", "eval", "Function"]);
const moduleSources = new Set(["module", "node:module"]);

function restrictedKey(key: ts.Node | undefined): boolean {
  if (!key) return false;
  const name = ts.isComputedPropertyName(key) ? unwrap(key.expression) : key;
  return (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && restrictedNames.has(name.text);
}

function isReflectGet(callee: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
  const receiver = unwrap(callee.expression);
  if (!ts.isIdentifier(receiver) || receiver.text !== "Reflect") return false;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "get";
  const method = unwrap(callee.argumentExpression);
  return ts.isStringLiteralLike(method) && method.text === "get";
}

function reflectedAccess(call: ts.CallExpression): boolean {
  if (!isReflectGet(unwrap(call.expression)) || !call.arguments[1]) return false;
  const key = unwrap(call.arguments[1]);
  return ts.isStringLiteralLike(key) && restrictedNames.has(key.text);
}

function isLoader(expr: ts.Expression): boolean {
  return expr.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(expr) && expr.text === "require");
}

function outer(expr: ts.Expression): ts.Expression {
  while (ts.isExpression(expr.parent) && unwrap(expr.parent) === unwrap(expr)) expr = expr.parent;
  return expr;
}

function assignmentPattern(expr: ts.Expression): boolean {
  const value = outer(expr);
  const parent = value.parent;
  if (ts.isBinaryExpression(parent)) return parent.left === value && ts.SyntaxKind.FirstAssignment <= parent.operatorToken.kind
    && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === value;
  if (ts.isPropertyAssignment(parent)) return assignmentPattern(parent.parent);
  return ts.isArrayLiteralExpression(parent) && assignmentPattern(parent);
}

function localBinding(id: ts.Identifier, checker: ts.TypeChecker): boolean {
  const symbol = ts.isShorthandPropertyAssignment(id.parent)
    ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
  const decl = symbol?.valueDeclaration;
  if (!decl || decl.getSourceFile() !== id.getSourceFile()) return false;
  if (ts.findAncestor(decl, n => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword))) return false;
  return implementedBinding(decl);
}

function implementedBinding(decl: ts.Declaration): boolean {
  if (ts.isBindingElement(decl)) return implementedBinding(decl.parent.parent);
  if (ts.isVariableDeclaration(decl)) return true;
  return ts.isParameter(decl) && "body" in decl.parent && !!decl.parent.body;
}

function readAccess(access: ts.PropertyAccessExpression): boolean {
  const parent = outer(access).parent;
  if (ts.isDeleteExpression(parent) || ts.isPostfixUnaryExpression(parent)) return false;
  if (ts.isPrefixUnaryExpression(parent)) {
    return parent.operator !== ts.SyntaxKind.PlusPlusToken && parent.operator !== ts.SyntaxKind.MinusMinusToken;
  }
  return !assignmentPattern(access);
}

function processEnvRead(access: ts.PropertyAccessExpression): boolean {
  const env = outer(access).parent;
  return ts.isPropertyAccessExpression(env) && !!env.questionDotToken && env.name.text === "env" && readAccess(env);
}

/** D1113: возврат в окно браузера виден только по `focus` самого window; разрешён прямой вызов с этим литералом. */
function focusListener(access: ts.PropertyAccessExpression): boolean {
  const call = outer(access).parent;
  if (!["addEventListener", "removeEventListener"].includes(access.name.text) || !ts.isCallExpression(call)) return false;
  const [event] = call.arguments;
  return unwrap(call.expression) === access && !!event && ts.isStringLiteralLike(event) && event.text === "focus";
}

function uiRead(id: ts.Identifier): boolean {
  const access = outer(id).parent;
  if (ts.isTypeOfExpression(access)) return id.text === "window";
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken) return false;
  if (id.text === "window") return focusListener(access) || (["innerWidth", "localStorage"].includes(access.name.text) && readAccess(access));
  return id.text === "globalThis" && access.name.text === "process" && processEnvRead(access);
}

const receivers = new Set(["module", "globalThis", "global", "self", "window"]);

// Нельзя унести process в псевдоним или получить mainModule по неизвестному ключу.
function processReceiver(id: ts.Identifier): boolean {
  const parent = outer(id).parent;
  if (ts.isPropertyAccessExpression(parent) || ts.isPropertySignature(parent)) return false;
  if (ts.isElementAccessExpression(parent)) return !ts.isStringLiteralLike(unwrap(parent.argumentExpression));
  return !ts.isTypeReferenceNode(parent);
}

function forbiddenReceiver(id: ts.Identifier, checker: ts.TypeChecker): boolean {
  const parent = id.parent;
  if (!receivers.has(id.text)) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === id) return false;
  if (localBinding(id, checker)) return false;
  return !/(^|\/)src\/ui\//.test(id.getSourceFile().fileName) || !uiRead(id);
}

function builtinListOnly(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  const bindings = clause?.namedBindings;
  if (node.attributes || clause?.isTypeOnly || clause?.name) return false;
  if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length !== 1) return false;
  const [item] = bindings.elements;
  return !item.isTypeOnly && !item.propertyName && item.name.text === "builtinModules";
}

function forbiddenImport(node: ts.ImportDeclaration, checker: ts.TypeChecker): boolean {
  const source = node.moduleSpecifier;
  if (unresolvedLocal(source, checker)) return true;
  if (!ts.isStringLiteralLike(source) || !moduleSources.has(source.text)) return false;
  // Архитектурный тест читает только список встроенных модулей. Остальной файл проверяется.
  return ts.sys.resolvePath(node.getSourceFile().fileName) !== ts.sys.resolvePath("tests/support/arch-fixtures.ts")
    || source.text !== "node:module" || !builtinListOnly(node);
}

function unresolvedLocal(specifier: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!ts.isStringLiteralLike(specifier)) return true;
  return /^[./]/.test(specifier.text) && !checker.getSymbolAtLocation(specifier);
}

function moduleArgument(node: ts.Node): ts.Expression | undefined {
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportDeclaration(node) && !node.importClause) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  return undefined;
}

function referencesIssuer(file: ts.SourceFile, program: ts.Program, issuer: ts.Symbol) {
  const checker = program.getTypeChecker();
  function matches(symbol: ts.Symbol | undefined): boolean {
    if (!symbol) return false;
    return (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol) === issuer;
  }
  function exportsIssuer(node: ts.Node) {
    const mod = checker.getSymbolAtLocation(node);
    return !!mod && checker.getExportsOfModule(mod).some(matches);
  }
  function forbiddenLoad(argument: ts.Expression | undefined) {
    if (!argument) return true;
    const specifier = unwrap(argument);
    if (!ts.isStringLiteralLike(specifier) || moduleSources.has(specifier.text)) return true;
    const { resolvedModule } = ts.resolveModuleName(specifier.text, file.fileName, program.getCompilerOptions(), ts.sys);
    const target = resolvedModule && program.getSourceFile(resolvedModule.resolvedFileName);
    return target ? exportsIssuer(target) : /^[./]/.test(specifier.text);
  }
  function forbiddenExport(node: ts.ExportDeclaration) {
    if (node.moduleSpecifier && unresolvedLocal(node.moduleSpecifier, checker)) return true;
    if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier) && moduleSources.has(node.moduleSpecifier.text)) return true;
    if (node.exportClause && ts.isNamedExports(node.exportClause)) {
      return node.exportClause.elements.some(spec => matches(checker.getExportSpecifierLocalTargetSymbol(spec)));
    }
    return !!node.moduleSpecifier && exportsIssuer(node.moduleSpecifier);
  }
  function identifierReference(node: ts.Identifier) {
    if (ts.isPropertyAssignment(node.parent) && node.parent.name === node) return false;
    if (restrictedNames.has(node.text)) return node.text !== "Function" || !ts.isTypeReferenceNode(node.parent);
    if (node.text === "process" && processReceiver(node)) return true;
    return forbiddenReceiver(node, checker) || matches(checker.getSymbolAtLocation(node));
  }
  function forbiddenSpecifier(node: ts.Node) {
    if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) return restrictedKey(node.propertyName ?? node.name);
    return false;
  }
  function forbiddenReference(node: ts.Node) {
    if (ts.isIdentifier(node)) return identifierReference(node);
    if (forbiddenSpecifier(node)) return true;
    if (ts.isPropertyAssignment(node)) return restrictedKey(node.name) && assignmentPattern(node.parent);
    if (ts.isElementAccessExpression(node)) return restrictedKey(unwrap(node.argumentExpression));
    if (ts.isExportDeclaration(node)) return forbiddenExport(node);
    if (ts.isImportDeclaration(node)) return forbiddenImport(node, checker);
    if (ts.isNamespaceImport(node)) return exportsIssuer(node.parent.parent.moduleSpecifier);
    if (ts.isBindingElement(node)) return restrictedKey(node.propertyName);
    return false;
  }
  function visit(node: ts.Node): boolean {
    // D192: только прямой вызов с литералом освобождает сам загрузчик от запрета.
    // Остальные аргументы (включая options у import) тоже могут содержать загрузку.
    if (ts.isCallExpression(node) && isLoader(unwrap(node.expression))) {
      return forbiddenLoad(node.arguments[0]) || node.arguments.some(visit);
    }
    if (ts.isCallExpression(node) && reflectedAccess(node)) return true;
    if (forbiddenReference(node)) return true;
    const argument = moduleArgument(node);
    if (argument && forbiddenLoad(argument)) return true;
    return !!ts.forEachChild(node, child => visit(child) || undefined);
  }
  return program.getSyntacticDiagnostics(file).length > 0 || visit(file);
}

it("P3D-04b: только обработчики команд получают символ выпуска, включая псевдонимы и реэкспорты", () => {
  const program = issuerProgram();
  const checker = program.getTypeChecker();
  const issuerFile = program.getSourceFile(issuerPath)!;
  const mod = checker.getSymbolAtLocation(issuerFile)!;
  const issuer = checker.getExportsOfModule(mod).find(s => s.name === "withOwnerConfirmation")!;
  expect(issuer).toBeDefined();
  const violations = program.getSourceFiles()
    .filter(f => !f.isDeclarationFile && f !== issuerFile && !issuers.has(f.fileName) && !/\.test\.tsx?$/.test(f.fileName))
    .filter(f => referencesIssuer(f, program, issuer)).map(f => f.fileName).sort();
  for (const [file, source] of loaderFiles) expect.soft(violations, source).toContain(file);
  const fixtures = new Set(loaderFiles.map(([file]) => file));
  expect(violations.filter(file => !fixtures.has(file))).toEqual([
    "src/core/orchestration/__owner_probe_alias.ts", "src/core/orchestration/__owner_probe_barrel.ts",
    "src/core/orchestration/__owner_probe_direct.ts", "src/core/orchestration/__owner_probe_dynamic.ts",
    "src/core/orchestration/__owner_probe_named.ts", "src/core/orchestration/__owner_probe_namespace.ts",
  ]);
}, 30000);

// S3. Подмена только в памяти, чтобы проверить варианты на самом разрешённом пути.
const archImports = [
  ['import { builtinModules } from "node:module"', false],
  ['import { builtinModules as names } from "node:module"', true],
  ['import api, { builtinModules } from "node:module"', true],
  ['import { builtinModules, isBuiltin } from "node:module"', true],
  ['import { builtinModules } from "module"', true],
  ['import { builtinModules } from "node:module"; eval("code")', true],
  ['import { builtinModules } from "node:module" with { type: "json" }', true],
  ['import type { builtinModules } from "node:module"', true],
  ['import { type builtinModules } from "node:module"', true],
] as const;

function archImportViolation(source: string): boolean {
  const path = "tests/support/arch-fixtures.ts";
  const options = { types: [], noLib: true, noResolve: true };
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  host.readFile = file => file === path ? source : read(file);
  const program = ts.createProgram([path, issuerPath], options, host);
  const checker = program.getTypeChecker();
  const mod = checker.getSymbolAtLocation(program.getSourceFile(issuerPath)!)!;
  const issuer = checker.getExportsOfModule(mod).find(s => s.name === "withOwnerConfirmation")!;
  expect(issuer).toBeDefined();
  const file = program.getSourceFile(path)!;
  expect(file.text).toBe(source);
  return referencesIssuer(file, program, issuer);
}

it.each(archImports)("S3: tests/support/arch-fixtures.ts — %s", (source, violation) => {
  expect(archImportViolation(source)).toBe(violation);
});

it("T856: от подписанной команды до приёма в одной транзакции, чужая привязка и повтор запрещены", () => {
  const h = createHarness({ sideEffecting: true });
  try {
    const env: Env = {
      st: h.st, uow: h.uow, crypto: createFakeCrypto(), clock: { now: T0 },
      envMode: "P", seq: 0, newId: h.deps.newId,
    };
    const key = ownerKey(env);
    giveOwnerKey(env.uow, key.public_key, KDF, T0);
    h.st.port.run("UPDATE execution_attempt SET execution_state='running' WHERE id='at1'");
    const command = envelope({ name: "result.accept_override", payload: { taskId: "t1", attemptId: "at1" } });
    const proof = buildProof(env, key, command);
    const input = {
      attempt_id: "at1", assignment_id: "as1", epoch: 3, fence_epoch: 3, fence_attempt: 1, outcome: "finished", correlation_id: "cr1",
    } as const;
    const ownerVerifier = composeOwnerVerifier({ ...verifierDeps(env), now: () => T0 });
    expect(ownerVerifier.run((tx, verify) => {
      const result = verify(proof, command, "grant.expand");
      if (!result.ok) throw new Error(result.code);
      const apply = (ownerConfirmation: OwnerConfirmation) =>
        acceptResult(tx, { ...h.deps, mode: "accept_result", ownerVerifier, ownerConfirmation }, input);
      const target = { taskId: "t1", attemptId: "at1", action: "accept_result" } as const;
      expect(() => withOwnerConfirmation(ownerVerifier, tx, result.value, { ...target, taskId: "t2" }, apply)).toThrow("owner_not_verified");
      withOwnerConfirmation(ownerVerifier, tx, result.value, target, token => {
        expect(apply(token)).toEqual({ outcome: "accepted" });
        expect(() => apply(token)).toThrow("owner_not_verified");
      });
      settleApproval(tx, command.command_id, "ok", T0);
    }).ok).toBe(true);
    expect(h.sql("SELECT outcome FROM approval")).toEqual([{ outcome: "ok" }]);
    expect(h.sql("SELECT execution_state FROM execution_attempt")).toEqual([{ execution_state: "finished" }]);
    expect(h.sql("SELECT action FROM event WHERE action LIKE 'fencing.%'")).toEqual([{ action: "fencing.result_accepted" }]);
  } finally {
    h.close();
  }
});
