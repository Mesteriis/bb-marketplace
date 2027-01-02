import { expect, it } from "vitest";
import { checkScheme, compareScheme, newLinks } from "./scheme-check.ts";

it("видит перенос файла между блоками без новой строки импорта и пропускает тесты", () => {
  const old = [{ from: "a.ts", to: "b.ts", line: 3 }];
  const after = [...old, { from: "skip.test.ts", to: "b.ts", line: 2 }];
  const uses = newLinks(old, after, {
    before: () => "a",
    after: path => path === "b.ts" ? "b" : "a",
  });
  expect(uses).toEqual([{ from: "a", to: "b", file: "a.ts", line: 3 }]);
  expect(checkScheme({ blocks: [], rules: [{ from: "a", to: "b", why: "Граница", state: "forbidden" }] }, uses))
    .toEqual([{ from: "a", to: "b", file: "a.ts", line: 3, reason: "forbidden" }]);
});

it("перенос строки старого импорта не считается новой связью", () => {
  const block = (path: string) => path === "a.ts" ? "a" : "b";
  expect(newLinks([{ from: "a.ts", to: "b.ts", line: 1 }], [{ from: "a.ts", to: "b.ts", line: 7 }], block)).toEqual([]);
});

it("разрешает исходное направление, требует правило для обратного и соблюдает запрет", () => {
  const uses = [
    { from: "web", to: "core", file: "routes.ts", line: 12 },
    { from: "core", to: "web", file: "logic.ts", line: 8 },
    { from: "web", to: "queue", file: "routes.ts", line: 15 },
    { from: "core", to: "db", file: "logic.ts", line: 22 },
  ];
  const before = [{ from: "web", to: "core" }, { from: "web", to: "queue" }];
  expect(checkScheme({ blocks: [], rules: [
    { from: "web", to: "queue", state: "forbidden", why: "Граница" },
    { from: "core", to: "db", state: "allowed", why: "Хранение" },
  ] }, uses, before)).toEqual([
    { from: "core", to: "web", file: "logic.ts", line: 8, reason: "unknown" },
    { from: "web", to: "queue", file: "routes.ts", line: 15, reason: "forbidden" },
  ]);
});

it("не вменяет связь из соседней влитой карточки и различает свою новую связь тех же блоков", () => {
  const parts = [
    { key: "web", title: "Веб", purpose: "Маршруты", paths: ["neighbor.go", "own.go"], mainFiles: [], dependsOn: [], tests: [] },
    { key: "core", title: "Ядро", purpose: "Данные", paths: ["core/main.go"], mainFiles: [], dependsOn: [], tests: [] },
  ];
  const scheme = { blocks: [
    { key: "web", title: "Веб", purpose: "Маршруты", parts: ["web"] },
    { key: "core", title: "Ядро", purpose: "Данные", parts: ["core"] },
  ], rules: [] };
  const neighbors = [{ from: "neighbor.go", to: "core/main.go", line: 7 }];
  expect(compareScheme(scheme, scheme, parts, [], [
    { from: "neighbor.go", to: "core/main.go", line: 9 }, { from: "own.go", to: "core/main.go", line: 12 },
  ], neighbors)).toEqual({ findings: [{ from: "web", to: "core", file: "own.go", line: 12, reason: "unknown" }] });
});

it("при переносе берёт старый путь из карты, а новый — по ближайшей папке", () => {
  const parts = [
    { key: "web", title: "Веб", purpose: "Маршруты", paths: ["web/known.go", "shared/old.go"], mainFiles: [], dependsOn: [], tests: [] },
    { key: "core", title: "Ядро", purpose: "Данные", paths: ["core/known.go"], mainFiles: [], dependsOn: [], tests: [] },
  ];
  const scheme = { blocks: [
    { key: "web", title: "Веб", purpose: "Маршруты", parts: ["web"] },
    { key: "core", title: "Ядро", purpose: "Данные", parts: ["core"] },
  ], rules: [] };
  expect(compareScheme(scheme, scheme, parts, [{ from: "shared/old.go", to: "web/known.go", line: 7 }],
    [{ from: "core/nested/new.go", to: "web/known.go", line: 7 }], [], ["core/nested/new.go"]))
    .toMatchObject({ findings: [{ from: "core", to: "web", file: "core/nested/new.go", line: 7, reason: "unknown" }] });
});

it("не назначает часть по корню даже при карте с одной частью", () => {
  const parts = [{ key: "web", title: "Веб", purpose: "Маршруты", paths: ["known.go", "web/known.go"], mainFiles: [], dependsOn: [], tests: [] }];
  const scheme = { blocks: [{ key: "web", title: "Веб", purpose: "Маршруты", parts: ["web"] }], rules: [] };
  expect(compareScheme(scheme, scheme, parts, [], [], [], ["loose.go", "other/new.go", "web/new.go"]))
    .toEqual({ findings: [], unchecked: { count: 2, paths: ["loose.go", "other/new.go"] } });
});

it("две части одного блока не делают папку однозначной, а ближайшая известная папка важнее родителя", () => {
  const parts = [
    { key: "public", title: "Вход", purpose: "Принимает", paths: ["mixed/a.go"], mainFiles: [], dependsOn: [], tests: [] },
    { key: "private", title: "Внутри", purpose: "Считает", paths: ["mixed/inner/b.go"], mainFiles: [], dependsOn: [], tests: [] },
  ];
  const scheme = { blocks: [{ key: "web", title: "Веб", purpose: "Маршруты", parts: ["public", "private"] }], rules: [] };
  expect(compareScheme(scheme, scheme, parts, [], [], [], ["mixed/new.go", "mixed/inner/new.go"]))
    .toEqual({ findings: [], unchecked: { count: 1, paths: ["mixed/new.go"] } });
});

it("импорт пакета Go сверяет оба блока, независимо от файла, показанного графом", () => {
  const parts = [
    { key: "web", title: "Веб", purpose: "Маршруты", paths: ["web/view.go"], mainFiles: [], dependsOn: [], tests: [] },
    { key: "core", title: "Ядро", purpose: "Данные", paths: ["pkg/data.go"], mainFiles: [], dependsOn: [], tests: [] },
    { key: "private", title: "Внутри", purpose: "Считает", paths: ["pkg/private.go"], mainFiles: [], dependsOn: [], tests: [] },
  ];
  const scheme = { blocks: [
    { key: "web", title: "Веб", purpose: "Маршруты", parts: ["web"] },
    { key: "core", title: "Ядро", purpose: "Данные", parts: ["core"] },
    { key: "private", title: "Внутри", purpose: "Считает", parts: ["private"] },
  ], rules: [
    { from: "web", to: "core", state: "allowed" as const, why: "Граница" },
    { from: "web", to: "private", state: "forbidden" as const, why: "Внутренний блок" },
  ] };
  expect(compareScheme(scheme, scheme, parts, [], [{ from: "web/view.go", to: "pkg/data.go", line: 29 }]))
    .toEqual({ findings: [{ from: "web", to: "private", file: "web/view.go", line: 29, reason: "forbidden" }] });
  expect(compareScheme(scheme, scheme, parts, [{ from: "web/view.go", to: "pkg/data.go", line: 29 }],
    [{ from: "web/view.go", to: "pkg/private.go", line: 38 }])).toEqual({ findings: [] });
});
