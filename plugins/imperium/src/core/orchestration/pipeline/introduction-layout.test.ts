import { inventoryDocuments } from "./introduction-materials.ts";
import { describe, expect, it } from "vitest";
import { parseIntroductionPlan } from "./introduction.ts";
import type { InventoryFile } from "../../domain/introduction.ts";

const commit = "1234567890123456789012345678901234567890";
const file = (path: string, lines = 1, kind: InventoryFile["kind"] = "text"): InventoryFile => ({ path, lines, kind, bytes: 42 });
const part = (key: string, ...paths: string[]) => ({ key, title: key, paths });
function parse(parts: ReturnType<typeof part>[], files: InventoryFile[], excluded: { path: string; reason: string }[] = []) {
  return parseIntroductionPlan({ kind: "text", text: JSON.stringify({ parts, excluded }) }, { commit, files, dirty: false }, 40);
}

describe("развёртка папок знакомства", () => {
  it("укладывает 10 000 файлов в 200 папках в план до 20 КиБ", () => {
    const groups = Array.from({ length: 200 }, (_, i) => `area-${i}`);
    const files = groups.flatMap(group => Array.from({ length: 50 }, (_, i) => file(`${group}/file-${i}.ts`)));
    const parts = Array.from({ length: 20 }, (_, i) => part(`p${i}`, ...groups.slice(i * 10, i * 10 + 10).map(group => `${group}/`)));
    expect(new TextEncoder().encode(JSON.stringify({ parts, excluded: [] })).length).toBeLessThan(20_480);
    const plan = parse(parts, files);
    expect(plan.ok && plan.cards.length).toBe(20);
    expect(plan.ok && plan.cards[0]?.paths?.length).toBe(500);
    expect(plan.ok && plan.cards.flatMap(card => card.paths ?? []).length).toBe(10_000);
  });

  it("точный путь сильнее вложенной папки, вложенная сильнее родительской, ./ только для корня", () => {
    const plan = parse([part("root", "./"), part("app", "код/"), part("nested", "код/под папка/")], [
      file("имя\n с пробелом.md"), file("код/а.ts"), file("код/под папка/б.ts"), file("код/под папка/прочее.ts"),
      file("код/.env"), file("код/наружу", 0, "symlink"), file("код/bin", 0, "binary"), file("код/mod", 0, "submodule"),
      file("код/огромный.ts", 12_001),
    ], [{ path: "код/под папка/прочее.ts", reason: "generated" }]);
    expect(plan.ok && plan.cards.map(card => card.paths)).toEqual([
      ["имя\n с пробелом.md"], ["код/а.ts"], ["код/под папка/б.ts"],
    ]);
    expect(plan).toMatchObject({ excluded: [
      { path: "код/под папка/прочее.ts", reason: "generated" },
      { path: "код/.env", reason: "binary" }, { path: "код/наружу", reason: "binary" },
      { path: "код/bin", reason: "binary" }, { path: "код/mod", reason: "vendored" },
      { path: "код/огромный.ts", reason: "too_large" },
    ] });
  });

  it("после разворота принимает 12 000 строк, отклоняет 12 001 и повтор папки", () => {
    expect(parse([part("src", "src/")], [file("src/a", 11_999), file("src/b", 1)])).toMatchObject({ ok: true });
    expect(parse([part("src", "src/")], [file("src/a", 11_999), file("src/b", 2)])).toEqual({
      ok: false, code: "shape", detail: 'Превышен размер или предел частей (1): ["src"].',
    });
    expect(parse([part("a", "src/"), part("b", "src/")], [file("src/a")])).toMatchObject({ ok: false, detail: 'Повторены пути (1): ["src/"].' });
    expect(parse([part("a", "")], [file("src/a")])).toMatchObject({ ok: false, code: "shape" });
    expect(parse([part("root", "./")], [file("src/a", 4), file("src/b", 6)])).toMatchObject({
      ok: false, detail: 'Пропущены файлы (2): "src/" — файлов — 2, строк — 10.',
    });
  });
});

it("делит опись больше миллиона знаков на допустимые по размеру файлы", () => {
  const files = Array.from({ length: 6_000 }, (_, i) => file(`папка/${"a".repeat(150)}/${i}.ts`));
  const result = inventoryDocuments({ commit, files, dirty: true })!;
  expect(result.map(item => item.path)).toEqual(["docs/imperium/{run}/inventory.json", "docs/imperium/{run}/inventory-2.json"]);
  expect(result.every(item => item.text.length <= 1_000_000)).toBe(true);
  expect(result.flatMap(item => JSON.parse(item.text).files).length).toBe(6_000);
});

it("агент не прячет текстовый файл под причиной, которую определяет код", () => {
  for (const reason of ["binary", "too_large"]) {
    expect(parse([], [file("a.ts")], [{ path: "a.ts", reason }])).toMatchObject({ ok: false, code: "shape" });
  }
  expect(parse([], [file("a.ts")], [{ path: "a.ts", reason: "generated" }])).toMatchObject({ ok: true, cards: [] });
});
