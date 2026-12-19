import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG = join(ROOT, "tsconfig.core.json");
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");

let tmp: string | undefined;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

/**
 * Зонд идёт в среде проекта: во временном дереве node_modules — ссылка на node_modules плагина.
 * Без установленных зависимостей зонды ничего не доказывают, поэтому тест падает, а не пропускается.
 */
function compileCore(source: string): { status: number; output: string } {
  if (!existsSync(join(ROOT, "node_modules", "zod")) || !existsSync(TSC)) {
    throw new Error("установите зависимости (npm ci в plugins/imperium): без node_modules зонды компилятора невалидны");
  }
  tmp = mkdtempSync(join(tmpdir(), "imperium-core-"));
  mkdirSync(join(tmp, "src", "core", "domain"), { recursive: true });
  cpSync(CONFIG, join(tmp, "tsconfig.core.json"));
  symlinkSync(join(ROOT, "node_modules"), join(tmp, "node_modules"), "dir");
  writeFileSync(join(tmp, "src", "core", "domain", "probe.ts"), source);
  try {
    const out = execFileSync(process.execPath, [TSC, "-p", join(tmp, "tsconfig.core.json")], {
      cwd: tmp,
      encoding: "utf8",
    });
    return { status: 0, output: out };
  } catch (e) {
    const err = e as { status: number; stdout: string };
    return { status: err.status, output: err.stdout };
  }
}

describe("tsconfig.core.json (P3A-01b, ADR-0007 п.12)", () => {
  it("состав конфигурации закреплён литералом целиком", () => {
    expect(JSON.parse(readFileSync(CONFIG, "utf8"))).toEqual({
      compilerOptions: {
        strict: true,
        target: "ES2023",
        module: "ESNext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        lib: ["ES2023"],
        types: [],
        noEmit: true,
        skipLibCheck: true,
        noUncheckedSideEffectImports: true,
      },
      include: ["src/core/**/*"],
      exclude: ["src/core/**/*.test.ts"],
    });
  });

  it("npm run check включает typecheck:core", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["typecheck:core"]).toBe("tsc -p tsconfig.core.json");
    expect(pkg.scripts.check).toBe("npm run typecheck && npm run typecheck:core && npm run test");
  });

  it("чистый доменный файл компилируется с кодом 0", () => {
    const r = compileCore("export const add = (a: number, b: number): number => a + b;\n");
    expect(r.output).toBe("");
    expect(r.status).toBe(0);
  });

  it.each([
    ['import { z } from "zod";\nexport const s = z.object({ id: z.string() });'],
    ['export const f = Intl.NumberFormat("ru-RU");'],
    ['export const p = Intl.PluralRules("ru");'],
    ["export const l = [1, 2, 3].findLast((x) => x > 1);"],
  ])("законный код ядра компилируется с кодом 0: %s", (source) => {
    const r = compileCore(source);
    expect(r.output).toBe("");
    expect(r.status).toBe(0);
  });

  it.each([
    ['export const x = fetch("x");', "TS2304"],
    ["export const x = process.env.X;", "TS2591"],
    ["export const x = setTimeout(() => {}, 1);", "TS2304"],
    ['export const x = Buffer.from("x");', "TS2591"],
    ['export const x = new URL("x");', "TS2304"],
    ['import "node:fs";\nexport const x = 1;', "TS2307"],
    ['import "fs";\nexport const x = 1;', "TS2307"],
    ['import { readFileSync } from "node:fs";\nexport const x = readFileSync;', "TS2307"],
    ['import type { Buffer } from "node:buffer";\nexport type X = Buffer;', "TS2307"],
  ])("глобал или модуль Node в ядре ломает проверку: %s", (source, code) => {
    const r = compileCore(source);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain(`error ${code}:`);
  });

  // Известный обход: /// <reference types="node" /> и /// <reference lib="dom" /> компилятор не отключает.
  // Их запрещает правило (а) теста границ (P3A-02b, ADR-0007 п.6), здесь не реализуется.
});
