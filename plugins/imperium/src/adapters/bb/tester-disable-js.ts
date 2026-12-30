import ts from "typescript";

export interface TestCase {
  readonly name: readonly string[];
  readonly line: number;
  readonly end: number;
  readonly stop: number | null;
  readonly assertions: number;
}

export interface TestSnapshot {
  readonly tests: readonly TestCase[];
  readonly focused: readonly number[];
}

const TEST = /^(?:it|test|describe|xit|xtest|xdescribe|fit|fdescribe)$/;
const MODIFIER = /^(?:skip|each|concurrent|only)$/;

function testTarget(target: ts.Expression) {
  let skip: ts.Node | undefined;
  let focus: ts.Node | undefined;
  while (ts.isPropertyAccessExpression(target) && MODIFIER.test(target.name.text)) {
    if (target.name.text === "skip") skip = target.name;
    if (target.name.text === "only") focus = target.name;
    target = target.expression;
  }
  if (!ts.isIdentifier(target) || !TEST.test(target.text)) return undefined;
  return {
    group: target.text.endsWith("describe"),
    skip: skip ?? (target.text.startsWith("x") ? target : undefined),
    focus: focus ?? (target.text.startsWith("f") ? target : undefined),
  };
}

function testCall(node: ts.CallExpression) {
  const target = node.expression;
  if (ts.isCallExpression(target)) {
    const setup = target.expression;
    return ts.isPropertyAccessExpression(setup) && setup.name.text === "each" ? testTarget(setup) : undefined;
  }
  return testTarget(target);
}

function callback(node: ts.CallExpression): ts.ConciseBody | undefined {
  const argument = node.arguments[1];
  if (argument === undefined) return undefined;
  return ts.isArrowFunction(argument) || ts.isFunctionExpression(argument) ? argument.body : undefined;
}

function returnBeforeWork(body: ts.ConciseBody | undefined): ts.ReturnStatement | undefined {
  if (body === undefined || !ts.isBlock(body)) return undefined;
  return body.statements.slice(0, -1).find(ts.isReturnStatement);
}

function assertion(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  let target = node.expression;
  while (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) target = target.expression;
  return ts.isIdentifier(target) && /^(?:expect|assert)/.test(target.text);
}

function assertionCount(body: ts.ConciseBody | undefined): number {
  const nodes: ts.Node[] = body === undefined ? [] : [body];
  let total = 0;
  while (nodes.length > 0) {
    const node = nodes.pop()!;
    if (assertion(node)) total += 1;
    ts.forEachChild(node, (child) => { nodes.push(child); });
  }
  return total;
}

type Frame = { readonly node: ts.Node; readonly skipped: number | null };

function registeredTest(node: ts.Node) {
  if (!ts.isCallExpression(node)) return undefined;
  const title = node.arguments[0];
  const target = testCall(node);
  if (target === undefined) return undefined;
  return { ...target, title: title !== undefined && ts.isStringLiteralLike(title) ? title.text : undefined, body: callback(node) };
}

export function javascriptTests(path: string, text: string): TestSnapshot | undefined {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true) as
    ts.SourceFile & { readonly parseDiagnostics: readonly ts.Diagnostic[] };
  if (source.parseDiagnostics.length > 0) return undefined;
  const line = (offset: number) => source.getLineAndCharacterOfPosition(offset).line + 1;
  const tests: TestCase[] = [];
  const focused: number[] = [];
  const stack: Frame[] = [{ node: source, skipped: null }];
  while (stack.length > 0) {
    const { node, skipped } = stack.pop()!;
    const test = registeredTest(node);
    if (test?.focus !== undefined) focused.push(line(test.focus.getStart(source)));
    if (test?.title === undefined) {
      ts.forEachChild(node, (child) => { stack.push({ node: child, skipped }); });
      continue;
    }
    const marker = test.skip ?? returnBeforeWork(test.body);
    const stop = skipped ?? (marker === undefined ? null : line(marker.getStart(source)));
    if (!test.group) {
      tests.push({ name: [test.title], line: line(node.getStart(source)), end: line(node.end - 1), stop, assertions: assertionCount(test.body) });
    }
    if (test.body !== undefined) stack.push({ node: test.body, skipped: stop });
  }
  return { tests, focused };
}
