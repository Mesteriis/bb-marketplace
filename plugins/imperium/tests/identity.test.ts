import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(root, path), "utf8");
const manifest = JSON.parse(read("package.json"));

// Файлы прежней идентичности, которым разрешены запрещённые подстроки.
// Пока миграции прежней идентичности нет — список пуст.
const EXCEPTIONS: string[] = [];

function sourceFiles(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const relative = `${dir}/${name}`;
    return statSync(join(root, relative)).isDirectory() ? sourceFiles(relative) : [relative];
  });
}

describe("идентичность плагина", () => {
  it("bb.name — литерал «Империум»", () => {
    expect(manifest.bb.name).toBe("Империум");
  });

  it("имя пакета — bb-plugin-imperium, ID каталога — imperium", () => {
    expect(manifest.name).toBe("bb-plugin-imperium");
    const catalog = JSON.parse(readFileSync(join(root, "../../marketplace.json"), "utf8"));
    const entry = catalog.plugins.find((p: any) => p.source?.git?.subdir === "plugins/imperium");
    expect(entry?.id).toBe("imperium");
  });

  it("описание: что срез делает на машине владельца, одинаковое в package.json и marketplace.json", () => {
    const expected = "Ведёт заявки на разработку и новые проекты в BB. Запускает агентов и проверки, выносит изменения и итог на решение владельца.";
    expect(manifest.bb.description).toBe(expected);
    expect(manifest.description).toBe(expected);
    const catalog = JSON.parse(readFileSync(join(root, "../../marketplace.json"), "utf8"));
    expect(catalog.plugins.find((p: any) => p.id === "imperium").description).toBe(expected);
    expect(read("PLUGIN_OVERVIEW.md").split("\n")[0]).toBe(expected);
  });

  it("LICENSE: правообладатель — Mesteriis", () => {
    const holders = read("LICENSE").split("\n").filter((line) => line.startsWith("Copyright"));
    expect(holders).toEqual(["Copyright (c) 2026 Mesteriis"]);
  });

  it("README называет только существующие пути src/", () => {
    const paths = [...read("README.md").matchAll(/`(src\/[^`\s]*)`/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => !existsSync(join(root, p)))).toEqual([]);
  });

  it("минимальные версии BB и SDK", () => {
    expect(manifest.engines).toEqual({ bb: ">=0.52.0", bbPluginSdk: ">=0.6.255", node: ">=22" });
    expect(manifest.devDependencies["@get-bb/plugin-sdk"]).toBe("0.6.255");
  });

  it("лицензия и каталог репозитория", () => {
    expect(manifest.license).toBe("MIT");
    expect(manifest.repository.directory).toBe("plugins/imperium");
  });

  it("скрипты пакета", () => {
    expect(manifest.scripts).toMatchObject({
      build: "bb plugin build",
      typecheck: "tsc --noEmit",
      "typecheck:core": "tsc -p tsconfig.core.json",
      test: "vitest run",
      check: "npm run typecheck && npm run typecheck:core && npm run test",
      "test:live": "vitest run --config vitest.live.config.ts",
    });
  });

  it("подстрок Guild/Гильдия нет в package.json, PLUGIN_OVERVIEW.md и src/**", () => {
    const files = ["package.json", "PLUGIN_OVERVIEW.md", ...sourceFiles("src")].filter((f) => !EXCEPTIONS.includes(f));
    const offenders = files.filter((f) => /guild|гильди/i.test(read(f)));
    expect(offenders).toEqual([]);
  });


  // Карточка P3A-01: пока файла миграции прежней идентичности нет, список исключений пуст.
  it("список исключений пуст", () => {
    expect(EXCEPTIONS).toEqual([]);
  });
});
