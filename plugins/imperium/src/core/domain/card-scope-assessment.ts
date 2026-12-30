import type { ChangeBudget, ScopeFile, ScopeProtection } from "./card-scope.ts";
export type { ScopeFile } from "./card-scope.ts";

const displayOrder = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
const pathsOf = ({ path, previous }: ScopeFile): string[] => previous === null ? [path] : [previous, path];

const within = (path: string, entry: string): boolean => {
  const match = entry.replace(/\/$/, "");
  return path === match || path.startsWith(match + "/");
};

const protectedName = (path: string): string => path.normalize("NFC").toLowerCase();
const adjacentTest = (path: string, expected: readonly string[]): boolean => {
  const related = path.replace(/\/__(?:tests|specs)__\//, "/").replace(/(?:\.(?:test|spec)|_test)(\.[^/]+)$/, "$1")
    .replace(/(^|\/)test_([^/]+\.py)$/, "$1$2");
  return related !== path && expected.includes(related);
};

function outsideScope(file: ScopeFile, expected: readonly string[], runId: string): string[] {
  if (file.kind === "lock") return [];
  return pathsOf(file).filter((path) => {
    const name = path.normalize("NFC");
    return !(name.startsWith(`docs/imperium/${runId}/`) || name.startsWith(`docs/${runId}/`)) && !expected.some((entry) => within(name, entry)) &&
      !(file.kind === "test" && adjacentTest(name, expected));
  });
}

export function protectedChanges(paths: readonly string[], protection?: ScopeProtection): string[] {
  if (protection === undefined) return [];
  const protectedPaths = protection.protectedPaths.map(protectedName);
  const allowed = new Set(protection.allowedPaths);
  return [...new Set(paths.filter((path) => !allowed.has(path) &&
    protectedPaths.some((entry) => within(protectedName(path), entry))))].sort(displayOrder);
}

export function assessScope(files: readonly ScopeFile[], budget: ChangeBudget, paths: readonly string[] | undefined, runId: string,
  allowedPaths: readonly string[] = []) {
  const hits = protectedChanges(files.flatMap(pathsOf), { protectedPaths: budget.protectedPaths, allowedPaths });
  const expected = paths?.map((path) => path.normalize("NFC"));
  const outside = expected === undefined ? [] : files.flatMap((file) => outsideScope(file, expected, runId));
  const lines = files.reduce((total, file) => total + (file.kind === "source" ? file.lines ?? 0 : 0), 0);
  const testLines = files.reduce((total, file) => total + (file.kind === "test" ? file.lines ?? 0 : 0), 0);
  return {
    outside: [...new Set(outside)].sort(displayOrder), protected: hits,
    files: files.length, lines, testLines, over: { files: files.length > budget.maxFiles, lines: lines > budget.maxLines },
  };
}

export function scopeFileLabel(file: ScopeFile): string {
  const labels = { source: "", test: "тест", lock: "замок", generated: "порождённый", binary: "двоичный", link: "ссылка" };
  const path = file.previous === null ? file.path : `${file.previous} → ${file.path}`;
  return file.kind === "source" ? path : `${path} (${labels[file.kind]})`;
}
