// P6A-03, D468: отпечаток дерева навыка. Эталонные хэши посчитаны отдельным SHA-256, не проверяемым кодом.
import { describe, expect, it } from "vitest";
import { treeHash } from "./tree-hash.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);
const two = () => [{ path: "SKILL.md", sha256: A }, { path: "scripts/run.sh", sha256: B }];
const TWO = "44f5861baa10598af1db3c7e22a572e788f86510dcfd163ca1fdd00ee13cf16c";

describe("tree_hash", () => {
  it("(1) два набора в разном порядке чтения дают один хэш — литерал формата", () => {
    expect(treeHash(two())).toBe(TWO);
    expect(treeHash(two().reverse())).toBe(TWO);
  });

  it("порядок путей — сравнением строк JS, а не по локали", () => {
    const files = ["b", "a/b", "a-b", "a", "B"].map((path) => ({ path, sha256: { B: "1", a: "2", "a-b": "3", "a/b": "4", b: "5" }[path]!.repeat(64) }));
    expect(treeHash(files)).toBe("89f3f736e3df42025baa5f4ad6af006fc7d86ec1cde3eda42e38b086b669e735");
  });

  it("один изменённый знак содержимого или пути — другой хэш; регистр и пробелы не сглаживаются", () => {
    const changed = [
      [{ path: "SKILL.md", sha256: A }, { path: "scripts/run.sh", sha256: `${"b".repeat(63)}c` }],
      [{ path: "skill.md", sha256: A }, { path: "scripts/run.sh", sha256: B }],
      [{ path: "SKILL.md ", sha256: A }, { path: "scripts/run.sh", sha256: B }],
      [{ path: "SKILL.md", sha256: B }, { path: "scripts/run.sh", sha256: A }],
    ].map(treeHash);
    expect(new Set([TWO, ...changed]).size).toBe(5);
    expect(changed.every((h) => /^[0-9a-f]{64}$/.test(h as string))).toBe(true);
  });

  const BAD: [string, unknown][] = [
    ["пустой список", []],
    ["не список", { path: "a", sha256: A }],
    ["повтор пути", [{ path: "a", sha256: A }, { path: "a", sha256: A }]],
    ["пустой путь", [{ path: "", sha256: A }]],
    ["абсолютный путь", [{ path: "/etc/passwd", sha256: A }]],
    ["обратная косая черта", [{ path: "a\\b", sha256: A }]],
    ["префикс диска", [{ path: "C:/a", sha256: A }]],
    ["префикс диска без косой черты", [{ path: "c:a", sha256: A }]],
    ["сегмент ..", [{ path: "a/../b", sha256: A }]],
    ["сегмент .", [{ path: "./a", sha256: A }]],
    ["пустой сегмент", [{ path: "a//b", sha256: A }]],
    ["косая черта в конце", [{ path: "a/", sha256: A }]],
    ["хэш короче", [{ path: "a", sha256: "a".repeat(63) }]],
    ["хэш заглавными", [{ path: "a", sha256: "A".repeat(64) }]],
    ["нет хэша", [{ path: "a" }]],
    ["лишнее поле", [{ path: "a", sha256: A, mtime: 1 }]],
    ["одна плохая запись из двух", [{ path: "ok", sha256: A }, { path: "..", sha256: A }]],
  ];
  it.each(BAD)("отказ: %s", (_name, files) => {
    expect(treeHash(files)).toBeNull();
  });
});
