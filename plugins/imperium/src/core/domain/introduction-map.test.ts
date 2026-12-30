import { describe, expect, it } from "vitest";
import { parseMapReport, parseReadReport } from "./introduction-map.ts";

const parts = [
  { key: "a", title: "Приём", paths: ["src/a.ts", "src/tests/a.test.ts"] },
  { key: "b", title: "Выдача", paths: ["src/b.ts"] },
];
const excluded = [{ path: "bin", reason: "binary" }] as const;
const a = { purpose: "Принимает файлы", mainFiles: ["src/a.ts"], dependsOn: ["b"], tests: ["src/tests/"] };
const read = { ...a, unread: [] };
const map = {
  overview: "Файловый архив", parts: { a },
  howTo: { build: null, run: "npm start", check: null, install: null },
  external: ["Каталог документов"], unread: [],
};

describe("отчёты карты", () => {
  it("принимает карту с одной из двух частей и отчёт чтения с папкой тестов", () => {
    expect(parseReadReport(JSON.stringify(read), parts[0]!, parts)).toEqual({ ok: true, value: read });
    expect(parseMapReport(JSON.stringify(map), parts, excluded)).toEqual({ ok: true, value: map });
  });

  it("ссылки в никуда, чужие главные файлы и лишние поля отбрасываются, отчёт остаётся", () => {
    expect(parseReadReport(JSON.stringify({ ...read, key: "a", extra: 1, dependsOn: ["b", "a", "нет", "b"], mainFiles: ["src/b.ts", "src/a.ts"],
      tests: ["src/test/", "src/tests/", "нет.ts"], unread: [{ path: "bin", reason: "невозможно" }, { path: "src/a.ts", reason: "не открылся" }] }), parts[0]!, parts))
      .toEqual({ ok: true, value: { ...a, unread: [{ path: "src/a.ts", reason: "не открылся" }] } });
    expect(parseMapReport(JSON.stringify({ ...map, extra: 1, parts: { a: { ...a, mainFiles: ["src/b.ts"] }, missing: a },
      unread: [{ path: "bin", reason: "невозможно" }] }), parts, excluded)).toEqual({ ok: true, value: { ...map, parts: { a: { ...a, mainFiles: [] } } } });
  });

  it("тесты части могут лежать в другой части: проба «Лавка», отдельная папка tests", () => {
    const shop = [
      { key: "app", title: "Лавка", paths: ["shop/__init__.py", "shop/pricing.py"] },
      { key: "tests", title: "Тесты", paths: ["tests/__init__.py", "tests/test_shop.py"] },
    ];
    const app = { purpose: "Заказы и цены", mainFiles: ["shop/pricing.py"], dependsOn: [], tests: ["tests/"] };
    expect(parseReadReport(JSON.stringify(app), shop[0]!, shop)).toEqual({ ok: true, value: app });
    expect(parseMapReport(JSON.stringify({ ...map, parts: { app: { ...app, tests: ["tests/test_shop.py"] } } }), shop, []))
      .toMatchObject({ ok: true, value: { parts: { app: { tests: ["tests/test_shop.py"] } } } });
  });

  it("длинное укорачивается до предела, пустая команда становится неизвестной", () => {
    const long = parseMapReport(JSON.stringify({ ...map, overview: "я".repeat(6001), howTo: { build: "", run: "я".repeat(2001), check: null },
      external: [...Array(50).fill("Склад"), "лишний"] }), parts, excluded);
    expect(long.ok && [[...long.value.overview].length, long.value.overview.at(-1), long.value.howTo.build, [...long.value.howTo.run!].length,
      long.value.howTo.install, long.value.external.length]).toEqual([6000, "…", null, 2000, null, 50]);
    const files = Array.from({ length: 20 }, (_, i) => `f${i}.ts`);
    const many = parseReadReport(JSON.stringify({ ...a, mainFiles: files, dependsOn: [], tests: [] }), { key: "x", title: "X", paths: files }, []);
    expect(many.ok && many.value.mainFiles).toHaveLength(12);
  });

  it.each([
    [{ purpose: undefined }, "purpose", "поле пропущено или другого типа, нужен string"],
    [{ purpose: " " }, "purpose", "поле пустое"],
    [{ tests: "src/tests/" }, "tests", "поле пропущено или другого типа, нужен array"],
  ])("возврат называет поле и причину", (change, field, hint) => {
    expect(parseReadReport(JSON.stringify({ ...read, ...change }), parts[0]!, parts)).toEqual({ ok: false, field, hint });
  });

  it("ограничивает всю карту в байтах UTF-8", () => {
    const paths = Array.from({ length: 1750 }, (_, i) => `file-${i}.txt`);
    const supported = [{ key: "a", title: "Приём", paths }];
    const big = { ...map, parts: {}, unread: paths.map(path => ({ path, reason: "я".repeat(300) })) };
    expect(parseMapReport(JSON.stringify(big), supported, [])).toEqual({ ok: false, field: "map", hint: "отчёт больше 256 КиБ, сократи тексты" });
  });
});
