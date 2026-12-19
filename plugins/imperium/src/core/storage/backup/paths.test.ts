// P8-02 (D-5, M10, M11): проверка пути на чисто строковом двойнике файловой системы — без реального диска и без зависимости от ОС.
import { describe, expect, it } from "vitest";
import { checkOutsidePlugin } from "./paths.ts";
import type { BackupFilesPort } from "./types.ts";

/** Двойник: `dirs` — существующие каталоги (реальный путь = путь), `links` — ссылки на каталоги, `ci` — регистронезависимость. */
function fakeFiles(opts: { dirs?: string[]; links?: Record<string, string>; ci: boolean }): BackupFilesPort {
  const dirs = new Set(opts.dirs ?? []);
  const unused = (): never => {
    throw new Error("не используется проверкой пути");
  };
  return {
    realDirectory: (p) => (opts.links?.[p] ?? (dirs.has(p) ? p : null)),
    caseInsensitive: () => opts.ci,
    realFile: unused, inspect: unused, directoryMode: unused, makeDirectory: unused, restrictFile: unused,
    exists: unused, size: unused, sha256: unused, scan: unused, remove: unused,
  } as BackupFilesPort;
}

const PLUGIN = "/data/Plugin";
const check = (path: string, files: BackupFilesPort, dirs: string[] = [PLUGIN]) => checkOutsidePlugin(path, dirs, files);
const code = (r: ReturnType<typeof check>) => (r.ok ? "ok" : r.error.code);

describe("checkOutsidePlugin: лексика", () => {
  const files = fakeFiles({ dirs: ["/data", PLUGIN], ci: false });
  it("сам каталог плагина и его подкаталоги → path_inside_plugin (M10: равенство)", () => {
    expect(code(check(PLUGIN, files))).toBe("path_inside_plugin");
    expect(code(check(`${PLUGIN}/`, files))).toBe("path_inside_plugin");
    expect(code(check(`${PLUGIN}/files/x`, files))).toBe("path_inside_plugin");
  });
  it("«..» нормализуется даже через несуществующий каталог (M11)", () => {
    expect(code(check("/data/nonexist/../Plugin/new", files))).toBe("path_inside_plugin");
    expect(code(check("/data/Plugin/../Plugin", files))).toBe("path_inside_plugin");
  });
  it("«..» из плагина наружу допустим: /data/Plugin/../out", () => {
    expect(check("/data/Plugin/../out", files)).toEqual({ ok: true, value: "/data/out" });
  });
  it("сосед с общим префиксом имени допустим, предок плагина допустим", () => {
    expect(code(check("/data/Plugin-backups", files))).toBe("ok");
    expect(code(check("/data", files))).toBe("ok");
  });
});

describe("checkOutsidePlugin: регистр (D-5) — зависит от файловой системы, а не от догадки", () => {
  it("регистронезависимая ФС (macOS APFS): /data/PLUGIN/x — тот же каталог → отказ", () => {
    expect(code(check("/data/PLUGIN/x", fakeFiles({ dirs: ["/data", PLUGIN], ci: true })))).toBe("path_inside_plugin");
  });
  it("регистрозависимая ФС: /data/PLUGIN — другой каталог → допустим (ложного отказа нет)", () => {
    expect(code(check("/data/PLUGIN/x", fakeFiles({ dirs: ["/data", PLUGIN], ci: false })))).toBe("ok");
  });
  it("регистр каталога плагина неизвестен (каталога нет, определить нельзя) — осторожно как регистронезависимая", () => {
    const unknown: BackupFilesPort = { ...fakeFiles({ dirs: [], ci: false }), caseInsensitive: () => true };
    expect(code(check("/data/PLUGIN/x", unknown))).toBe("path_inside_plugin");
  });
  it("ссылка на каталог плагина раскрывается и сравнивается с учётом регистра ФС", () => {
    const files = fakeFiles({ dirs: ["/data", PLUGIN], links: { "/out/link": PLUGIN }, ci: true });
    expect(code(check("/out/link/x", files))).toBe("path_inside_plugin");
  });
});

describe("checkOutsidePlugin: каталог плагина сам задан ссылкой (M06/M07)", () => {
  const files = fakeFiles({
    dirs: ["/data", PLUGIN, "/elsewhere", "/o"],
    links: { "/p/link": PLUGIN, "/o/l": PLUGIN, "/data/Plugin/lnk": "/elsewhere" },
    ci: false,
  });
  it("реальный путь цели лежит в реальном каталоге плагина, а лексически нигде не совпадает → отказ", () => {
    expect(code(check("/o/l/x", files, ["/p/link"]))).toBe("path_inside_plugin");
  });
  it("лексически внутри реального каталога плагина, но по ссылке уходит наружу → всё равно внутри плагина (удалится с ним)", () => {
    expect(code(check("/data/Plugin/lnk/x", files, ["/p/link"]))).toBe("path_inside_plugin");
    expect(code(check("/data/Plugin/lnk/x", files))).toBe("path_inside_plugin");
  });
  it("путь вне плагина при каталоге-ссылке допустим", () => {
    expect(code(check("/elsewhere/x", files, ["/p/link"]))).toBe("ok");
  });
});
