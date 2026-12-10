// «Обзор» B: «Счета и поступления» — what came this month, what is expected and the latest invoices with their states.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import type { InvoiceView } from "../../src/core/invoices/model.ts";
import { InvoicesCard } from "../../src/ui/overview/invoices-card.ts";
import { invoiceRows, latestInvoices, receivedLine, receivedOf } from "../../src/ui/overview/invoices-model.ts";
import { elements } from "../ui-kit/tree.ts";

const nb = " ";
const invoice = (id: string, issuedOn: string, totalMinor: string, extra: Partial<InvoiceView> = {}): InvoiceView => ({
  id, source: "manual", clientId: "acme", contractId: "acme", number: id, year: 2026, issuedOn, dated: "issued", period: null, currency: "EUR",
  totalMinor, state: "issued", voided: null, reference: `ACME/2026/${id}`, ...extra } as InvoiceView);
const clients = new Map([["acme", "Synthetic Corp"], ["devco", "Synthetic Devices LLC"]]);

test("the state of an invoice by what is left to pay", () => {
  const rows = invoiceRows([
    { invoice: invoice("5", "2026-12-08", "780000"), restMinor: "780000" },
    { invoice: invoice("4", "2026-12-05", "230000"), restMinor: "100000" },
    { invoice: invoice("3", "2026-11-28", "550000"), restMinor: "0" },
    { invoice: invoice("2", "2026-11-20", "100000", { state: "void", voided: { id: "v", on: "2026-11-21", reason: "Ошибка" } }), restMinor: "0" },
    { invoice: invoice("1", "2026-11-10", "300000", { clientId: "devco", currency: "USD", reference: undefined }), restMinor: null },
  ], clients);
  assert.deepEqual(rows.map(row => [row.title, row.reference, row.day, row.state.text, row.state.tone, row.sum]), [
    ["Synthetic Corp", "ACME/2026/5", "08.12.2026", "Ждёт оплаты", "warning", `7${nb}800,00${nb}€`],
    ["Synthetic Corp", "ACME/2026/4", "05.12.2026", "Оплачен частично", "warning", `2${nb}300,00${nb}€`],
    ["Synthetic Corp", "ACME/2026/3", "28.11.2026", "Оплачен", "success", `5${nb}500,00${nb}€`],
    ["Synthetic Corp", "ACME/2026/2", "20.11.2026", "Аннулирован", "neutral", `1${nb}000,00${nb}€`],
    ["Synthetic Devices LLC", "№ 1", "10.11.2026", "нет данных об оплате", "neutral", `3${nb}000,00${nb}$`],
  ]);
  // A client the registry does not name keeps the invoice visible.
  assert.equal(invoiceRows([{ invoice: invoice("9", "2026-12-01", "100", { clientId: null }), restMinor: "100" }], clients)[0].title, "Клиент не указан");
});

test("the latest three that are not drafts: by day, then by number", () => {
  const list = [invoice("1", "2026-11-10", "1"), invoice("7", "2026-12-08", "1", { state: "draft" }), invoice("2", "2026-12-01", "1"),
    invoice("10", "2026-12-05", "1"), invoice("9", "2026-12-05", "1"), invoice("3", "2026-10-01", "1")];
  assert.deepEqual(latestInvoices(list).map(row => row.id), ["10", "9", "2"]);
  assert.deepEqual(latestInvoices(list, 5).map(row => row.id), ["10", "9", "2", "1", "3"]);
});

test("«Получено» is euros; another currency stands beside, never added", () => {
  assert.deepEqual(receivedLine([{ currency: "EUR", minor: "550000" }, { currency: "RUB", minor: "12000000" }, { currency: "EUR", minor: "200000" },
    { currency: "USD", minor: "0" }], "2026-12"), { label: "Получено в декабре", value: `7${nb}500,00${nb}€`, other: `и 120${nb}000,00${nb}₽` });
  assert.deepEqual(receivedLine([], "2026-01"), { label: "Получено в январе", value: `0,00${nb}€`, other: "" });
});

test("the card: two figures, the invoices as a table, the way to all of them", () => {
  let opened = 0;
  const rows = invoiceRows([{ invoice: invoice("5", "2026-12-08", "780000"), restMinor: "780000" }], clients);
  const tree = elements(h(InvoicesCard, { data: { status: "ready", value: { rows, received: receivedLine([{ currency: "EUR", minor: "550000" }], "2026-12"),
    expected: `7${nb}800,00${nb}€` } }, onAll: () => { opened++; } }));
  assert.deepEqual([tree[0].type, tree[0].props["aria-label"]], ["section", "Счета и поступления"]);
  assert.deepEqual(tree.filter(node => node.type === "dt").map(node => node.text), ["Получено в декабре", "Ожидается"]);
  assert.deepEqual(tree.filter(node => node.type === "dd").map(node => node.text), [`5${nb}500,00${nb}€`, `7${nb}800,00${nb}€`]);
  assert.deepEqual(tree.filter(node => node.type === "caption").map(node => node.text), ["Последние счета"]);
  assert.deepEqual(tree.filter(node => node.type === "th" && node.props.scope === "col").map(node => node.text), ["Клиент / счёт", "Дата", "Состояние", "Сумма"]);
  // The state is a tag inside its cell.
  assert.deepEqual(tree.filter(node => node.type === "td").map(node => node.text), ["08.12.2026", "", `7${nb}800,00${nb}€`]);
  assert.deepEqual(tree.filter(node => node.props.className === "ledger-badge").map(node => [node.text, node.props["data-tone"]]), [["Ждёт оплаты", "warning"]]);
  assert.deepEqual(tree.filter(node => node.type === "th" && node.props.scope === "row").length, 1);
  (tree.find(node => node.type === "button" && node.text === "Все счета")?.props.onClick as () => void)();
  assert.equal(opened, 1);
});

test("the card without invoices, loading and failed", () => {
  const card = (data: Parameters<typeof InvoicesCard>[0]["data"]) => elements(h(InvoicesCard, { data, onAll: () => undefined }));
  const empty = card({ status: "ready", value: { rows: [], received: receivedLine([], "2026-12"), expected: `0,00${nb}€` } });
  assert.deepEqual([empty.filter(node => node.type === "table").length, empty.some(node => node.text === "Счетов пока нет.")], [0, true]);
  assert.deepEqual(card({ status: "loading" }).filter(node => node.props.role === "status").map(node => node.text), ["Загрузка счетов…"]);
  assert.deepEqual(card({ status: "error", message: "Нет доступа" }).filter(node => node.props.role === "alert").map(node => node.text), ["Нет доступа"]);
});

// Review of stage B, finding 1: «Получено» is the money that came — payments and advances; the bank's fee covers a part
// of an invoice but never came, an advance set off later is not new money, a reversed payment takes itself back.
test("what came: payments and advances, without the bank's fee, a set-off or a reversed payment", () => {
  const move = (kind: string, minor: string, currency = "EUR") => ({ kind, minor, currency });
  // 100,00 € invoiced; the client paid, the bank kept 2,00 €: 98,00 € came. Then 500,00 € in advance.
  assert.deepEqual(receivedOf([move("invoice", "10000"), move("payment", "-9800"), move("fee", "-200"), move("advance", "-50000")]),
    [{ currency: "EUR", minor: "59800" }]);
  assert.deepEqual(receivedOf([move("payment", "-10000"), move("payment", "10000"), move("offset", "-3000"), move("rectification", "-2000"), move("void", "-10000")]),
    [{ currency: "EUR", minor: "0" }]);
  assert.deepEqual(receivedOf([move("payment", "-10000"), move("payment", "-370000", "USD")]), [{ currency: "EUR", minor: "10000" }, { currency: "USD", minor: "370000" }]);
});

// Finding 2: a rectifying invoice lowers what is to pay without a payment — the rest below the first total is not «оплачен частично».
test("a part rectified is not a part paid", () => {
  const rectified = invoice("6", "2026-12-01", "100000", { rectifications: [{ id: "r", reference: "ACME/2026/R/1", on: "2026-12-02", reason: "Скидка", amountMinor: "-30000", lines: [] }] });
  const state = (restMinor: string) => invoiceRows([{ invoice: rectified, restMinor }], clients)[0].state.text;
  assert.deepEqual([state("70000"), state("50000"), state("0")], ["Ждёт оплаты", "Оплачен частично", "Оплачен"]);
});
