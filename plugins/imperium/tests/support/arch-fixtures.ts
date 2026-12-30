// Scanner and rules behind tests/architecture.test.ts (C-BND-1).
// Pure on an in-memory tree, so tests feed it fixture trees; `loadTree` reads the real src/.
// Sources are parsed into a syntax tree (the `typescript` devDependency), not matched line by line.
// Rules: ADR-0001 (module graph, layers outside the graph) and ADR-0007 §2-§3. Do not loosen them
// to let an import pass: add a port in src/core and an adapter in src/adapters/bb instead.
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, posix, relative, sep } from "node:path";
import ts from "typescript";

/** Plugin-relative POSIX path -> file source. */
export type Tree = Record<string, string>;

/** ADR-0001 machine-readable edges. Written by hand, never derived from code. */
export const MODULE_GRAPH: Readonly<Record<string, readonly string[]>> = {
  domain: [],
  i18n: [],
  ports: ["domain"],
  storage: ["domain", "ports"],
  application: ["domain", "i18n", "ports", "storage"],
  organization: ["domain", "i18n", "ports", "storage"],
  capabilities: ["domain", "i18n", "ports", "storage", "organization"],
  mcp: ["domain", "i18n", "ports", "storage", "capabilities"],
  planning: ["domain", "i18n", "ports", "storage"],
  context: ["domain", "i18n", "ports", "storage"],
  quality: ["domain", "i18n", "ports", "storage"],
  orchestration: ["domain", "i18n", "ports", "storage", "organization", "capabilities", "context"],
  federation: ["domain", "i18n", "ports", "storage"],
  supervision: ["domain", "i18n", "ports", "storage", "orchestration"],
  observability: ["domain", "i18n", "ports", "storage"],
  upstreams: ["domain", "i18n", "ports", "storage"],
  retention: ["domain", "ports", "storage", "context", "quality"],
};

export const CORE_PACKAGES: readonly string[] = ["zod"];
export const UI_PACKAGES: readonly string[] = ["react", "@/components", "@/lib", "@/hooks"];
/** Пакеты, разрешённые одному каталогу `src/ui` (ADR-0007; D854: примитивы ключа владельца, D387/D390). */
export const UI_SCOPED_PACKAGES: Readonly<Record<string, string>> = { "@noble/hashes": "src/ui/owner", "@noble/curves": "src/ui/owner" };
/** Core modules `src/ui` may import (ADR-0001, "Слои вне графа ядра"). */
export const UI_CORE_MODULES: readonly string[] = ["domain", "application", "i18n"];
export const SQLITE_DRIVERS: readonly string[] = ["better-sqlite3", "node:sqlite", "sqlite3", "bun:sqlite", "sql.js"];
/** Files that may import `child_process`; a new file needs a package card and a reason. */
export const CHILD_PROCESS_FILES: readonly string[] = ["src/adapters/bb/mcp-stdio.ts"];
/** Второе исключение (T1556): окно отпечатка показывает своя программа macOS — без запуска процесса его не получить. */
export const PRESENCE_PROCESS_FILE = "src/adapters/bb/owner-presence.ts";
/** The one adapter file that calls the host `spawn`/`send`/`stop`/`archive` (implements `ThreadsPort`). */
export const THREADS_PORT_FILE = "src/adapters/bb/threads.ts";
/** Packages a `*.test.*` file inside src may import in addition to its layer's packages. */
export const TEST_TOOL_PACKAGES: readonly string[] = ["vitest", "fast-check"];

/** Unique method names of ThreadsPort and FederationOut (ADR-0007 §3.4 (i)). */
export const PORT_METHODS: readonly string[] = ["spawnThread", "sendToThread", "stopThread", "archiveThread", "sendToNode"];
/** Host methods of the `….threads` chain that drive a thread (ADR-0007 §3.4 (ii)). */
export const HOST_METHODS: readonly string[] = ["spawn", "send", "stop", "archive"];
/** The only files that may use the host `….threads.spawn|send|stop|archive` chain (ADR-0007 §3.4 (ii)). */
export const HOST_THREADS_FILES: readonly string[] = ["src/adapters/bb/threads.ts", "src/adapters/bb/threads.test.ts"];
/**
 * P3A-02g (T380/T381): the closed list of non-mutating host calls on `….sdk.threads`. A call of one of them is allowed
 * only in `src/adapters/bb/**`; every other member is a violation outside the two literal files (allow-list, not deny-list).
 * Paths with a dot are members of a nested area (`events.list`).
 */
export const HOST_READ_METHODS: readonly string[] = ["get", "list", "count", "timeline", "listRunning", "getPluginMetadata", "experimental_listPluginMetadata", "defaultExecutionOptions", "events.list", "queue.list"];
/** Driver-class members: `HOST_METHODS` plus the same-class `archiveAll`/`unarchive`; only the two literal files may use them. */
export const HOST_DRIVER_METHODS: readonly string[] = ["spawn", "send", "stop", "archive", "archiveAll", "unarchive"];
/** Other mutating members (classification only; forbidden outside `threads.ts`). `queue.*` means every `queue` member except the listed read. */
export const HOST_OTHER_MUTATING_METHODS: readonly string[] = [
  "delete", "fork", "retry", "update", "updatePluginMetadata", "compact", "cancelPlan", "clearContext", "clearGoal", "editMessage", "markRead", "markUnread", "open", "paneAction", "message", "pin", "unpin",
  "reorderPinned", "restoreEnvironment", "experimental_regenerateTitle", "experimental_import", "experimental_export", "queuedMessages", "queue.*", "interactions", "tabs", "experimental_backgroundTasks",
];
/** Reads the architect has not named yet: forbidden until they enter `HOST_READ_METHODS`. */
export const HOST_UNNAMED_READ_METHODS: readonly string[] = [
  "childSummary", "conversationOutline", "search", "output", "promptHistory", "storageFiles", "storageLocation", "storagePaths", "timelineTurnSummaryDetails", "resolveMentions", "wait",
  "experimental_listAncestors", "experimental_listDescendants", "experimental_headState",
];
/**
 * P3A-02i/02j (ADR-0007 §3.4(ii-а, ii-б)): a host read named for one file only, as pairs «member of `….sdk.threads`, exact plugin path».
 * The right is a call of that member, nothing else about the host object. A new pair needs a card of the P3A-02 series and the ADR.
 */
export const HOST_SINGLE_FILE_READS: readonly (readonly [read: string, file: string])[] = [
  ["context", "src/adapters/bb/context-probe.ts"],
  ["experimental_listCascade", "src/adapters/bb/pipeline-tidy.ts"],
];
/** Members of SDK 0.6.255 absent from the architect's 0.6.216 classification: forbidden by default, reported as a request (T381). */
export const HOST_PENDING_CLASSIFICATION: readonly string[] = ["sidebarPage", "experimental_environments", "events.wait"];
export const CHILD_PROCESS_SPECIFIERS: readonly string[] = ["child_process", "node:child_process"];
/** The adapter's own test may drive the host threads double. */
export const THREADS_PORT_TEST_FILE = "src/adapters/bb/threads.test.ts";
/** Tests inside src may import these helpers; production files may not. */
export const TEST_SUPPORT_DIR = "tests/support";
/** Root files scanned in addition to src/. */
export const ROOT_FILES: readonly string[] = ["server.ts", "app.tsx"];
export const SOURCE_EXTENSIONS: readonly string[] = [".ts", ".tsx"];
/** The only non-code file types allowed in src/ (never scanned for imports); anything else is an unknown file type. */
export const NON_CODE_FILE_TYPES: readonly string[] = [".json", ".css", ".svg", ".gitkeep"];
/** OS service files that the real-tree scan skips (git ignores them); fixtures with them stay unknown file types. */
export const OS_JUNK_FILES: readonly string[] = [".DS_Store"];
export const GLOBAL_OBJECTS: readonly string[] = ["globalThis", "global", "self", "window"];
/** Properties that may not be taken out of a global object, `process`, `module` or `import.meta` (P3A-02c (1)): key -> "rule: name". */
export const FORBIDDEN_PROPERTIES = {
  process: {
    getBuiltinModule: "dynamic-import: getBuiltinModule as a value",
    binding: "dynamic-import: process.binding",
    mainModule: "dynamic-import: process.mainModule",
    dlopen: "dynamic-import: process.dlopen",
  },
  global: {
    eval: "dynamic-code: eval",
    Function: "dynamic-code: Function constructor",
    require: "dynamic-import: require as a value",
  },
  module: { require: "dynamic-import: module.require" },
  meta: {
    resolve: "dynamic-import: import.meta.resolve",
    glob: "dynamic-import: import.meta.glob",
    globEager: "dynamic-import: import.meta.glob",
  },
} as const;
const META_FORBIDDEN = Object.keys(FORBIDDEN_PROPERTIES.meta);
const VI_MODULE_METHODS = ["mock", "doMock", "unmock", "doUnmock", "importActual", "importMock"];

function isSourceFile(file: string): boolean {
  return SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));
}

function isNonCodeFile(file: string): boolean {
  const base = file.slice(file.lastIndexOf("/") + 1);
  return NON_CODE_FILE_TYPES.some((type) => base === type || (type !== ".gitkeep" && base.endsWith(type)));
}

export interface ImportRef {
  specifier: string;
  typeOnly: boolean;
}

interface Mutating {
  /** `port`: a ThreadsPort/FederationOut method name; `host`: spawn/send on a `….threads` chain. */
  kind: "port" | "host";
  name: string;
  /** Receiver chain, e.g. `bb.sdk.threads` -> ["bb", "sdk", "threads"]; "?" for an unknown segment. */
  chain: string[];
}

interface Scan {
  /** Literal specifiers in source order. */
  imports: ImportRef[];
  /** A module specifier that is not a string literal. */
  computedSpecifier: boolean;
  /** Forbidden dynamic-loading constructs, by name. */
  dynamicUse: Set<string>;
  rustBoundary: Set<string>;
  /** `eval` / `Function constructor`. */
  dynamicCode: Set<string>;
  /** Every `/// <reference …>` directive, as `attr="value"`. */
  referenceDirectives: string[];
  /** `declare global`, `declare const|let|var|function`. */
  declarations: Set<string>;
  mutating: Mutating[];
  /** The host `threads` handle stored in a variable. */
  threadsAlias: boolean;
  /** The host `….sdk.threads` object itself used as a value (argument, element, `return`, `?:`, spread, member assignment, destructuring of a non-host name). */
  threadsValue: boolean;
  /** The host `….sdk` object itself used as a value (T380+, fixture 22); judged outside `src/adapters/bb/**` only. */
  sdkValue: boolean;
  /** Members used on the host `….sdk.threads` that no older rule judges (host methods and unresolved keys are reported there): path and whether it is directly called. */
  threadsMembers: Array<{ path: string; called: boolean }>;
  /** Control statements, by keyword. */
  control: string[];
}

function unwrap(expression: ts.Expression): ts.Expression {
  let node = expression;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function nameText(name: ts.PropertyName | ts.BindingName | undefined): string | null {
  if (name === undefined) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return null;
}

function allTypeOnly(elements: ReadonlyArray<{ isTypeOnly: boolean }>): boolean {
  return elements.length > 0 && elements.every((element) => element.isTypeOnly);
}

/** True when the identifier is used as a value, not declared, named as a member or used as a type. */
function isValueReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if ((parent as { name?: unknown }).name === node) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  if (ts.isQualifiedName(parent) || ts.isTypeQueryNode(parent) || ts.isTypeReferenceNode(parent)) return false;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return false;
  return true;
}

/** `process`, or `<anything>.process` / `<anything>["process"]` (a holder object does not hide it). */
function isProcess(receiver: ts.Expression): boolean {
  const node = unwrap(receiver);
  if (ts.isIdentifier(node)) return node.text === "process";
  if (ts.isPropertyAccessExpression(node)) return node.name.text === "process";
  return ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === "process";
}

type ReceiverKind = "process" | "module" | "global" | "meta";

function receiverKind(expression: ts.Expression): ReceiverKind | null {
  const node = unwrap(expression);
  if (ts.isMetaProperty(node)) return "meta";
  if (ts.isIdentifier(node)) {
    if (node.text === "module") return "module";
    if (GLOBAL_OBJECTS.includes(node.text)) return "global";
  }
  return isProcess(node) ? "process" : null;
}

function isCallee(node: ts.Node): boolean {
  return ts.isCallExpression(node.parent) && node.parent.expression === node;
}

/** PR-03, ADR-0013 §§1–3а. Only the loader may touch the embedded module. */
export const WASM_LOADER_FILES: readonly string[] = ["src/adapters/bb/rust-core.ts"];
export const WASM_ARTIFACT_PATHS: readonly string[] = ["native/imperium-core.wasm"];

const LOADER_TEST = "src/adapters/bb/rust-core.test.ts";
const STRICT_CODEC = "src/adapters/bb/strict-json.ts";
const ACCESS = "access outside the loader";

function namedCall(node: ts.Node, name: string): node is ts.CallExpression {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;
}

function locatorAssertion(node: ts.Node): boolean {
  if (!namedCall(node, "locateRustCoreArtifact") || !namedCall(node.parent, "expect")) return false;
  const predicate = node.arguments[1];
  if (node.arguments.length !== 2 || !predicate) return false;
  return ts.isArrowFunction(predicate) || namedCall(predicate, "has") || (ts.isIdentifier(predicate) && predicate.text === "has");
}

function fixtureComparison(parent: ts.Node): boolean {
  if (namedCall(parent, "has")) return locatorAssertion(parent.parent);
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
    const arrow = ts.findAncestor(parent, ts.isArrowFunction);
    if (!arrow) return false;
    return locatorAssertion(arrow.parent) || (ts.isVariableDeclaration(arrow.parent) && nameText(arrow.parent.name) === "has");
  }
  return locatorExpectation(parent);
}

function locatorExpectation(parent: ts.Node): boolean {
  if (!ts.isCallExpression(parent) || !ts.isPropertyAccessExpression(parent.expression)) return false;
  const receiver = parent.expression.expression;
  return parent.expression.name.text === "toBe" && namedCall(receiver, "expect") && receiver.arguments.some(locatorAssertion);
}

function fixturePath(node: ts.Node, path: string): boolean {
  const parent = node.parent;
  if (path === "/nonexistent/imperium-core.wasm") return ts.isPropertyAssignment(parent) && nameText(parent.name) === "artifactPath";
  if (path === "imperium-core.wasm") {
    const fn = ts.findAncestor(parent, ts.isFunctionDeclaration);
    return namedCall(parent, "join") && parent.arguments[1] === node && fn?.name?.text === "nativeDir";
  }
  return [
    "/native/imperium-core.wasm", "/p/native/imperium-core.wasm", "/p/plugin/native/imperium-core.wasm",
    "/p/plugin/dist/native/imperium-core.wasm", "/p/plugin/src/native/imperium-core.wasm",
  ].includes(path) && fixtureComparison(parent);
}

function artifactMarker(file: string, value: string, node: ts.Node): boolean {
  const path = value.replaceAll("\\", "/");
  if (WASM_ARTIFACT_PATHS.includes(path)) return true;
  if (!/(?:^|\/)native\/|\.wasm(?:$|[?#])/i.test(path)) return false;
  return file !== LOADER_TEST || !fixturePath(node, path);
}

type Lookup = (name: ts.Identifier) => ts.Expression | undefined;

// Bind only this source, lazily. The compiler resolves shadowed names and
// parameters without reading any imports or standard library declarations.
function localConstants(source: ts.SourceFile): Lookup {
  let checker: ts.TypeChecker | undefined;
  const options = { noLib: true, noResolve: true, types: [] };
  return (name) => {
    checker ??= ts.createProgram([source.fileName], options, {
      ...ts.createCompilerHost(options),
      getSourceFile: (path) => path === source.fileName ? source : undefined,
      fileExists: (path) => path === source.fileName,
      readFile: () => undefined,
      directoryExists: () => false,
    }).getTypeChecker();
    const symbol = ts.isShorthandPropertyAssignment(name.parent) ? checker.getShorthandAssignmentValueSymbol(name.parent) : checker.getSymbolAtLocation(name);
    const decl = symbol?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isVariableDeclarationList(decl.parent)) return undefined;
    return decl.parent.flags & ts.NodeFlags.Const ? decl.initializer : undefined;
  };
}

// Values are partial: keys of an envelope are known even when its payload is not.
interface StaticValue {
  text?: string;
  fields?: Map<string, StaticValue>;
  items?: string[];
  fromEnvelope?: boolean;
}
type Evaluate = (expression: ts.Expression) => StaticValue;
type Member = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function envelope(keys: ReadonlySet<string> | ReadonlyMap<string, StaticValue>): boolean {
  if (!keys.has("abi") || !keys.has("schema")) return false;
  return (keys.has("op") && keys.has("payload")) || (keys.has("ok") && (keys.has("result") || keys.has("error")));
}

function abiValue(value: StaticValue): boolean {
  if (value.fromEnvelope) return true;
  if (value.fields) return envelope(value.fields);
  if (!value.text?.trimStart().startsWith("{")) return false;
  try {
    return envelope(new Set(Object.keys(JSON.parse(value.text))));
  } catch {
    return false;
  }
}

function memberKey(node: Member, evaluate: Evaluate): string | undefined {
  return ts.isPropertyAccessExpression(node) ? node.name.text : evaluate(node.argumentExpression).text;
}

function objectValue(node: ts.ObjectLiteralExpression, evaluate: Evaluate): StaticValue {
  const fields = new Map<string, StaticValue>();
  for (const prop of node.properties) {
    if (ts.isSpreadAssignment(prop)) {
      evaluate(prop.expression).fields?.forEach((value, key) => fields.set(key, value));
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      fields.set(prop.name.text, evaluate(prop.name));
    } else if (ts.isPropertyAssignment(prop)) {
      const key = ts.isComputedPropertyName(prop.name) ? evaluate(prop.name.expression).text : nameText(prop.name);
      if (key != null) fields.set(key, evaluate(prop.initializer));
    }
  }
  return { fields };
}

function memberValue(node: Member, evaluate: Evaluate): StaticValue {
  const receiver = evaluate(node.expression);
  const key = memberKey(node, evaluate);
  if (key === undefined) return {};
  const field = receiver.fields?.get(key) ?? {};
  return abiValue(receiver) ? { ...field, fromEnvelope: true } : field;
}

function strings(nodes: readonly ts.Expression[], evaluate: Evaluate): string[] | undefined {
  const parts: string[] = [];
  for (const node of nodes) {
    const value = evaluate(node).text;
    if (value === undefined) return undefined;
    parts.push(value);
  }
  return parts;
}

function templateValue(node: ts.TemplateExpression, evaluate: Evaluate): StaticValue {
  let text = node.head.text;
  for (const span of node.templateSpans) {
    const value = evaluate(span.expression).text;
    if (value === undefined) return {};
    text += value + span.literal.text;
  }
  return { text };
}

function joinNames(source: ts.SourceFile): Set<string> {
  const names = new Set(["join"]);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== "node:path") continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const spec of bindings.elements) if ((spec.propertyName ?? spec.name).text === "join") names.add(spec.name.text);
  }
  return names;
}

function stringMethod(node: Member, args: readonly ts.Expression[], evaluate: Evaluate): StaticValue {
  const key = memberKey(node, evaluate);
  const receiver = unwrap(node.expression);
  if (key === "join" && ts.isIdentifier(receiver) && receiver.text === "path") return { text: strings(args, evaluate)?.join("/") };
  if (key === "concat") return { text: strings([receiver, ...args], evaluate)?.join("") };
  if (key !== "join" || args.length > 1) return {};
  const separator = args[0] ? evaluate(args[0]).text : ",";
  return separator === undefined ? {} : { text: evaluate(receiver).items?.join(separator) };
}

function callValue(call: ts.CallExpression, evaluate: Evaluate, joins: Set<string>): StaticValue {
  const method = unwrap(call.expression);
  if (ts.isIdentifier(method) && joins.has(method.text)) return { text: strings(call.arguments, evaluate)?.join("/") };
  if (!ts.isPropertyAccessExpression(method) && !ts.isElementAccessExpression(method)) return {};
  const key = memberKey(method, evaluate);
  const first = call.arguments[0];
  if (first && (key === "encode" || key === "decode")) return { fromEnvelope: abiValue(evaluate(first)) };
  return stringMethod(method, call.arguments, evaluate);
}

function composite(node: ts.Expression, evaluate: Evaluate, joins: Set<string>): StaticValue {
  if (ts.isObjectLiteralExpression(node)) return objectValue(node, evaluate);
  if (ts.isArrayLiteralExpression(node)) return { items: strings(node.elements, evaluate) };
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return memberValue(node, evaluate);
  if (ts.isCallExpression(node)) return callValue(node, evaluate, joins);
  if (ts.isTemplateExpression(node)) return templateValue(node, evaluate);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return { text: strings([node.left, node.right], evaluate)?.join("") };
  }
  return {};
}

// T687 counts operand/initializer edges, not parentheses or type assertions.
function staticValues(source: ts.SourceFile): Evaluate {
  const lookup = localConstants(source);
  const joins = joinNames(source);
  const active = new Set<ts.Expression>();
  const resolve = (expression: ts.Expression, remaining: number): StaticValue => {
    const node = unwrap(expression);
    if (remaining < 0 || active.has(node)) return {};
    if (ts.isStringLiteralLike(node)) return { text: node.text };
    if (ts.isTypeAssertionExpression(node)) return resolve(node.expression, remaining);
    active.add(node);
    const next = (child: ts.Expression) => resolve(child, remaining - 1);
    const initializer = ts.isIdentifier(node) ? lookup(node) : undefined;
    const value = initializer ? next(initializer) : composite(node, next, joins);
    active.delete(node);
    return value;
  };
  return (node) => resolve(node, 8);
}

function isLoaderTarget(file: string, specifier: string): boolean {
  const target = resolveTarget(file, specifier.replaceAll("\\", "/").split(/[?#]/)[0] ?? "");
  return target !== null && WASM_LOADER_FILES.includes(target.replace(/(?:\.[jt]s)?$/, ".ts"));
}

function allowedBinding(file: string, spec: ts.ImportSpecifier): boolean {
  const name = (spec.propertyName ?? spec.name).text;
  if (file === LOADER_TEST) {
    return name === spec.name.text && [
      "RUST_CORE_FORBIDDEN_KEYS", "RustCoreError", "createRustCore", "locateRustCoreArtifact",
      "RustCore", "RustCoreExports", "RustCoreOptions",
    ].includes(name);
  }
  return (file === "server.ts" || file.startsWith("src/composition/")) && name === "createRustCore" && !spec.isTypeOnly;
}

function namedBindings(clause: ts.ImportClause | undefined): ts.NamedImports | undefined {
  if (!clause || clause.name || clause.isTypeOnly) return undefined;
  const bindings = clause.namedBindings;
  return bindings && ts.isNamedImports(bindings) && bindings.elements.length ? bindings : undefined;
}

function loaderBindings(source: ts.SourceFile, violations: Set<string>): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!isLoaderTarget(source.fileName, statement.moduleSpecifier.text)) continue;
    const bindings = namedBindings(statement.importClause);
    if (!bindings) {
      violations.add(ACCESS);
      continue;
    }
    for (const spec of bindings.elements) {
      names.add(spec.name.text);
      if (!allowedBinding(source.fileName, spec)) violations.add(ACCESS);
    }
  }
  return names;
}

function exportsLoader(node: ts.Node, file: string, names: Set<string>): boolean {
  if (ts.isExportAssignment(node)) {
    const value = unwrap(node.expression);
    return ts.isIdentifier(value) && names.has(value.text);
  }
  if (!ts.isExportDeclaration(node)) return false;
  if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) return isLoaderTarget(file, node.moduleSpecifier.text);
  const clause = node.exportClause;
  return !!clause && ts.isNamedExports(clause) && clause.elements.some((spec) => names.has((spec.propertyName ?? spec.name).text));
}

function referencesLoader(node: ts.Node, file: string, evaluate: Evaluate): boolean {
  if (ts.isExternalModuleReference(node)) return isLoaderTarget(file, evaluate(node.expression).text ?? "");
  if (!ts.isImportTypeNode(node) || !ts.isLiteralTypeNode(node.argument)) return false;
  const specifier = node.argument.literal;
  return ts.isStringLiteralLike(specifier) && isLoaderTarget(file, specifier.text);
}

function loadsModule(node: ts.CallExpression): boolean {
  const callee = unwrap(node.expression);
  return callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require");
}

function directJson(node: ts.CallExpression, evaluate: Evaluate): boolean {
  const method = unwrap(node.expression);
  if (!ts.isPropertyAccessExpression(method) && !ts.isElementAccessExpression(method)) return false;
  const receiver = unwrap(method.expression);
  if (!ts.isIdentifier(receiver) || receiver.text !== "JSON") return false;
  const key = memberKey(method, evaluate);
  return key === "parse" || key === "stringify";
}

function rustMarkers(node: ts.Node, file: string, evaluate: Evaluate): boolean {
  if (ts.isIdentifier(node)) {
    if (node.text === "WebAssembly") return true;
    if (node.text !== "locateRustCoreArtifact") return false;
    return file !== LOADER_TEST || !(ts.isImportSpecifier(node.parent) || locatorAssertion(node.parent));
  }
  const value = markerText(node, evaluate);
  return value !== undefined && (value === "WebAssembly" || artifactMarker(file, value, node));
}

function markerText(node: ts.Node, evaluate: Evaluate): string | undefined {
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) return node.text;
  if (ts.isBinaryExpression(node) || ts.isTemplateExpression(node) || ts.isCallExpression(node)) return evaluate(node).text;
  return undefined;
}

function rustRule(source: ts.SourceFile, violations: Set<string>): (node: ts.Node) => void {
  const file = source.fileName;
  const loader = WASM_LOADER_FILES.includes(file);
  const evaluate = staticValues(source);
  const names = loaderBindings(source, violations);
  const checkCall = (call: ts.CallExpression) => {
    const arg = call.arguments[0];
    if (arg && loadsModule(call) && isLoaderTarget(file, evaluate(arg).text ?? "")) violations.add(ACCESS);
    if (file === STRICT_CODEC || !directJson(call, evaluate)) return;
    if (loader) violations.add("use the strict codec");
    else if (arg && abiValue(evaluate(arg))) violations.add(ACCESS);
  };
  return (node) => {
    if (ts.isCallExpression(node)) checkCall(node);
    if (!loader && rustMarkers(node, file, evaluate)) violations.add(ACCESS);
    if (exportsLoader(node, file, names)) violations.add(ACCESS);
    if (referencesLoader(node, file, evaluate)) violations.add(ACCESS);
  };
}

function scan(file: string, source: string): Scan {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const out: Scan = {
    imports: [],
    computedSpecifier: false,
    dynamicUse: new Set(),
    rustBoundary: new Set(),
    dynamicCode: new Set(),
    referenceDirectives: [...source.matchAll(/^[ \t]*\/\/\/[ \t]*<reference\b([^\n]*)/gim)].map((match) => {
      const attribute = /\b(path|types|lib|no-default-lib)\s*=\s*(["'])(.*?)\2/i.exec(match[1] ?? "");
      return attribute ? `${(attribute[1] ?? "").toLowerCase()}="${attribute[3]}"` : "…";
    }),
    declarations: new Set(),
    mutating: [],
    threadsAlias: false,
    threadsValue: false,
    sdkValue: false,
    threadsMembers: [],
    control: [],
  };

  const constants = new Map<string, ts.Expression>();
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isVariableDeclarationList(node.parent) && node.parent.flags & ts.NodeFlags.Const) {
      constants.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);

  /** Constant-folds string literals, templates, `+` and `const` identifiers; null when not static. */
  const fold = (expression: ts.Expression, depth = 0): string | null => {
    if (depth > 8) return null;
    const node = unwrap(expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isIdentifier(node)) {
      const initializer = constants.get(node.text);
      return initializer ? fold(initializer, depth + 1) : null;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = fold(node.left, depth + 1);
      const right = fold(node.right, depth + 1);
      return left !== null && right !== null ? left + right : null;
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) {
        const value = fold(span.expression, depth + 1);
        if (value === null) return null;
        text += value + span.literal.text;
      }
      return text;
    }
    return null;
  };

  const isStringish = (expression: ts.Expression): boolean => {
    const node = unwrap(expression);
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return true;
    return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && (isStringish(node.left) || isStringish(node.right));
  };

  /** Name used as a key (static or string-like but unresolvable -> "computed"); null for a numeric or unknown key. */
  const keyName = (expression: ts.Expression): string | null => {
    const value = fold(expression);
    if (value !== null) return value;
    return isStringish(expression) ? "computed" : null;
  };

  const chainOf = (expression: ts.Expression): string[] => {
    const node = unwrap(expression);
    if (ts.isIdentifier(node)) return [node.text];
    if (node.kind === ts.SyntaxKind.ThisKeyword) return ["this"];
    if (ts.isPropertyAccessExpression(node)) return [...chainOf(node.expression), node.name.text];
    if (ts.isElementAccessExpression(node)) return [...chainOf(node.expression), fold(node.argumentExpression) ?? "?"];
    if (ts.isCallExpression(node)) return [...chainOf(node.expression), "()"];
    return ["?"];
  };

  const addMutating = (name: string | null, receiver: ts.Expression | undefined, unresolvedKey = false): void => {
    if (name === null && !unresolvedKey) return;
    const chain = receiver ? chainOf(receiver) : [];
    if (name !== null && PORT_METHODS.includes(name)) out.mutating.push({ kind: "port", name, chain });
    else if (chain.includes("threads") && ((unresolvedKey && name === null) || name === "computed" || (name !== null && HOST_METHODS.includes(name)))) {
      out.mutating.push({ kind: "host", name: name === null ? "computed" : name, chain });
    }
  };

  const addSpecifierArgument = (call: ts.CallExpression): void => {
    const argument = call.arguments[0];
    const value = argument === undefined ? undefined : unwrap(argument);
    if (value !== undefined && ts.isStringLiteralLike(value)) out.imports.push({ specifier: value.text, typeOnly: false });
    else out.computedSpecifier = true;
  };

  /** `….sdk.threads` (or `….sdk["threads"]`): the host handle, not a `threads` field of dependencies. */
  const isHostThreads = (expression: ts.Expression): boolean => {
    const chain = chainOf(expression);
    return chain.length >= 2 && chain[chain.length - 1] === "threads" && chain[chain.length - 2] === "sdk";
  };
  const climb = (node: ts.Node): ts.Node => {
    let current = node;
    while (
      current.parent &&
      (ts.isParenthesizedExpression(current.parent) || ts.isAsExpression(current.parent) || ts.isNonNullExpression(current.parent) || ts.isSatisfiesExpression(current.parent) || ts.isTypeAssertionExpression(current.parent))
    ) {
      current = current.parent;
    }
    return current;
  };
  const memberName = (access: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | null =>
    ts.isPropertyAccessExpression(access) ? access.name.text : fold(access.argumentExpression);
  /** P3A-02g (T380+, fixture 22): `<expr>.sdk` is a value unless it is the receiver of a member access (`bb.sdk.storage`). */
  const checkSdkValue = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): void => {
    const name = ts.isPropertyAccessExpression(node) ? node.name.text : fold(node.argumentExpression);
    if (name !== "sdk") return;
    const child = climb(node);
    const parent = child.parent;
    if (parent && (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === child) return;
    // `Reflect.get(<…>.sdk, key)` reads one member: judged by the key (threads: the value rule above; another key is allowed)
    if (parent && ts.isCallExpression(parent) && parent.arguments[0] === child) {
      const callee = unwrap(parent.expression);
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "get" && ts.isIdentifier(unwrap(callee.expression)) && (unwrap(callee.expression) as ts.Identifier).text === "Reflect") return;
    }
    out.sdkValue = true;
  };
  /** P3A-02g (review T391 R1): taking `sdk` out of any object by destructuring is the same value as `bb.sdk`; a nested pattern judges the members it takes (a rest element takes them all). */
  const sdkBinding = (key: string | null, nested: ts.ObjectBindingPattern | ts.ObjectLiteralExpression | null): void => {
    if (key !== "sdk") return;
    if (nested === null) out.sdkValue = true;
    else if (ts.isObjectBindingPattern(nested) ? nested.elements.some((e) => e.dotDotDotToken !== undefined) : nested.properties.some(ts.isSpreadAssignment)) out.sdkValue = true;
  };
  /** P3A-02h: `sdkBinding` for every key of a destructuring assignment target, at any depth and through array literals. */
  const sdkInTarget = (target: ts.Expression): void => {
    const node = unwrap(target);
    if (ts.isSpreadElement(node)) return sdkInTarget(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) return sdkInTarget(node.left);
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) sdkInTarget(element);
      return;
    }
    if (!ts.isObjectLiteralExpression(node)) return;
    for (const property of node.properties) {
      if (!ts.isShorthandPropertyAssignment(property) && !ts.isPropertyAssignment(property)) continue;
      const value = ts.isPropertyAssignment(property) ? unwrap(property.initializer) : null;
      sdkBinding(propertyKey(property.name), value !== null && ts.isObjectLiteralExpression(value) ? value : null);
      if (value !== null) sdkInTarget(value);
    }
  };
  /** P3A-02g (T380 F1): record the member taken from the host threads object, with its nested name for `events`/`queue`. */
  const recordMember = (access: ts.PropertyAccessExpression | ts.ElementAccessExpression): void => {
    const first = memberName(access);
    // host methods and unresolved keys are judged by the chain rule of P3A-02d/e/f
    if (first === null || first === "computed" || HOST_METHODS.includes(first)) return;
    let path = first;
    let outer: ts.Node = climb(access);
    if (first === "events" || first === "queue") {
      const next = outer.parent;
      if (next && (ts.isPropertyAccessExpression(next) || ts.isElementAccessExpression(next)) && next.expression === outer) {
        const second = memberName(next);
        if (second === null || HOST_METHODS.includes(second)) return;
        path = `${first}.${second}`;
        outer = climb(next);
      }
    }
    const call = outer.parent;
    out.threadsMembers.push({ path, called: call !== undefined && ts.isCallExpression(call) && call.expression === outer });
  };

  /** P3A-02g: `….sdk.threads` is a value unless it is the receiver of a member access (host methods are judged by the chain rule). */
  const checkThreadsValue = (node: ts.Expression): void => {
    if (!isHostThreads(node)) return;
    let child: ts.Node = node;
    while (
      child.parent &&
      (ts.isParenthesizedExpression(child.parent) || ts.isAsExpression(child.parent) || ts.isNonNullExpression(child.parent) || ts.isSatisfiesExpression(child.parent) || ts.isTypeAssertionExpression(child.parent))
    ) {
      child = child.parent;
    }
    const parent = child.parent;
    if (!parent) return;
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === child) {
      recordMember(parent);
      return;
    }
    /** `null` stands for a rest element or an unresolvable key: not a host method name, so a value. */
    const takesOnlyHostNames = (keys: Array<string | null>): boolean => keys.every((key) => key !== null && (HOST_METHODS.includes(key) || key === "computed"));
    if (ts.isVariableDeclaration(parent) && parent.initializer === child) {
      if (ts.isIdentifier(parent.name)) return; // an alias: reported by threadsAlias
      if (ts.isObjectBindingPattern(parent.name)) {
        const keys = parent.name.elements.map((element) =>
          element.dotDotDotToken ? null : element.propertyName && ts.isComputedPropertyName(element.propertyName) ? keyName(element.propertyName.expression) : nameText(element.propertyName ?? element.name),
        );
        if (takesOnlyHostNames(keys)) return;
      }
    } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === child) {
      const left = unwrap(parent.left);
      if (ts.isIdentifier(left)) return; // an alias: reported by threadsAlias
      if (ts.isObjectLiteralExpression(left)) {
        const keys = left.properties.map((property) => (ts.isShorthandPropertyAssignment(property) || ts.isPropertyAssignment(property) ? nameText(property.name) : null));
        if (takesOnlyHostNames(keys)) return;
      }
    }
    out.threadsValue = true;
  };

  const endsWithSdk = (expression: ts.Expression): boolean => chainOf(expression).at(-1) === "sdk";
  /**
   * A destructuring pattern that takes `threads` out of `….sdk`, directly or nested (`{ sdk: { threads: t } } = bb`), at any depth and
   * through array patterns (P3A-02h). Only static keys are judged: a computed key is a residue for review (README §2.7).
   */
  /** Elements of an array literal source (a spread of an array literal is flattened); anything else has no element-wise source (review T494 D-2). */
  const arraySources = (source: ts.Expression | undefined): ts.Expression[] => {
    if (source === undefined) return [];
    const node = unwrap(source);
    if (!ts.isArrayLiteralExpression(node)) return [];
    return node.elements.flatMap((element) => (ts.isSpreadElement(element) ? arraySources(element.expression) : [element]));
  };
  const patternTakesThreads = (pattern: ts.BindingName, fromSdk: boolean, source?: ts.Expression): boolean => {
    if (ts.isArrayBindingPattern(pattern)) {
      const sources = arraySources(source);
      return pattern.elements.some((element, index) => ts.isBindingElement(element) && patternTakesThreads(element.name, false, element.dotDotDotToken ? undefined : sources[index]));
    }
    if (!ts.isObjectBindingPattern(pattern)) return false;
    const own = fromSdk || (source !== undefined && endsWithSdk(source));
    return pattern.elements.some((element) => {
      const key = element.propertyName ? propertyKey(element.propertyName) : nameText(element.name);
      if (own && key === "threads") return true;
      return patternTakesThreads(element.name, key === "sdk");
    });
  };
  /** The same for a destructuring assignment target: `({ sdk: { threads: t } } = bb)`, `[{ sdk: { threads: t } }] = [bb]`, `for ({ … } of list)`. */
  const targetTakesThreads = (target: ts.Expression, fromSdk: boolean, source?: ts.Expression): boolean => {
    const node = unwrap(target);
    if (ts.isSpreadElement(node)) return targetTakesThreads(node.expression, fromSdk);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) return targetTakesThreads(node.left, fromSdk, source); // `{ … } = default`
    if (ts.isArrayLiteralExpression(node)) {
      const sources = arraySources(source);
      return node.elements.some((element, index) => targetTakesThreads(element, false, ts.isSpreadElement(element) ? undefined : sources[index]));
    }
    if (!ts.isObjectLiteralExpression(node)) return false;
    const own = fromSdk || (source !== undefined && endsWithSdk(source));
    return node.properties.some((property) => {
      if (ts.isShorthandPropertyAssignment(property)) return own && nameText(property.name) === "threads";
      if (!ts.isPropertyAssignment(property)) return false;
      const key = propertyKey(property.name);
      return (own && key === "threads") || targetTakesThreads(property.initializer, key === "sdk");
    });
  };

  /** Destructuring a forbidden property (`{ getBuiltinModule: g } = process`) is the same access as `process.getBuiltinModule`. */
  const forbiddenKey = (kind: ReceiverKind | null, key: string | null): void => {
    if (kind === null || key === null) return;
    const table: Record<string, string> = FORBIDDEN_PROPERTIES[kind];
    const entry = Object.hasOwn(table, key) ? table[key] : undefined;
    if (entry === undefined) return;
    const [rule, name] = entry.split(": ") as [string, string];
    (rule === "dynamic-code" ? out.dynamicCode : out.dynamicUse).add(name);
  };
  const propertyKey = (name: ts.PropertyName | ts.BindingName): string | null => (ts.isComputedPropertyName(name) ? fold(name.expression) : nameText(name));
  /** Destructuring assignment `({ a: { b } } = x)`: same keys, same nesting as a binding pattern. */
  const checkLiteralPattern = (literal: ts.ObjectLiteralExpression, kind: ReceiverKind | null): void => {
    for (const property of literal.properties) {
      if (!ts.isShorthandPropertyAssignment(property) && !ts.isPropertyAssignment(property)) continue;
      const key = propertyKey(property.name);
      forbiddenKey(kind, key);
      const value = ts.isPropertyAssignment(property) ? unwrap(property.initializer) : null;
      if (value !== null && ts.isObjectLiteralExpression(value)) checkLiteralPattern(value, kind === "global" && key === "process" ? "process" : null);
    }
  };
  const checkPattern = (pattern: ts.ObjectBindingPattern, kind: ReceiverKind | null): void => {
    for (const element of pattern.elements) {
      const key = element.propertyName ? propertyKey(element.propertyName) : nameText(element.name);
      forbiddenKey(kind, key);
      if (ts.isObjectBindingPattern(element.name) && element.initializer) checkPattern(element.name, receiverKind(element.initializer));
      if (ts.isObjectBindingPattern(element.name)) checkPattern(element.name, kind === "global" && key === "process" ? "process" : null);
    }
  };

  const checkRustBoundary = rustRule(sourceFile, out.rustBoundary);
  const visit = (node: ts.Node): void => {
    checkRustBoundary(node);
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly || (clause.name === undefined && bindings !== undefined && ts.isNamedImports(bindings) && allTypeOnly(bindings.elements)));
      out.imports.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly = node.isTypeOnly || (clause !== undefined && ts.isNamedExports(clause) && allTypeOnly(clause.elements));
      out.imports.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const expression = node.moduleReference.expression;
      if (ts.isStringLiteralLike(expression)) {
        out.imports.push({ specifier: expression.text, typeOnly: node.isTypeOnly });
      } else out.computedSpecifier = true;
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        out.imports.push({ specifier: node.argument.literal.text, typeOnly: true });
      } else out.computedSpecifier = true;
    }

    if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "global" && node.flags & ts.NodeFlags.GlobalAugmentation) out.declarations.add("declare global");
    if ((ts.isVariableStatement(node) || ts.isFunctionDeclaration(node)) && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)) {
      if (ts.isFunctionDeclaration(node)) out.declarations.add("declare function");
      else out.declarations.add(node.declarationList.flags & ts.NodeFlags.Const ? "declare const" : node.declarationList.flags & ts.NodeFlags.BlockScoped ? "declare let" : "declare var");
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === "dangerouslySetInnerHTML") out.dynamicCode.add("dangerouslySetInnerHTML");
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && nameText(node.name) === "dangerouslySetInnerHTML") {
      out.dynamicCode.add("dangerouslySetInnerHTML");
    }

    if (ts.isParameter(node) && ts.isObjectBindingPattern(node.name)) checkPattern(node.name, node.initializer ? receiverKind(node.initializer) : null);
    if (ts.isParameter(node) && patternTakesThreads(node.name, false)) out.threadsAlias = true;
    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name)) {
        if (node.initializer && isHostThreads(node.initializer)) out.threadsAlias = true;
      } else {
        if (ts.isObjectBindingPattern(node.name) && node.initializer) checkPattern(node.name, receiverKind(node.initializer));
        // P3A-02h: also a pattern without an initializer (`for (const { sdk: { threads } } of list)`) and an array pattern
        if (patternTakesThreads(node.name, false, node.initializer)) out.threadsAlias = true;
      }
    }

    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = unwrap(node.expression);
      const method = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isElementAccessExpression(callee)
          ? fold(callee.argumentExpression)
          : null;
      const identifier = ts.isIdentifier(callee) ? callee.text : null;
      if (method === "eval") out.dynamicCode.add("eval");
      if (method === "Function") out.dynamicCode.add("Function constructor");
      const timer = identifier ?? (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(unwrap(callee.expression)) && GLOBAL_OBJECTS.includes((unwrap(callee.expression) as ts.Identifier).text) ? method : null);
      if (ts.isCallExpression(node) && (timer === "setTimeout" || timer === "setInterval")) {
        const first = node.arguments[0];
        if (first !== undefined && ts.isStringLiteralLike(unwrap(first))) out.dynamicCode.add(`${timer} with a string`);
      }
      if (ts.isNewExpression(node) && identifier === "Worker") {
        const first = node.arguments?.[0] === undefined ? undefined : unwrap(node.arguments[0]);
        const url = first !== undefined && ts.isNewExpression(first) && ts.isIdentifier(first.expression) && first.expression.text === "URL" ? first.arguments?.[0] : undefined;
        const literal = first !== undefined && (ts.isStringLiteralLike(first) || (url !== undefined && ts.isStringLiteralLike(unwrap(url))));
        if (!literal) out.dynamicCode.add("Worker with a computed URL");
      }
      // P3A-02g (review F2): `Reflect.get(<…>.sdk, key)` takes the host threads object out of `sdk` when the key is "threads" or not static.
      if (ts.isCallExpression(node) && method === "get" && ts.isPropertyAccessExpression(callee) && ts.isIdentifier(unwrap(callee.expression)) && (unwrap(callee.expression) as ts.Identifier).text === "Reflect") {
        const [target, key] = node.arguments;
        if (target !== undefined && key !== undefined && fold(key) === "sdk") out.sdkValue = true;
        if (target !== undefined && key !== undefined && endsWithSdk(target)) {
          const folded = fold(key);
          if (folded === null || folded === "threads") out.threadsValue = true;
        }
      }
      if (ts.isCallExpression(node) && method === "constructor" && node.arguments.length > 0) out.dynamicCode.add(".constructor call");
      if (ts.isCallExpression(node)) {
        if (callee.kind === ts.SyntaxKind.ImportKeyword) addSpecifierArgument(node);
        else if (identifier === "require") addSpecifierArgument(node);
        else if (method === "getBuiltinModule" || identifier === "getBuiltinModule") addSpecifierArgument(node);
        else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(unwrap(callee.expression)) && ["vi", "vitest"].includes((unwrap(callee.expression) as ts.Identifier).text) && method !== null && VI_MODULE_METHODS.includes(method)) {
          addSpecifierArgument(node);
        }
      }
    }

    if (ts.isIdentifier(node)) {
      if (node.text === "eval" && isValueReference(node)) out.dynamicCode.add("eval");
      else if (node.text === "Function" && isValueReference(node)) out.dynamicCode.add("Function constructor");
      if (node.text === "createRequire") out.dynamicUse.add("createRequire");
      else if (node.text === "require" && isValueReference(node) && !isCallee(node)) out.dynamicUse.add("require as a value");
      else if (node.text === "getBuiltinModule" && isValueReference(node) && !isCallee(node)) out.dynamicUse.add("getBuiltinModule as a value");
    }

    if (ts.isPropertyAccessExpression(node)) {
      const receiver = unwrap(node.expression);
      const name = node.name.text;
      if (name === "getBuiltinModule" && !isCallee(node)) out.dynamicUse.add("getBuiltinModule as a value");
      if (name === "require" && ts.isIdentifier(receiver) && ["module", "globalThis", "global", "self", "window"].includes(receiver.text)) out.dynamicUse.add(name === "require" && receiver.text === "module" ? "module.require" : "require as a value");
      if (name === "mainModule") out.dynamicUse.add("process.mainModule");
      if (name === "binding" && isProcess(receiver)) out.dynamicUse.add("process.binding");
      if (name === "dlopen" && isProcess(receiver)) out.dynamicUse.add("process.dlopen");
      if (name === "constructor" && ((ts.isPropertyAccessExpression(receiver) && receiver.name.text === "constructor") || (ts.isElementAccessExpression(receiver) && fold(receiver.argumentExpression) === "constructor"))) {
        out.dynamicCode.add(".constructor call");
      }
      if ((name === "Function" || name === "eval") && ts.isIdentifier(receiver) && GLOBAL_OBJECTS.includes(receiver.text)) out.dynamicCode.add(name === "eval" ? "eval" : "Function constructor");
      if (ts.isMetaProperty(receiver) && META_FORBIDDEN.includes(name)) out.dynamicUse.add(`import.meta.${name === "globEager" ? "glob" : name}`);
      addMutating(name, node.expression);
      checkThreadsValue(node);
      checkSdkValue(node);
    } else if (ts.isElementAccessExpression(node)) {
      const receiver = unwrap(node.expression);
      const key = fold(node.argumentExpression);
      if (key === "binding" && isProcess(receiver)) out.dynamicUse.add("process.binding");
      if (key === "dlopen" && isProcess(receiver)) out.dynamicUse.add("process.dlopen");
      if (key === "constructor" && ((ts.isPropertyAccessExpression(receiver) && receiver.name.text === "constructor") || (ts.isElementAccessExpression(receiver) && fold(receiver.argumentExpression) === "constructor"))) {
        out.dynamicCode.add(".constructor call");
      }
      if (key === "require" && ts.isIdentifier(receiver) && ["globalThis", "global", "self", "window"].includes(receiver.text)) out.dynamicUse.add("require as a value");
      if (ts.isMetaProperty(receiver) && key !== null && META_FORBIDDEN.includes(key)) out.dynamicUse.add(`import.meta.${key === "globEager" ? "glob" : key}`);
      addMutating(keyName(node.argumentExpression), node.expression, true);
      checkThreadsValue(node);
      checkSdkValue(node);
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const holder = node.parent.parent;
      const key = node.propertyName && ts.isComputedPropertyName(node.propertyName) ? keyName(node.propertyName.expression) : nameText(node.propertyName ?? node.name);
      addMutating(key, ts.isVariableDeclaration(holder) ? holder.initializer : undefined);
      sdkBinding(node.propertyName ? propertyKey(node.propertyName) : nameText(node.name), ts.isObjectBindingPattern(node.name) ? node.name : null);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = unwrap(node.left);
      if (ts.isObjectLiteralExpression(left)) {
        checkLiteralPattern(left, receiverKind(node.right));
        for (const property of left.properties) {
          if (ts.isShorthandPropertyAssignment(property) || ts.isPropertyAssignment(property)) addMutating(nameText(property.name), node.right);
        }
      }
      // P3A-02h: nested patterns, array targets
      if (ts.isObjectLiteralExpression(left) || ts.isArrayLiteralExpression(left)) {
        sdkInTarget(left);
        if (targetTakesThreads(left, false, node.right)) out.threadsAlias = true;
      }
      if (ts.isIdentifier(unwrap(node.left)) && isHostThreads(node.right)) out.threadsAlias = true;
    } else if (ts.isIfStatement(node)) out.control.push("if");
    else if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      out.control.push("for");
      // P3A-02h: `for ({ sdk: s } of list)`: the head is a destructuring assignment target
      if (!ts.isForStatement(node)) {
        const head = node.initializer;
        const sources = arraySources(node.expression); // review T494 D-2: `for (… of [bb.sdk])`
        if (ts.isVariableDeclarationList(head)) {
          for (const declaration of head.declarations) {
            if (patternTakesThreads(declaration.name, false)) out.threadsAlias = true;
            for (const source of sources) if (patternTakesThreads(declaration.name, false, source)) out.threadsAlias = true;
          }
        } else {
          sdkInTarget(head);
          if (targetTakesThreads(head, false)) out.threadsAlias = true;
          for (const source of sources) if (targetTakesThreads(head, false, source)) out.threadsAlias = true;
        }
      }
    }
    else if (ts.isWhileStatement(node)) out.control.push("while");
    else if (ts.isDoStatement(node)) out.control.push("do");
    else if (ts.isSwitchStatement(node)) out.control.push("switch");
    else if (ts.isTryStatement(node)) out.control.push("try");
    else if (ts.isConditionalExpression(node)) out.control.push("?:");
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return out;
}

/** Literal module specifiers of a source file, in source order. */
export function importSpecifiers(file: string, source: string): ImportRef[] {
  return scan(file, source).imports;
}

/** First cycle found as a closed path `[a, b, c, a]`, or null. */
export function graphCycle(graph: Readonly<Record<string, readonly string[]>>): string[] | null {
  const state = new Map<string, "open" | "done">();
  const path: string[] = [];
  const visit = (node: string): string[] | null => {
    if (state.get(node) === "done") return null;
    if (state.get(node) === "open") return [...path.slice(path.indexOf(node)), node];
    state.set(node, "open");
    path.push(node);
    for (const next of graph[node] ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(node, "done");
    return null;
  };
  for (const node of Object.keys(graph)) {
    const cycle = visit(node);
    if (cycle) return cycle;
  }
  return null;
}

type Zone = "core" | "ui" | "adapters" | "composition" | "root" | "unknown";

function inside(directory: string, path: string): boolean {
  return path === directory || path.startsWith(directory + "/");
}

function zoneOf(file: string): Zone {
  if (ROOT_FILES.includes(file)) return "root";
  if (inside("src/core", file)) return "core";
  if (inside("src/ui", file)) return "ui";
  if (inside("src/adapters/bb", file)) return "adapters";
  if (inside("src/composition", file)) return "composition";
  return "unknown";
}

function zoneLabel(zone: Zone, file: string): string {
  const labels: Record<Zone, string> = {
    core: "src/core",
    ui: "src/ui",
    adapters: "src/adapters/bb",
    composition: "src/composition",
    root: file,
    unknown: "",
  };
  return labels[zone];
}

function inPackages(specifier: string, packages: readonly string[]): boolean {
  return packages.some((p) => specifier === p || specifier.startsWith(p + "/"));
}

function isNodeBuiltin(specifier: string): boolean {
  return specifier.startsWith("node:") || builtinModules.includes(specifier.split("/")[0] ?? "");
}

/** Resolves a relative or plugin-root ("src/…", "tests/…") specifier to a plugin-relative path; null for a package. */
function resolveTarget(file: string, specifier: string): string | null {
  if (specifier.startsWith(".")) return posix.normalize(posix.join(posix.dirname(file), specifier));
  if (specifier.startsWith("src/") || specifier.startsWith("tests/")) return posix.normalize(specifier);
  return null;
}

function moduleOf(path: string): string {
  return (path.split("/")[2] ?? "").replace(/\.[^.]+$/, "");
}

function leavesPlugin(specifier: string, target: string | null): boolean {
  if (target !== null && (target === ".." || target.startsWith("../"))) return true;
  return specifier.startsWith("/") || specifier.startsWith("file:") || specifier.startsWith("bb-plugin-") || specifier.startsWith("plugins/");
}

const TEST_FILE = /\.test\.tsx?$/;
const TEST_TARGET = /\.test(\.tsx?)?$/;

/** Judges `….sdk.threads.<path>` outside the two literal files: a violation message, or `null` when the use is allowed. */
function threadsMemberViolation(file: string, path: string, called: boolean): string | null {
  const only = HOST_SINGLE_FILE_READS.find(([read]) => read === path)?.[1];
  const inPlace = only === undefined ? inside("src/adapters/bb", file) && HOST_READ_METHODS.includes(path) : file === only;
  if (called && inPlace) return null;
  const right = only === undefined ? "of a read method in src/adapters/bb/**" : `in ${only} (HOST_SINGLE_FILE_READS)`;
  return `${file}: single-driver: threads.${path} is allowed only as a call ${right}`;
}

/** Everything the per-file rules know about a source file. Each rule returns the violation lines it finds. */
interface FileFacts {
  readonly file: string;
  readonly zone: Zone;
  readonly isTest: boolean;
  readonly found: Scan;
}

/** One import of a source file: the specifier and where it resolves inside the plugin (`null` — a package). */
interface ImportFacts extends FileFacts {
  readonly specifier: string;
  readonly typeOnly: boolean;
  readonly target: string | null;
}

function rustBoundaryRule({ file, found }: FileFacts): string[] {
  return [...found.rustBoundary].map((reason) => `${file}: rust-core: ${reason}`);
}

function unknownModuleRule({ file, zone }: FileFacts): string[] {
  return zone === "core" && !(moduleOf(file) in MODULE_GRAPH) ? [`${file}: module-graph: unknown module ${moduleOf(file)}`] : [];
}

function dynamicImportRule({ file, found }: FileFacts): string[] {
  const computed = found.computedSpecifier ? [`${file}: dynamic-import: module specifier is not a string literal`] : [];
  return [...computed, ...[...found.dynamicUse].map((name) => `${file}: dynamic-import: ${name} is not allowed`)];
}

function dynamicCodeRule({ file, found }: FileFacts): string[] {
  return [...found.dynamicCode].map((name) => `${file}: dynamic-code: ${name} is not allowed`);
}

function referenceDirectiveRule({ file, found }: FileFacts): string[] {
  return found.referenceDirectives.map((directive) => `${file}: reference-directive: /// <reference ${directive} /> is not allowed`);
}

function declarationFileRule({ file, zone }: FileFacts): string[] {
  return zone === "core" && file.endsWith(".d.ts") ? [`${file}: declaration-file: *.d.ts is not allowed in src/core`] : [];
}

function declareGlobalRule({ file, zone, found }: FileFacts): string[] {
  return zone === "core" ? [...found.declarations].map((kind) => `${file}: declare-global: "${kind}" is not allowed in src/core`) : [];
}

function crossPluginRule({ file, specifier, target }: ImportFacts): string[] | null {
  return leavesPlugin(specifier, target) ? [`${file}: cross-plugin: "${specifier}" leaves the plugin directory`] : null;
}

function sqliteDriverRule({ file, zone, specifier, typeOnly }: ImportFacts): string[] | null {
  if (!inPackages(specifier, SQLITE_DRIVERS)) return null;
  if (typeOnly && zone === "adapters") return [];
  return [`${file}: sqlite-driver: "${specifier}" may not be opened by plugin code; use bb.storage.database()`];
}

function testsDirectoryRule({ file, isTest, specifier, target }: ImportFacts): string[] | null {
  if (target === null || !inside("tests", target)) return null;
  if (isTest && inside(TEST_SUPPORT_DIR, target)) return [];
  return [`${file}: test-import: "${specifier}" reaches tests/; only *.test.* files may import tests/support`];
}

function testFileImportRule({ file, isTest, specifier, target }: ImportFacts): string[] {
  return target !== null && TEST_TARGET.test(target) && !isTest ? [`${file}: test-import: "${specifier}" is a test file`] : [];
}

function testToolRule({ file, isTest, specifier }: ImportFacts): string[] | null {
  if (!inPackages(specifier, TEST_TOOL_PACKAGES)) return null;
  return isTest ? [] : [`${file}: layer: "${specifier}" is allowed only in *.test.* files`];
}

function childProcessRule({ file, specifier }: ImportFacts): string[] {
  if (!CHILD_PROCESS_SPECIFIERS.includes(specifier) || CHILD_PROCESS_FILES.includes(file) || file === PRESENCE_PROCESS_FILE) return [];
  return [`${file}: child-process: "${specifier}" is allowed only in ${CHILD_PROCESS_FILES.join(", ")}`];
}

function compositionImportRule({ file, zone, isTest, specifier, target }: ImportFacts): string[] {
  if (target === null || !inside("src/composition", target)) return [];
  return zone !== "composition" && file !== "server.ts" && !isTest ? [`${file}: composition-import: "${specifier}" is imported only by server.ts`] : [];
}

function moduleGraphRule(file: string, target: string): string[] {
  const from = moduleOf(file);
  const to = moduleOf(target);
  if (!(to in MODULE_GRAPH)) return [`${file}: module-graph: unknown module ${to}`];
  return from in MODULE_GRAPH && to !== from && !MODULE_GRAPH[from]?.includes(to) ? [`${file}: module-graph: ${from} -> ${to}`] : [];
}

function coreImportRule({ file, specifier, target }: ImportFacts, denied: string): string[] {
  if (target === null) return inPackages(specifier, CORE_PACKAGES) ? [] : [denied];
  return inside("src/core", target) ? moduleGraphRule(file, target) : [denied];
}

/** What the UI and `app.tsx` may reach inside the plugin. */
function uiReachable(target: string): boolean {
  return inside("src/ui", target) || UI_CORE_MODULES.some((m) => inside(`src/core/${m}`, target));
}

function uiPackage(file: string, specifier: string): boolean {
  if (inPackages(specifier, UI_PACKAGES)) return true;
  return Object.entries(UI_SCOPED_PACKAGES).some(([name, dir]) => inPackages(specifier, [name]) && inside(dir, file));
}

function uiDenies({ file, specifier, target }: ImportFacts): boolean {
  return target === null ? !uiPackage(file, specifier) : !uiReachable(target);
}

function adaptersDeny({ target }: ImportFacts): boolean {
  return target !== null && (inside("src/ui", target) || inside("src/composition", target));
}

function compositionDenies({ specifier, typeOnly, target }: ImportFacts): boolean {
  if (target !== null) return inside("src/ui", target);
  return isNodeBuiltin(specifier) || (specifier.startsWith("@get-bb/") && !typeOnly);
}

function rootPackageDenied({ file, specifier, typeOnly }: ImportFacts): boolean {
  const sdkOk = file === "server.ts" ? true : specifier === "@get-bb/plugin-sdk/app" || typeOnly;
  return isNodeBuiltin(specifier) || (specifier.startsWith("@get-bb/") && !sdkOk);
}

function rootDenies(facts: ImportFacts): boolean {
  if (facts.target === null) return rootPackageDenied(facts);
  return facts.file === "server.ts" ? !inside("src/composition", facts.target) : !uiReachable(facts.target);
}

/** Layer rules of the zones whose verdict is one line; `core` also walks the module graph, an unknown zone is judged by its own rule. */
const LAYER_DENIES: Record<Exclude<Zone, "core">, (facts: ImportFacts) => boolean> = {
  ui: uiDenies,
  adapters: adaptersDeny,
  composition: compositionDenies,
  root: rootDenies,
  unknown: () => false,
};

function layerRule(facts: ImportFacts): string[] {
  const { file, zone, specifier } = facts;
  const denied = `${file}: layer: "${specifier}" is not allowed in ${zoneLabel(zone, file)}`;
  if (zone === "core") return coreImportRule(facts, denied);
  return LAYER_DENIES[zone](facts) ? [denied] : [];
}

/** Order matters: a `null`-returning rule that speaks closes the judgement of the import. */
function importViolations(facts: ImportFacts): string[] {
  const closed = crossPluginRule(facts) ?? sqliteDriverRule(facts) ?? testsDirectoryRule(facts);
  if (closed !== null) return closed;
  const testFile = testFileImportRule(facts);
  const tool = testToolRule(facts);
  if (tool !== null) return [...testFile, ...tool];
  return [...testFile, ...childProcessRule(facts), ...compositionImportRule(facts), ...layerRule(facts)];
}

function importRules(facts: FileFacts): string[] {
  return facts.found.imports.flatMap(({ specifier, typeOnly }) =>
    importViolations({ ...facts, specifier, typeOnly, target: resolveTarget(facts.file, specifier) }));
}

function compositionControlRule({ file, zone, found }: FileFacts): string[] {
  return zone === "composition" ? [...found.control].map((keyword) => `${file}: composition: "${keyword}" statement is not allowed; registrations only`) : [];
}

function portCallRule({ file, found }: FileFacts): string[] {
  if (inside("src/core/orchestration", file) || file === THREADS_PORT_TEST_FILE) return [];
  return found.mutating.filter(({ kind }) => kind === "port")
    .map(({ name }) => `${file}: single-driver: ${name}( outside src/core/orchestration; only ${THREADS_PORT_TEST_FILE} is exempt`);
}

function hostCallRule({ file, found }: FileFacts): string[] {
  if (HOST_THREADS_FILES.includes(file)) return [];
  return found.mutating.filter(({ kind }) => kind === "host")
    .map(({ name }) => `${file}: single-driver: threads.${name}( is allowed only in ${HOST_THREADS_FILES.join(" and ")}`);
}

function sdkByValueRule({ file, zone, found }: FileFacts): string[] {
  return found.sdkValue && (zone === "core" || zone === "ui" || zone === "composition") ? [`${file}: single-driver: bb.sdk by value`] : [];
}

function threadsMemberRule({ file, found }: FileFacts): string[] {
  if (HOST_THREADS_FILES.includes(file)) return [];
  return found.threadsMembers.flatMap(({ path, called }) => threadsMemberViolation(file, path, called) ?? []);
}

function threadsValueRule({ file, found }: FileFacts): string[] {
  if (!found.threadsValue || HOST_THREADS_FILES.includes(file)) return [];
  return [`${file}: single-driver: host threads handle is passed as a value outside ${HOST_THREADS_FILES.join(" and ")}`];
}

function threadsAliasRule({ file, found }: FileFacts): string[] {
  if (!found.threadsAlias || HOST_THREADS_FILES.includes(file)) return [];
  return [`${file}: single-driver: host threads handle is aliased outside ${THREADS_PORT_FILE}`];
}

const SOURCE_RULES: readonly ((facts: FileFacts) => string[])[] = [
  rustBoundaryRule, unknownModuleRule, dynamicImportRule, dynamicCodeRule, referenceDirectiveRule, declarationFileRule, declareGlobalRule,
  importRules, compositionControlRule, portCallRule, hostCallRule, sdkByValueRule, threadsMemberRule, threadsValueRule, threadsAliasRule,
];

function fileViolations(file: string, source: string): string[] {
  if (!file.startsWith("src/") && !ROOT_FILES.includes(file)) return [];
  const zone = zoneOf(file);
  const unknownZone = zone === "unknown" ? [`${file}: layer: unknown zone`] : [];
  if (!isSourceFile(file)) return isNonCodeFile(file) ? unknownZone : [...unknownZone, `${file}: file-type: unknown file type`];
  const facts: FileFacts = { file, zone, isTest: TEST_FILE.test(file), found: scan(file, source) };
  return [...unknownZone, ...SOURCE_RULES.flatMap((rule) => rule(facts))];
}

/** Returns sorted violation lines `file: rule: detail`; an empty list means the tree is clean. */
export function checkTree(tree: Tree): string[] {
  return [...new Set(Object.entries(tree).flatMap(([file, source]) => fileViolations(file, source)))].sort();
}

/** Reads every file under src/ (symlinks followed, loops skipped) and the root files into a tree keyed by plugin-relative POSIX paths. Non-code files get an empty source. */
export function loadTree(pluginRoot: string): Tree {
  const tree: Tree = {};
  const walk = (directory: string, ancestors: readonly string[]): void => {
    const real = realpathSync(directory);
    if (ancestors.includes(real)) return;
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      let stat;
      try {
        stat = statSync(path);
      } catch {
        continue;
      }
      if (OS_JUNK_FILES.includes(entry)) continue;
      const key = relative(pluginRoot, path).split(sep).join("/");
      if (stat.isDirectory()) walk(path, [...ancestors, real]);
      else if (stat.isFile()) tree[key] = isSourceFile(entry) ? readFileSync(path, "utf8") : "";
    }
  };
  walk(join(pluginRoot, "src"), []);
  for (const name of ROOT_FILES) {
    try {
      tree[name] = readFileSync(join(pluginRoot, name), "utf8");
    } catch {
      /* the root file does not exist (yet) */
    }
  }
  return tree;
}
