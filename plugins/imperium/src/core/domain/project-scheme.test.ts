import { expect, it } from "vitest";
import { applyChanges, resolveScheme, schemeDiff, schemeLinks, type Scheme } from "./project-scheme.ts";

const base: Scheme = {
  blocks: [
    { key: "a", title: "Приём", purpose: "Принимает запрос", parts: ["input", "log"] },
    { key: "b", title: "Ответ", purpose: "Возвращает результат", parts: ["output"] },
    { key: "c", title: "Чтение", purpose: "Читает данные", parts: ["read"] },
  ],
  rules: [{ from: "a", to: "b", state: "allowed", why: "Передача результата" }],
};
const parts = new Set(["input", "log", "output", "read"]);

it("показывает каждую неверную часть и конец связи и оставляет исходную схему", () => {
  const snapshot = JSON.stringify(base);
  expect(applyChanges(base, [
    { op: "put_block", block: { key: "c", title: "Чтение", purpose: "Читает данные", parts: ["input", "missing"] }, why: "Перенос" },
    { op: "put_rule", rule: { from: "noop", to: "unknown", why: "Причина", state: "forbidden" } },
    { op: "drop_block", key: "b", why: "Замена" },
  ], parts)).toEqual({ ok: false, problems: [
    'changes[0].block.parts[1]: неизвестная часть "missing"',
    'changes[0].block.parts[0]: часть "input" уже входит в blocks[0].parts[0]',
    'changes[2].key: блок "b" указан в rules[0].to',
    'changes[1].rule.from: неизвестный блок "noop"',
    'changes[1].rule.to: неизвестный блок "unknown"',
  ] });
  expect(JSON.stringify(base)).toBe(snapshot);
});

it("принимает удаление блока и его правила одним набором", () => {
  expect(applyChanges(base, [
    { op: "drop_block", key: "b", why: "Перенос" },
    { op: "drop_rule", from: "a", to: "b", why: "Правило больше не нужно" },
    { op: "put_block", block: { key: "c", title: "Чтение", purpose: "Читает данные", parts: ["read", "output"] }, why: "Перенос" },
  ], parts)).toEqual({
    ok: true, scheme: { blocks: [
      { key: "a", title: "Приём", purpose: "Принимает запрос", parts: ["input", "log"] },
      { key: "c", title: "Чтение", purpose: "Читает данные", parts: ["read", "output"] },
    ], rules: [] },
  });
});

it("показывает пропавшие цели удаления и пустое обоснование", () => {
  expect(applyChanges(base, [
    { op: "drop_block", key: "unknown", why: " " },
    { op: "drop_rule", from: "b", to: "c", why: "Причина" },
  ], parts)).toEqual({ ok: false, problems: [
    "changes[0].why: требуется обоснование",
    'changes[0].key: неизвестный блок "unknown"',
    'changes[1]: неизвестное правило "b" → "c"',
  ] });
});

it("группирует прямое и обратное направления и исключает тестовые и внутренние рёбра", () => {
  expect(schemeLinks(base, [
    { from: "input", to: "output", count: 90, sample: [{ from: "api/main.go", to: "result/run.go", line: 8 }] },
    { from: "output", to: "input", count: 2, sample: [{ from: "result/action.ts", to: "api/input.ts", line: 3 }] },
    { from: "input", to: "log", count: 8, sample: [] },
    { from: "input", to: "read", count: 3, sample: [
      { from: "api/main_test.go", to: "storage/record.go", line: 3 },
      { from: "api/ui.test.tsx", to: "storage/record.ts", line: 4 },
      { from: "api/ui.ts", to: "storage/record.spec.ts", line: 5 },
    ] },
  ])).toEqual([{ a: "a", b: "b", count: 90, back: 2, sample: [
    { from: "api/main.go", to: "result/run.go", line: 8 },
    { from: "result/action.ts", to: "api/input.ts", line: 3 },
  ] }]);
});

it("при обновлении карты убирает пропавшую часть и показывает новую без блока", () => {
  expect(resolveScheme(base, new Set(["input", "output", "read", "new"]))).toEqual({
    blocks: [
      { key: "a", title: "Приём", purpose: "Принимает запрос", parts: ["input"] },
      { key: "b", title: "Ответ", purpose: "Возвращает результат", parts: ["output"] },
      { key: "c", title: "Чтение", purpose: "Читает данные", parts: ["read"] },
    ],
    rules: [{ from: "a", to: "b", state: "allowed", why: "Передача результата" }],
    unassigned: ["new"],
  });
});

it("различает добавление, удаление и правку по ключам, порядок частей не меняет блок", () => {
  const after: Scheme = {
    blocks: [
      { key: "a", title: "Приём", purpose: "Принимает запрос", parts: ["log", "input"] },
      { key: "b", title: "Ответ API", purpose: "Возвращает результат", parts: ["output"] },
      { key: "d", title: "Проверка", purpose: "Проверяет ответ", parts: ["read"] },
    ],
    rules: [
      { from: "a", to: "b", state: "forbidden", why: "Через проверку" },
      { from: "a", to: "d", state: "allowed", why: "Проверяет ответ" },
    ],
  };
  expect(schemeDiff(base, after)).toEqual({
    blocks: {
      added: [{ key: "d", title: "Проверка", purpose: "Проверяет ответ", parts: ["read"] }],
      removed: [{ key: "c", title: "Чтение", purpose: "Читает данные", parts: ["read"] }],
      changed: [{
        before: { key: "b", title: "Ответ", purpose: "Возвращает результат", parts: ["output"] },
        after: { key: "b", title: "Ответ API", purpose: "Возвращает результат", parts: ["output"] },
      }],
    },
    rules: {
      added: [{ from: "a", to: "d", state: "allowed", why: "Проверяет ответ" }],
      removed: [],
      changed: [{
        before: { from: "a", to: "b", state: "allowed", why: "Передача результата" },
        after: { from: "a", to: "b", state: "forbidden", why: "Через проверку" },
      }],
    },
  });
});
