import { isTestFile } from "../../core/domain/test-files.ts";
import { codeLanguage } from "../../core/quality/code-files.ts";
import { sourceTestCases, type QualityToolContext } from "./quality-source.ts";
import type { Git } from "./request-branch-git.ts";
import { javascriptTests, type TestCase, type TestSnapshot } from "./tester-disable-js.ts";

const SOURCE_LIMIT = 1_048_576;
const COMMENT = /\/\*|"""|'''/;
const JS_MARKERS = /\b(?:skip|only|fit|fdescribe|xit|xtest|xdescribe|return)\b|\/\*/;
const MARKERS = {
  typescript: JS_MARKERS,
  javascript: JS_MARKERS,
  go: /\b(?:Skip|Skipf|SkipNow|return)\b|\/\*/,
  python: /\b(?:skip|skipIf|skipTest|return)\b|"""|'''/,
} as const;
type Language = keyof typeof MARKERS;

function measuredTest(path: string): Language | undefined {
  const language = codeLanguage(path);
  if (!isTestFile(path) || language === undefined) return undefined;
  return Object.hasOwn(MARKERS, language) ? language as Language : undefined;
}

interface Patch {
  readonly before: string;
  readonly after: string;
  readonly added: ReadonlyMap<number, string>;
  readonly newLines: readonly number[];
}

/** Сопоставление строк нужно для места в сообщении. Решение о тесте принимается по двум деревьям. */
function patchVersions(diff: string): Patch | undefined {
  const hunk = diff.indexOf("\n@@ ");
  if (hunk === -1) return undefined;
  const before: string[] = [];
  const after: string[] = [];
  const added = new Map<number, string>();
  const newLines = [0];
  for (const row of diff.slice(hunk + 1).split("\n").slice(1)) {
    const text = row.slice(1);
    if (row.startsWith("+")) {
      after.push(text);
      added.set(after.length, text);
    } else if (row.startsWith(" ")) {
      before.push(text);
      after.push(text);
      newLines.push(after.length);
    } else if (row.startsWith("-") || row.startsWith("@@ ")) {
      // Сверка дополнений началась после numstat. Если снимок сменился, не судим об отключении.
      return undefined;
    }
  }
  return { before: before.join("\n"), after: after.join("\n"), added, newLines };
}

async function cases(
  language: Language, path: string, text: string, roots: readonly string[], context: QualityToolContext,
): Promise<TestSnapshot | undefined> {
  if (Buffer.byteLength(text) > SOURCE_LIMIT || context.signal.aborted) return undefined;
  if (language === "typescript" || language === "javascript") return javascriptTests(path, text);
  const result = await sourceTestCases(language === "go" ? "go" : "python3", roots, text, context);
  return "reason" in result ? undefined : { tests: result, focused: [] };
}

function indexed(cases: readonly TestCase[]): Map<string, TestCase[]> {
  const index = new Map<string, TestCase[]>();
  for (const test of cases) {
    const key = JSON.stringify(test.name);
    const matches = index.get(key);
    if (matches === undefined) index.set(key, [test]);
    else matches.push(test);
  }
  return index;
}

function precedingMarker(patch: Patch, line: number, marker: RegExp): number | undefined {
  let nearest: number | undefined;
  for (const [at, text] of patch.added) {
    if (marker.test(text) && (nearest === undefined || at <= line)) nearest = at;
    if (at > line && nearest !== undefined) break;
  }
  return nearest;
}

function testLoss(old: TestCase, matches: readonly TestCase[], patch: Patch, marker: RegExp): number | undefined {
  const active = matches.filter((test) => test.stop === null);
  if (active.some((test) => test.assertions >= old.assertions)) return undefined;
  if (active.length > 0) {
    for (const [at, text] of patch.added) {
      if (COMMENT.test(text) && active.some((test) => test.line <= at && at <= test.end)) return at;
    }
    return undefined;
  }
  return matches[0]?.stop ?? precedingMarker(patch, patch.newLines[old.line] ?? 0, marker);
}

function firstLoss(before: TestSnapshot, after: TestSnapshot, patch: Patch, marker: RegExp) {
  const active = before.tests.filter((test) => test.stop === null);
  if (active.length === 0) return undefined;
  const index = indexed(after.tests);
  const losses = active.map((test) => testLoss(test, index.get(JSON.stringify(test.name)) ?? [], patch, marker));
  const focused = after.focused.filter((line) => patch.added.has(line));
  return [...losses, ...focused].filter((line) => line !== undefined).sort((a, b) => a - b)[0];
}

export async function testDisabled(
  git: Git, since: string, path: string, roots: readonly string[], context: QualityToolContext, head?: string,
): Promise<number | undefined> {
  const language = measuredTest(path);
  if (language === undefined || context.signal.aborted) return undefined;
  try {
    const { code, stdout } = await git(["diff", "--unified=1000000", "--no-color", "--no-renames", "--no-ext-diff",
      "--no-textconv", "--ignore-space-at-eol", since, ...(head === undefined ? [] : [head]), "--", path], { signal: context.signal });
    const patch = code === 0 ? patchVersions(stdout) : undefined;
    if (patch === undefined || ![...patch.added.values()].some((text) => MARKERS[language].test(text))) return undefined;
    const before = await cases(language, path, patch.before, roots, context);
    if (before === undefined) return undefined;
    const after = await cases(language, path, patch.after, roots, context);
    return after === undefined ? undefined : firstLoss(before, after, patch, MARKERS[language]);
  } catch {
    // Проверка синтаксиса дополняет обычную сверку Git. Ошибка чтения или разбора её результат не меняет.
    return undefined;
  }
}
