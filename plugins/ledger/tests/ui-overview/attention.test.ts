// «Обзор» B: «Требует внимания» — what waits for the owner's decision, one row a source.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { Attention } from "../../src/ui/overview/attention.ts";
import { attentionRows, tasksText, type AttentionSource } from "../../src/ui/overview/attention-model.ts";
import { elements } from "../ui-kit/tree.ts";

const ready = (value: number) => ({ status: "ready" as const, value });
const all: AttentionSource[] = [
  { id: "radar", data: ready(2) }, { id: "zenmoney", data: ready(15) }, { id: "transfers", data: ready(18) }, { id: "periods", data: ready(1) },
  { id: "dry", data: ready(4) }, { id: "reviews", data: ready(1) }, { id: "deadlines", data: ready(3) },
];

test("a row a source, in the card's own order, with what the count is of", () => {
  const { rows, total, loading } = attentionRows(all);
  assert.deepEqual(rows.map(row => [row.id, row.title, row.count]), [
    ["zenmoney", "Вопросы ZenMoney", 15], ["transfers", "Переводы между своими счетами", 18], ["periods", "Расхождения периодов", 1],
    ["dry", "Строки сухого режима", 4], ["reviews", "Оценки договоров", 1], ["deadlines", "Сроки комплектов", 3], ["radar", "Очередь радара", 2],
  ]);
  assert.deepEqual(rows.map(row => row.detail), ["Дубль, изменение или удаление операции, чей это счёт — нужен ответ", "Предложены — подтвердить или отклонить",
    "Заморозки не сходятся с расчётом", "Что было бы отклонено в закрытых периодах", "Готовы и ещё не открыты",
    "Уведомления по договорам — к сроку", "Законы и возможности ждут решения"]);
  assert.deepEqual([total, loading], [44, false]);
});

test("only sources with something to do; nothing to do anywhere — no rows and no total", () => {
  const some = attentionRows([{ id: "zenmoney", data: ready(0) }, { id: "transfers", data: ready(2) }, { id: "radar", data: ready(0) }]);
  assert.deepEqual([some.rows.map(row => row.id), some.total], [["transfers"], 2]);
  assert.deepEqual(attentionRows(all.map(source => ({ ...source, data: ready(0) }))), { rows: [], total: 0, loading: false });
});

test("a source that failed keeps its row without a count; the others and the total stand", () => {
  const { rows, total } = attentionRows([{ id: "zenmoney", data: { status: "error", message: "Нет доступа" } }, { id: "transfers", data: ready(2) }]);
  assert.deepEqual(rows.map(row => [row.id, row.count, row.failed, row.detail]),
    [["zenmoney", null, true, "Не удалось прочитать: Нет доступа"], ["transfers", 2, false, "Предложены — подтвердить или отклонить"]]);
  assert.equal(total, 2);
});

test("a source still loading gives no row yet and is said once", () => {
  assert.deepEqual(attentionRows([{ id: "zenmoney", data: { status: "loading" } }, { id: "transfers", data: ready(2) }]),
    { rows: [{ id: "transfers", title: "Переводы между своими счетами", detail: "Предложены — подтвердить или отклонить", count: 2, failed: false }], total: 2, loading: true });
});

test("the total in words", () => {
  assert.deepEqual([1, 2, 4, 5, 11, 12, 21, 22, 25, 44, 111].map(tasksText),
    ["1 задача", "2 задачи", "4 задачи", "5 задач", "11 задач", "12 задач", "21 задача", "22 задачи", "25 задач", "44 задачи", "111 задач"]);
});

test("the card: the heading, the total, a button a row that reports its source", () => {
  const seen: string[] = [];
  const tree = elements(h(Attention, { sources: all.slice(0, 3), onOpen: id => seen.push(id) }));
  assert.deepEqual([tree[0].type, tree[0].props["aria-label"]], ["section", "Требует внимания"]);
  assert.deepEqual(tree.filter(node => node.type === "h2").map(node => node.text), ["Требует внимания"]);
  assert.deepEqual(tree.filter(node => node.props.className === "ledger-badge").map(node => node.text), ["35 задач"]);
  const buttons = tree.filter(node => node.type === "button");
  assert.deepEqual(buttons.map(node => node.props["aria-label"]), ["Вопросы ZenMoney: 15", "Переводы между своими счетами: 18", "Очередь радара: 2"]);
  for (const button of buttons) (button.props.onClick as () => void)();
  assert.deepEqual(seen, ["zenmoney", "transfers", "radar"]);
});

test("the card with nothing to do, and while sources load", () => {
  const empty = elements(h(Attention, { sources: [{ id: "zenmoney", data: ready(0) }], onOpen: () => undefined }));
  assert.deepEqual([empty.filter(node => node.type === "button").length, empty.filter(node => node.props.className === "ledger-badge").length], [0, 0]);
  assert.equal(empty.some(node => node.text === "Всё разобрано."), true);
  const loading = elements(h(Attention, { sources: [{ id: "zenmoney", data: { status: "loading" } }], onOpen: () => undefined }));
  assert.deepEqual(loading.filter(node => node.props.role === "status").map(node => node.text), ["Загрузка…"]);
  assert.equal(loading.some(node => node.text === "Всё разобрано."), false);
});
