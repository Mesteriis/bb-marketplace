import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashOperation } from "../../src/core/cashflow/tax.ts";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";
import { matchDebits } from "../../src/core/spain-tax/purchases.ts";
import { vatQuarter, type VatDebit, type VatExpense } from "../../src/core/spain-tax/quarter.ts";
import { vatDebitReason } from "../../src/core/spain-tax/scope.ts";

const expense = (expenseId: string, supplier: string, date: string, minor: string, extra: Partial<VatExpense> = {}): VatExpense =>
  ({ projectId: "p", expenseId, supplier, basis: "Factura", vat: null, date, currency: "EUR", minor, category: "other", debit: null, ...extra });
const debit = (id: string, description: string, date: string, minor: string): VatDebit =>
  ({ account: "acc", id, date, minor, currency: "EUR", description, reason: "business" });
const decided = (row: VatExpense, regime: InvoiceDecision["regime"], country: string | null, vatNumber: string | null = null): InvoiceDecision =>
  ({ projectId: row.projectId, expenseId: row.expenseId, regime, supplierName: row.supplier, country, vatNumber, reference: `F-${row.expenseId}` });

test("расход со счётом входит в квартал по дате счёта, без связи со списанием", () => {
  const invoice = expense("e1", "Asesoría Síntesis S.L.", "2026-09-30", "12100", { vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } });
  const q3 = vatQuarter({ year: 2026, quarter: 3, sales: [], expenses: [invoice], debits: [], decisions: new Map(),
    invoices: new Map([[invoiceId(invoice), decided(invoice, "es_vat", "ES")]]), filed: [{ year: 2026, quarter: 2, resultMinor: "0", pendingMinor: "0" }] });
  assert.deepEqual(q3.rows.map(row => [row.id, row.date, row.treatment, row.deductibleMinor, row.account]),
    [["e1", "2026-09-30", "es_vat", "2100", null]]);
  assert.equal(q3.complete, true);
});

test("списание банка по счёту второй раз не входит: связь linkSpent, или та же сумма ±5 дней и тот же поставщик", () => {
  const linked = expense("e1", "SYNTHMIND IRELAND LTD", "2026-11-01", "10000", { debit: { account: "acc", id: "d1", minor: "10000", currency: "EUR" } });
  const matched = expense("e2", "Synthcloud Inc", "2026-11-10", "20000");
  const far = expense("e3", "Papelería Síntesis", "2026-11-01", "1500");
  const { expenses, debits } = matchDebits([linked, matched, far], [
    debit("d1", "SYNTHMIND IRELAND LTD", "2026-11-02", "-10000"),
    debit("d2", "SYNTHCLOUD INC · Tarjeta •• 1111", "2026-11-14", "-20000"),
    debit("d3", "PAPELERIA SINTESIS", "2026-11-08", "-1500"),
    debit("d4", "SYNTHCLOUD INC", "2026-11-12", "-19999"),
  ]);
  assert.deepEqual(expenses.map(row => [row.expenseId, row.debit]), [
    ["e1", { account: "acc", id: "d1", minor: "10000", currency: "EUR" }], ["e2", { account: "acc", id: "d2", minor: "20000", currency: "EUR" }], ["e3", null],
  ]);
  assert.deepEqual(debits.map(row => row.id), ["d3", "d4"]);
});

test("счёт в USD: база — только связанное списание в EUR; без связи — «курс неизвестен», чужое списание не берётся", () => {
  const usd = expense("e1", "SYNTHMIND IRELAND LTD", "2026-11-01", "11000", { currency: "USD" });
  const decision = new Map([[invoiceId(usd), decided(usd, "eu_reverse", "IE", "IE9999999X")]]);
  const quarter = (rows: VatExpense[], debits: VatDebit[]) =>
    vatQuarter({ year: 2026, quarter: 4, sales: [], expenses: rows, debits, decisions: new Map(), invoices: decision,
      filed: [{ year: 2026, quarter: 3, resultMinor: "0", pendingMinor: "0" }] });
  const linked = matchDebits([{ ...usd, debit: { account: "acc", id: "d1", minor: "10000", currency: "EUR" } }],
    [debit("d1", "SYNTHMIND IRELAND LTD", "2026-11-03", "-10000")]);
  assert.deepEqual(quarter(linked.expenses, linked.debits).rows.map(row => [row.id, row.treatment, row.baseMinor, row.outputMinor]),
    [["e1", "eu_services", "10000", "2100"]]);
  // An unlinked top-up of the same brand nearby is another purchase, never the invoice's base.
  const alone = matchDebits([usd], [debit("t1", "SYNTHMIND IRELAND LTD API TOPUP", "2026-11-03", "-4500")]);
  const view = quarter(alone.expenses, alone.debits);
  assert.deepEqual(view.rows.map(row => [row.id, row.treatment, row.baseMinor, row.note]), [
    ["e1", "foreign_currency", "11000", "Счёт в USD: курс неизвестен — свяжите его со списанием в EUR («Потрачено»)."],
    ["t1", "unclassified", "4500", "Поставщик не классифицирован: укажите, где он."],
  ]);
  assert.equal(view.complete, false);
});

test("счёт в EUR, связанный со списанием с USD-счёта: списание погашено строкой счёта, квартал полный", () => {
  const invoice = expense("e1", "Asesoría Síntesis S.L.", "2026-11-02", "12100", { vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" },
    debit: { account: "usd", id: "u1", minor: "14000", currency: "USD" } });
  const matched = matchDebits([invoice],
    [{ account: "usd", id: "u1", date: "2026-11-02", minor: "-14000", currency: "USD", description: "Asesoría Síntesis S.L.", reason: "business" }]);
  const view = vatQuarter({ year: 2026, quarter: 4, sales: [], ...matched, decisions: new Map(),
    invoices: new Map([[invoiceId(invoice), decided(invoice, "es_vat", "ES")]]), filed: [{ year: 2026, quarter: 3, resultMinor: "0", pendingMinor: "0" }] });
  assert.deepEqual(view.rows.map(row => [row.id, row.treatment, row.baseMinor, row.deductibleMinor]), [["e1", "es_vat", "10000", "2100"]]);
  assert.equal(view.complete, true);
});

test("подсказка по другому счёту того же поставщика: страна и юр. лицо из счёта, а не из таблицы сервисов", () => {
  const known = expense("e1", "OpenAI Ireland Limited", "2026-10-01", "2000", { vat: { baseMinor: "2000", rate: "0", vatMinor: "0" } });
  const fresh = expense("e2", "OPENAI *CHATGPT SUBSCR", "2026-11-01", "2000", { vat: { baseMinor: "2000", rate: "0", vatMinor: "0" } });
  const view = vatQuarter({ year: 2026, quarter: 4, sales: [], expenses: [known, fresh], debits: [], decisions: new Map(),
    invoices: new Map([[invoiceId(known), decided(known, "eu_reverse", "IE", "IE3668997OH")]]), filed: [] });
  assert.deepEqual(view.rows.filter(row => row.id === "e2").map(row => [row.treatment, row.basis, row.country, row.note]), [[
    "eu_services", "invoice_hint", "IE",
    "Подсказка: IVA 0 % или inversión del sujeto pasivo в счёте, поставщик из IE (по счёту «OpenAI Ireland Limited») — проверьте.",
  ]]);
});

const operation = (extra: Partial<CashOperation>): CashOperation => ({ account: "acc", id: "o", date: "2026-11-05", minor: "-29400", currency: "EUR",
  description: "Synthetic", accountTitle: "BBVA", region: "ES", sphere: "business", category: null, source: "owner", invoice: null, expense: null,
  subscription: null, ...extra });

test("вне IVA: Seguridad Social, налоги, комиссии банка, переводы, «Не учитывать», возвраты; деловое списание — в IVA", () => {
  const cases: [string, Partial<CashOperation>][] = [
    ["квота RETA по категории", { category: "social-security", description: "Cuota mensual" }],
    ["квота RETA по тексту", { description: "Adeudo de cuota de la seguridad social · Ref 12" }],
    ["налоги и сборы", { category: "taxes", description: "Tasa municipal" }],
    ["Pago de impuestos", { description: "Pago de impuestos · Nrc. 0000AAAA1111" }],
    ["комиссия банка", { category: "bank-fees", description: "Comisión mantenimiento" }],
    ["перевод", { sphere: "transfer" }], ["не учитывать", { sphere: "excluded" }],
    ["возврат", { minor: "2000" }], ["личное", { sphere: "personal" }],
  ];
  assert.deepEqual(cases.map(([name, extra]) => [name, vatDebitReason(operation(extra), undefined)]), cases.map(([name]) => [name, null]));
  assert.equal(vatDebitReason(operation({ description: "SYNTHCLOUD INC" }), undefined), "business");
});

test("расход Ledger вида «налог» в IVA не входит", () => {
  const tax = expense("t1", "Agencia Tributaria", "2026-11-01", "50000", { category: "tax" });
  const view = vatQuarter({ year: 2026, quarter: 4, sales: [], expenses: [tax], debits: [], decisions: new Map(), invoices: new Map(), filed: [] });
  assert.deepEqual(view.rows, []);
});
