// Установка из Git ставит только `dependencies`, а потом собирает сервер, окно и сторону машины.
// Пакет, который импортирует код продукта, обязан быть там; иначе сборка у пользователя падает.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
/** Эти входы даёт сам BB. Остальные входы SDK, например `/process`, собираются из копии плагина. */
const HOST = ["react", "react/jsx-runtime", "react-dom", "@get-bb/plugin-sdk", "@get-bb/plugin-sdk/app"];

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? sources(join(dir, entry.name))
    : /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
}

function packages(source: string): string[] {
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  return ts.preProcessFile(code, true, true).importedFiles.map(({ fileName }) => fileName)
    .filter(name => !name.startsWith(".") && !name.startsWith("node:") && !HOST.includes(name))
    .map(name => name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/"));
}

it("импорт типа не считается, подпуть сводится к пакету", () => {
  expect(packages('import type D from "better-sqlite3"; import { a } from "@noble/hashes/utils"; import b from "./b.ts"; a(b);')).toEqual(["@noble/hashes"]);
  expect(packages('import { p } from "@get-bb/plugin-sdk"; import { q } from "@get-bb/plugin-sdk/process"; p(q);')).toEqual(["@get-bb/plugin-sdk"]);
});

it("всё, что импортирует код продукта, стоит в dependencies", () => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  const used = new Set(["server.ts", "app.tsx", "host.ts", ...sources("src")].flatMap(path => packages(readFileSync(join(root, path), "utf8"))));
  expect([...used].filter(name => !(name in manifest.dependencies)).sort()).toEqual([]);
});
