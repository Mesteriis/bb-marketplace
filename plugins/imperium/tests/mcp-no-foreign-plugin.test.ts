// P6A-05, R28-17: плагин не зависит от соседних плагинов репозитория. Проверка читает package.json и исходники.
// (а) среди зависимостей нет пакета bb-plugin-*, имени соседа из plugins/ (каталог или имя в его package.json), в том числе
// под псевдонимом npm:, и нет file:/link: за пределы плагина;
// (б) ни один импорт рабочего кода src/** (без *.test.*) не ведёт за пределы plugins/imperium.
// Проверяющие функции проверены на двух искусственных примерах: каждый найден отдельно.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGINS = resolve(PLUGIN, "..");
const SELF = "imperium";
const DEP_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const;

/** Имя пакета из package.json каталога; нет файла — имени нет. */
const packageName = (dir: string): string[] => {
  const file = join(dir, "package.json");
  if (!existsSync(file)) return [];
  const { name } = JSON.parse(readFileSync(file, "utf8")) as { name?: unknown };
  return typeof name === "string" ? [name] : [];
};

/** Имена соседних плагинов: каталоги plugins/, кроме собственного, и имена их пакетов. */
const neighbours = (pluginsDir: string, self: string): string[] =>
  readdirSync(pluginsDir)
    .filter((name) => name !== self && statSync(join(pluginsDir, name)).isDirectory())
    .flatMap((name) => [name, ...packageName(join(pluginsDir, name))]);

/** Любой пакет плагина BB, со scope или без. SDK (`@get-bb/plugin-sdk`) под шаблон не подпадает. */
const PLUGIN_PACKAGE = /^(@[^/]+\/)?bb-plugin-/;

/** Имя, под которым пакет ставится на самом деле: у псевдонима `npm:` — цель без версии. */
const realName = (name: string, spec: string): string =>
  spec.startsWith("npm:") ? spec.slice(4).replace(/(?<=.)@[^@/]*$/, "") : name;

const outsidePlugin = (spec: string, from: string): boolean => {
  const target = resolve(from, spec);
  return target !== PLUGIN && !target.startsWith(PLUGIN + "/");
};

/** Зависимость от другого плагина: именем пакета или соседа, либо file:/link: путём за пределы плагина. */
export function foreignDependencies(pkg: Record<string, unknown>, names: readonly string[]): string[] {
  const found: string[] = [];
  for (const field of DEP_FIELDS) {
    const deps = (pkg[field] ?? {}) as Record<string, string>;
    for (const [name, spec] of Object.entries(deps)) {
      const real = realName(name, spec);
      if (names.includes(real) || PLUGIN_PACKAGE.test(real)) found.push(name);
      else if (/^(file|link):/.test(spec) && outsidePlugin(spec.replace(/^(file|link):/, ""), PLUGIN)) found.push(name);
    }
  }
  return found;
}

const IMPORT = /\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

/** Относительные импорты рабочего кода, которые выходят за пределы плагина (суффикс ?raw учитывается). */
export function foreignImports(source: string, file: string): string[] {
  return [...source.matchAll(IMPORT)]
    .map((m) => m[1] as string)
    .filter((spec) => spec.startsWith("."))
    .filter((spec) => outsidePlugin(spec.replace(/\?raw$/, ""), dirname(file)));
}

/** Рабочий код: .ts и .tsx, без тестовых файлов. */
const isWorkingSource = (file: string): boolean => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file);

const sources = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" })
  .filter(isWorkingSource)
  .map((f) => join(dir, f));

describe("R28-17: плагин не зависит от соседних плагинов", () => {
  it("на искусственном примере зависимость от соседнего плагина найдена", () => {
    expect(foreignDependencies({ dependencies: { mail: "^1.0.0" } }, ["mail", "taskboard"])).toEqual(["mail"]);
  });

  it.each([
    ["пакет bb-plugin-*", { "bb-plugin-makosh-mail": "^1.0.0" }, "bb-plugin-makosh-mail"],
    ["пакет bb-plugin-* со scope", { "@x/bb-plugin-mail": "1.0.0" }, "@x/bb-plugin-mail"],
    ["псевдоним npm: на bb-plugin-*", { helper: "npm:bb-plugin-mail@1" }, "helper"],
  ])("на искусственном примере найдена зависимость: %s", (_name, dependencies, found) => {
    expect(foreignDependencies({ dependencies }, [])).toEqual([found]);
  });

  it("имена соседей берутся и из их package.json: пакет без префикса bb-plugin- тоже сосед", () => {
    // Свой каталог: состав marketplace меняется без участия Империума.
    const plugins = mkdtempSync(join(tmpdir(), "neighbours-"));
    try {
      for (const [dir, name] of [["calendar", "bb-plugin-makosh-calendar"], ["history", "git-history"], ["empty", null], [SELF, "bb-plugin-imperium"]] as const) {
        mkdirSync(join(plugins, dir));
        if (name !== null) writeFileSync(join(plugins, dir, "package.json"), JSON.stringify({ name }));
      }
      expect(neighbours(plugins, SELF).sort()).toEqual(["bb-plugin-makosh-calendar", "calendar", "empty", "git-history", "history"]);
    } finally { rmSync(plugins, { recursive: true, force: true }); }
  });

  it("на искусственном примере file:-ссылка за пределы плагина найдена", () => {
    expect(foreignDependencies({ dependencies: { helper: "file:../mail" } }, [])).toEqual(["helper"]);
  });

  it("на искусственном примере импорт ../../../mail/src/x.ts найден", () => {
    expect(foreignImports(`import { x } from "../../../mail/src/x.ts";`, join(PLUGIN, "src/core/a.ts"))).toEqual(["../../../mail/src/x.ts"]);
  });

  it("собственный импорт и внешний пакет проверкой не отвергаются", () => {
    expect(foreignImports(`import { a } from "./local.ts"; import z from "zod";`, join(PLUGIN, "src/core/a.ts"))).toEqual([]);
    expect(foreignDependencies({ dependencies: { zod: "^4.6.5" } }, ["mail"])).toEqual([]);
  });

  it("package.json плагина не содержит зависимостей от соседей", () => {
    const pkg = JSON.parse(readFileSync(join(PLUGIN, "package.json"), "utf8")) as Record<string, unknown>;
    expect(foreignDependencies(pkg, neighbours(PLUGINS, SELF))).toEqual([]);
  });

  it("рабочий код src/** не импортирует файлы за пределами плагина", () => {
    const bad = sources(join(PLUGIN, "src")).flatMap((file) => foreignImports(readFileSync(file, "utf8"), file).map((s) => `${relative(PLUGIN, file)}: ${s}`));
    expect(bad).toEqual([]);
  });
});

// T1336-r1: сканируются и .tsx; тестовые файлы — нет.
describe("T1336-r1: рабочий код — .ts и .tsx, без тестов", () => {
  it("a.tsx и a.ts — рабочие; a.test.tsx и a.test.ts — нет", () => {
    expect(isWorkingSource("src/ui/a.tsx")).toBe(true);
    expect(isWorkingSource("src/core/a.ts")).toBe(true);
    expect(isWorkingSource("src/ui/a.test.tsx")).toBe(false);
    expect(isWorkingSource("src/core/a.test.ts")).toBe(false);
  });
});
