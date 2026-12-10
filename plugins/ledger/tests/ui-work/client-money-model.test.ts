// «Клиенты»: what a client was invoiced in the month, the figures of its card and the invoices of its table.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InvoiceView } from "../../src/core/invoices/model.ts";
import { invoiceRows } from "../../src/ui/overview/invoices-model.ts";
import { clientInvoices, invoicedByClient, invoicedText, moneyFigures } from "../../src/ui/work/client-money-model.ts";

const nb = " ";
const invoice = (id: string, clientId: string, issuedOn: string, totalMinor: string, extra: Partial<InvoiceView> = {}): InvoiceView => ({
  id, source: "manual", clientId, contractId: clientId, number: id, year: 2026, issuedOn, dated: "issued", period: null, currency: "EUR",
  totalMinor, state: "issued", voided: null, reference: `S/2026/${id}`, ...extra } as InvoiceView);
const rectified = { rectifications: [{ id: "r", reference: "S/2026/R/1", on: "2026-12-09", reason: "Скидка", amountMinor: "-30000", lines: [] }] };
const list = [
  invoice("1", "north", "2026-12-08", "780000"),
  invoice("2", "north", "2026-12-01", "230000", rectified),
  invoice("3", "north", "2026-11-30", "550000"),
  invoice("4", "north", "2026-12-09", "100000", { state: "draft", reference: undefined, number: "" }),
  invoice("5", "north", "2026-12-02", "990000", { state: "void", voided: { id: "v", on: "2026-12-03", reason: "Ошибка" } }),
  invoice("6", "orion", "2026-12-05", "15000000", { currency: "RUB" }),
  invoice("7", "orion", "2026-12-06", "120000"),
  invoice("8", "vektor", "2026-10-01", "100000"),
];

test("the month's invoices by client: no draft, no voided one, the rectifying invoices taken off, currencies apart", () => {
  const sums = invoicedByClient(list, "2026-12");
  assert.deepEqual([...sums], [
    ["north", [{ currency: "EUR", minor: "980000" }]],
    ["orion", [{ currency: "EUR", minor: "120000" }, { currency: "RUB", minor: "15000000" }]],
  ]);
  assert.equal(invoicedText(sums.get("north")), `9${nb}800,00${nb}€`);
  assert.equal(invoicedText(sums.get("orion")), `1${nb}200,00${nb}€ · 150${nb}000,00${nb}₽`);
  assert.equal(invoicedText(sums.get("vektor")), "—");
});

test("the client's latest invoices, drafts too: by day, then by number, newest first", () => {
  assert.deepEqual(clientInvoices(list, "north").map(row => row.id), ["4", "1", "5", "2", "3"]);
  assert.deepEqual(clientInvoices(list, "north", 2).map(row => row.id), ["4", "1"]);
  assert.deepEqual(clientInvoices(list, "nobody"), []);
});

test("a draft in the table reads «Черновик» for its number and its state", () => {
  const [row] = invoiceRows([{ invoice: list[3]!, restMinor: null }], new Map([["north", "Northstar Labs"]]));
  assert.deepEqual([row!.reference, row!.state.text, row!.state.tone, row!.sum], ["Черновик", "Черновик", "neutral", `1${nb}000,00${nb}€`]);
});

test("the card's figures: invoiced and received in the month, a currency each; nothing says so", () => {
  assert.deepEqual(moneyFigures("2026-12", [{ currency: "EUR", minor: "980000" }], [{ currency: "EUR", minor: "550000" }]), [
    { id: "invoiced:EUR", label: "Выставлено в декабре", value: `9${nb}800,00${nb}€` },
    { id: "received:EUR", label: "Получено в декабре", value: `5${nb}500,00${nb}€` },
  ]);
  assert.deepEqual(moneyFigures("2026-12", [{ currency: "EUR", minor: "120000" }, { currency: "RUB", minor: "15000000" }], []), [
    { id: "invoiced:EUR", label: "Выставлено в декабре · EUR", value: `1${nb}200,00${nb}€` },
    { id: "invoiced:RUB", label: "Выставлено в декабре · RUB", value: `150${nb}000,00${nb}₽` },
    { id: "received", label: "Получено в декабре", value: "—", note: "Оплат в декабре не было" },
  ]);
  assert.deepEqual(moneyFigures("2026-01", [], []), [
    { id: "invoiced", label: "Выставлено в январе", value: "—", note: "Счетов в январе не выставлено" },
    { id: "received", label: "Получено в январе", value: "—", note: "Оплат в январе не было" },
  ]);
});
