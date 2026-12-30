import { expect, it } from "vitest";
import { fileUsers, focusedFileEdges, mergeFileEdges, partLinks } from "./code-graph.ts";

const edges = [
  { from: "api/b.go", to: "devices/main.go", line: 9 },
  { from: "api/a.go", to: "devices/main.go", line: 8 },
  { from: "api/a.go", to: "devices/main.go", line: 3 },
  { from: "api/a.go", to: "devices/main.go", line: 10 },
  { from: "devices/main.go", to: "devices/store.go", line: 4 },
  { from: "outside.go", to: "api/a.go", line: null },
];

it("считает связи между частями и выбирает первые три по пути и строке", () => {
  expect(partLinks([
    { key: "api", title: "API", paths: ["api/a.go", "api/b.go"] },
    { key: "devices", title: "Хранилище", paths: ["devices/main.go", "devices/store.go"] },
  ], edges)).toEqual([{
    from: "api", to: "devices", count: 4, scope: "package", sample: [
      { from: "api/a.go", to: "devices/main.go", line: 3 },
      { from: "api/a.go", to: "devices/main.go", line: 8 },
      { from: "api/a.go", to: "devices/main.go", line: 10 },
    ],
  }]);
});

it("показывает зависимости любого файла Go-пакета, исключая сам пакет", () => {
  expect(fileUsers(edges, "devices/store.go", 2)).toEqual({ scope: "package", files: [
    { path: "api/a.go", depth: 1 }, { path: "api/b.go", depth: 1 }, { path: "outside.go", depth: 2 },
  ] });
});

it.each([
  [1, [{ path: "b.ts", depth: 1 }]],
  [2, [{ path: "b.ts", depth: 1 }, { path: "c.ts", depth: 2 }]],
  [3, [{ path: "b.ts", depth: 1 }, { path: "c.ts", depth: 2 }, { path: "d.ts", depth: 3 }]],
] as const)("для TypeScript обходит обратные связи без цикла до глубины %i", (depth, expected) => {
  expect(fileUsers([
    { from: "b.ts", to: "a.ts", line: 1 }, { from: "c.ts", to: "b.ts", line: 1 },
    { from: "a.ts", to: "c.ts", line: 1 }, { from: "d.ts", to: "c.ts", line: 1 },
  ], "a.ts", depth)).toEqual({ scope: "file", files: expected });
});

it("подтверждает связь другим построителем, даже если его отчёт не указывает строку", () => {
  expect(mergeFileEdges([
    { builder: "exporter", files: [{ from: "a.ts", to: "b.ts", line: 2 }, { from: "a.ts", to: "c.ts", line: 3 }] },
    { builder: "other", files: [{ from: "a.ts", to: "b.ts", line: null }] },
  ])).toEqual([
    { from: "a.ts", to: "b.ts", line: 2, confidence: "confirmed", builders: ["exporter", "other"] },
    { from: "a.ts", to: "c.ts", line: 3, confidence: "exporter", builders: ["exporter"] },
  ]);
});

it("импорт Go-пакета ведёт к обеим его частям, не связывая части между собой и сохраняя TS", () => {
  expect(partLinks([
    { key: "api", title: "API", paths: ["api/api.go", "api/view.ts"] },
    { key: "hosts", title: "Хосты", paths: ["alerts/hosts.go", "alerts/host.ts"] },
    { key: "services", title: "Сервисы", paths: ["alerts/services.go"] },
    { key: "test", title: "Тесты", paths: ["alerts/hosts_test.go"] },
  ], [
    { from: "api/api.go", to: "alerts/hosts.go", line: 2 },
    { from: "api/view.ts", to: "alerts/host.ts", line: 3 },
    { from: "alerts/hosts.go", to: "alerts/services.go", line: 4 },
  ])).toEqual([
    { from: "api", to: "hosts", count: 1, sample: [{ from: "api/view.ts", to: "alerts/host.ts", line: 3 }] },
    { from: "api", to: "hosts", count: 1, scope: "package", sample: [{ from: "api/api.go", to: "alerts/hosts.go", line: 2 }] },
    { from: "api", to: "services", count: 1, scope: "package", sample: [{ from: "api/api.go", to: "alerts/hosts.go", line: 2 }] },
  ]);
});

it("Go-тест в своей папке виден как пользователь, сам пользователей не имеет и не расширяет обход", () => {
  const edges = [
    { from: "devices/hosts_test.go", to: "devices/store.go", line: 1 },
    { from: "api/alerts.go", to: "devices/store.go", line: 4 },
    { from: "other/ignored.go", to: "devices/hosts_test.go", line: 8 },
    { from: "http/main.go", to: "api/alerts.go", line: 3 },
  ];
  expect(fileUsers(edges, "devices/hosts_test.go", 3)).toEqual({ scope: "file", files: [] });
  expect(fileUsers(edges, "devices/other.go", 3)).toEqual({ scope: "package", files: [
    { path: "api/alerts.go", depth: 1 }, { path: "devices/hosts_test.go", depth: 1 }, { path: "http/main.go", depth: 2 },
  ] });
});

it("сводит пару к одной строке по порядку построителей, независимо от порядка их завершения", () => {
  expect(mergeFileEdges([
    { builder: "zeta", files: [{ from: "a.ts", to: "b.ts", line: 4 }] },
    { builder: "alpha", files: [{ from: "a.ts", to: "b.ts", line: 16 }] },
  ])).toEqual([{ from: "a.ts", to: "b.ts", line: 16, confidence: "confirmed", builders: ["alpha", "zeta"] }]);
});

it("выбирает нужные рёбра в обе стороны по правилу Go-пакета, а тестовые файлы не расширяют обход", () => {
  const edges = [
    { from: "unrelated.ts", to: "other.ts", line: 1 },
    { from: "caller/main.go", to: "pkg/a.go", line: 4 },
    { from: "app/serve.go", to: "caller/worker.go", line: 9 },
    { from: "pkg/a.go", to: "base/first.go", line: 2 },
    { from: "pkg/b.go", to: "pkg/a.go", line: 3 },
    { from: "pkg/a_test.go", to: "base/first.go", line: 1 },
    { from: "caller/check_test.go", to: "pkg/a.go", line: 5 },
    { from: "app/tester.go", to: "caller/check_test.go", line: 8 },
  ];
  expect(focusedFileEdges(edges, { focus: ["pkg/b.go"], direction: "both", depth: 2 })).toEqual([
    { from: "caller/main.go", to: "pkg/a.go", line: 4 },
    { from: "app/serve.go", to: "caller/worker.go", line: 9 },
    { from: "pkg/a.go", to: "base/first.go", line: 2 },
    { from: "caller/check_test.go", to: "pkg/a.go", line: 5 },
  ]);
  expect(focusedFileEdges(edges, { focus: ["pkg/b.go"], direction: "from", depth: 1 }))
    .toEqual([{ from: "pkg/a.go", to: "base/first.go", line: 2 }]);
  expect(focusedFileEdges(edges, { focus: ["pkg/b.go"], direction: "to", depth: 1 })).toEqual([
    { from: "caller/main.go", to: "pkg/a.go", line: 4 },
    { from: "caller/check_test.go", to: "pkg/a.go", line: 5 },
  ]);
});
