// Tax audit № 3–4 and the foreign-currency paragraph: input IVA by the day the invoice was received, by the share of business
// use, never by the supplier's regime without an invoice, and in a foreign currency by the rate of the devengo day.
import assert from "node:assert/strict";
import { test } from "node:test";
import { vatQuarter, type VatExpense } from "../../src/core/spain-tax/quarter.ts";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";

const box = (result: ReturnType<typeof vatQuarter>, code: string) => result.boxes.find(row => row.box === code)?.minor ?? null;
const car: VatExpense = { projectId: "_general", expenseId: "car", supplier: "AUTOS SINTESIS SL", basis: "Turismo (sintético)", date: "2026-09-30",
  currency: "EUR", minor: "2420000", category: "equipment", debit: null,
  vat: { baseMinor: "2000000", rate: "21", vatMinor: "420000", receivedOn: "2026-10-12", businessPercent: 50 } };
const decided = (expense: VatExpense, regime: InvoiceDecision["regime"], country: string | null = "ES"): Map<string, InvoiceDecision> =>
  new Map([[invoiceId(expense), { projectId: expense.projectId, expenseId: expense.expenseId, regime, supplierName: expense.supplier, country,
    vatNumber: null, reference: "R-1" }]]);
const quarter = (year: number, q: number, expenses: VatExpense[], invoices: Map<string, InvoiceDecision>, extra: object = {}) =>
  vatQuarter({ year, quarter: q, sales: [], expenses, debits: [], decisions: new Map(), invoices,
    filed: [{ year: 2026, quarter: q - 1 || 4, resultMinor: "0", pendingMinor: "0" }], ...extra });

// Slice A (review 4 of the second queue): the deduction stays in the quarter of the invoice's date, as in 2e388b8d; the date
// of receipt is a fact and a note — Ledger does not count art. 99.Tres–Cuatro LIVA yet.
test("автомобиль: счёт 30.09, получен 12.10, доля 50 % — вычет 2 100 € в III квартале, в IV ничего; заметка о дате получения", () => {
  const invoices = decided(car, "es_vat");
  const q3 = quarter(2026, 3, [car], invoices);
  // The base of box 28 follows the deductible share (29 = 21 % of 28).
  assert.deepEqual([box(q3, "28"), box(q3, "29")], ["1000000", "210000"]);
  assert.equal(box(quarter(2026, 4, [car], invoices), "29"), "0");
  assert.deepEqual(quarter(2026, 4, [car], invoices).rows, []);
  assert.equal(q3.rows[0].note, "Доля делового использования 50 % (ст. 95 LIVA). Дата получения 12.10.2026 отличается от даты счёта: по ст. 99.Tres–Cuatro LIVA вычет возможен с квартала получения и в последующих четырёх годах — Ledger этого пока не считает, ждёт бухгалтера.");
});

test("дата получения совпадает с датой счёта — заметки о дате получения нет", () => {
  const same = { ...car, vat: { ...car.vat!, receivedOn: "2026-09-30" } };
  const q3 = quarter(2026, 3, [same], decided(same, "es_vat"));
  assert.equal(q3.rows[0].note, "Доля делового использования 50 % (ст. 95 LIVA).");
});

test("без даты получения и доли — прежний расчёт по дате счёта с предупреждением «не задано»", () => {
  const plain = { ...car, vat: { baseMinor: "2000000", rate: "21" as const, vatMinor: "420000" } };
  const q3 = quarter(2026, 3, [plain], decided(plain, "es_vat"));
  assert.equal(box(q3, "29"), "420000");
  assert.ok(q3.issues.some(issue => /Дата получения счёта не задана: 1/u.test(issue)));
  assert.ok(q3.issues.some(issue => /Доля делового использования не задана: 1/u.test(issue)));
});

// Review 1 of the second queue, finding 3: the right to deduct a reverse charge without the invoice is disputed (C-90/02
// Bockemühl, C-95/07 Ecotrade): the figure stays as before, the accountant is asked.
test("поставщик ЕС по классификации, есть только списание 100 € — начислено и к вычету 21 €, как раньше; заметка «вопрос бухгалтеру»", () => {
  const result = vatQuarter({ year: 2026, quarter: 4, sales: [], expenses: [], invoices: new Map(),
    debits: [{ account: "acc", id: "d1", date: "2026-11-10", minor: "-10000", currency: "EUR", description: "SYNTHMIND IRELAND LTD", reason: "subscription" }],
    decisions: new Map([["synthmind", { key: "synthmind", place: "eu", country: "IE", vatNumber: "IE9999999X" }]]),
    filed: [{ year: 2026, quarter: 3, resultMinor: "0", pendingMinor: "0" }] });
  assert.deepEqual(result.rows.map(row => [row.basis, row.outputMinor, row.deductibleMinor]), [["supplier", "2100", "2100"]]);
  assert.equal(result.rows[0].note, "Счёта поставщика нет: право на вычет — вопрос бухгалтеру (ст. 97 LIVA; C-90/02 Bockemühl, C-95/07 Ecotrade). Ledger считает как раньше.");
  assert.ok(result.issues.includes("Без счёта, по классификации поставщика: 1 — право на вычет без счёта — вопрос бухгалтеру."));
});

test("услуга из США 100 USD: курс на devengo 0,90 — база 90 €, начислено и к вычету 18,90 € (а не 110 € из списания)", () => {
  const usd: VatExpense = { projectId: "_general", expenseId: "usd", supplier: "SYNTHCLOUD INC", basis: "Cloud", date: "2026-11-05", currency: "USD",
    minor: "10000", category: "other", vat: null, debit: { account: "acc", id: "d2", minor: "11000", currency: "EUR" },
    fx: { rate: "0.9", on: "2026-11-05", source: "Banco de España, tipo vendedor (синтетика)" } };
  const result = quarter(2026, 4, [usd], decided(usd, "foreign_reverse", "US"));
  assert.deepEqual(result.rows.map(row => [row.baseMinor, row.outputMinor, row.deductibleMinor]), [["9000", "1890", "1890"]]);
});
