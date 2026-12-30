import { describe, expect, it } from "vitest";
import { checkParts, type InventoryFile, type Part } from "./introduction.ts";

const files: InventoryFile[] = [
  { path: "a.go", lines: 11_998, bytes: 42, kind: "text" },
  { path: "имя с пробелом.md", lines: 1, bytes: 4, kind: "text" },
  { path: "dir/б.ts", lines: 1, bytes: 4, kind: "text" },
  { path: "dir/с\nпереносом.ts", lines: 1, bytes: 4, kind: "text" },
  { path: "image.bin", lines: 0, bytes: 4, kind: "binary" },
  { path: "outside", lines: 0, bytes: 4, kind: "symlink" },
  { path: "vendor/module", lines: 0, bytes: 0, kind: "submodule" },
];
const excluded = [
  { path: "image.bin", reason: "binary" },
  { path: "outside", reason: "binary" },
  { path: "vendor/module", reason: "vendored" },
] as const;
const part = (key: string, ...paths: string[]): Part => ({ key, title: key, paths });

describe("полнота разметки закреплённого коммита", () => {
  it("сохраняет пробелы, кириллицу и перевод строки и принимает ровно 12 000 строк", () => {
    expect(checkParts([
      part("code", "a.go", "имя с пробелом.md", "dir/б.ts"),
      part("rest", "dir/с\nпереносом.ts"),
    ], excluded, files)).toEqual({ ok: true });
  });

  it("называет пропуск, повтор и часть из 12 001 строки", () => {
    expect(checkParts([
      part("code", "a.go", "имя с пробелом.md", "dir/б.ts", "dir/с\nпереносом.ts"),
      part("rest", "a.go"),
    ], excluded.slice(0, 2), files)).toEqual({
      ok: false, missing: ["vendor/module"], repeated: ["a.go"], oversized: ["code"],
    });
  });

  it("отклоняет 41-ю часть", () => {
    const many = Array.from({ length: 41 }, (_, i) => ({ path: `file-${i + 1}`, kind: "text" as const, lines: 1, bytes: 1 }));
    expect(checkParts(many.map(({ path }) => part(path, path)), [], many)).toEqual({
      ok: false, missing: [], repeated: [], oversized: ["file-41"],
    });
  });
});
