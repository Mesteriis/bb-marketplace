import type { CodeLanguage, QualityCodeLanguage } from "../domain/pipeline-checks.ts";

const LANGUAGES = {
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  go: "go", py: "python", rs: "rust", java: "java", kt: "kotlin", kts: "kotlin",
  swift: "swift", c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp",
  cs: "csharp", rb: "ruby", php: "php", sh: "shell", bash: "shell", zsh: "shell", ksh: "shell",
} as const satisfies Readonly<Record<string, CodeLanguage>>;

/** Исходники без отдельного языка в отчёте. Настройки пределов по языкам сюда не входят. */
const OTHER_SOURCE = new Set([
  "vue", "svelte", "astro",
  "lua", "luau", "pl", "pm", "r", "dart", "scala", "sc", "groovy",
  "ex", "exs", "erl", "hrl", "clj", "cljs", "cljc", "lisp", "el",
  "hs", "lhs", "ml", "mli", "fs", "fsi", "fsx", "vb",
  "zig", "nim", "cr", "sol", "v", "pas", "d", "m", "mm", "cu", "cuh", "asm", "s", "sql",
]);
const TEST_DIRECTORIES = new Set(["test", "tests", "__tests__"]);
const VENDORED_DIRECTORIES = new Set(["node_modules", "vendor"]);
const TEST_NAME = /\.(?:test|spec)\.[\s\S]+$|_test\.go$|(?:^test_[\s\S]*|_test)\.py$/;
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/u;

function extensionOf(path: string): string {
  const name = path.split("/").at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function codeLanguage(path: string): CodeLanguage | undefined {
  const extension = extensionOf(path);
  return Object.prototype.hasOwnProperty.call(LANGUAGES, extension)
    ? LANGUAGES[extension as keyof typeof LANGUAGES]
    : undefined;
}

export function qualityCodeLanguage(path: string): QualityCodeLanguage | undefined {
  return codeLanguage(path) ?? (OTHER_SOURCE.has(extensionOf(path)) ? "other" : undefined);
}

export function codeTest(path: string): boolean {
  const parts = path.split("/");
  return TEST_NAME.test(parts.pop() ?? "") || parts.some((part) => TEST_DIRECTORIES.has(part));
}

export function pathSkip(path: string): "vendored" | "generated" | undefined {
  const parts = path.split("/");
  const name = parts.pop() ?? "";
  if (parts.some((part) => VENDORED_DIRECTORIES.has(part))) return "vendored";
  if (parts.includes("dist") || /\.gen\.[\s\S]+$/.test(name)) return "generated";
  return undefined;
}

export const hasGeneratedMarker = (text: string): boolean =>
  text.split(LINE_BREAK, 5).some((line) => /Code generated|@generated/.test(line));

export function codeLines(text: string): number {
  const lines = text.split(LINE_BREAK);
  return lines.at(-1) === "" ? lines.length - 1 : lines.length;
}
