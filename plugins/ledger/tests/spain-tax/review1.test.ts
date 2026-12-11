import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashOperation } from "../../src/core/cashflow/tax.ts";
import { invoiceId } from "../../src/core/spain-tax/invoices.ts";
import { matchDebits } from "../../src/core/spain-tax/purchases.ts";
import { envelopeVat, vatQuarter, type VatDebit, type VatExpense, type VatSale } from "../../src/core/spain-tax/quarter.ts";
import { reconcileYear } from "../../src/core/spain-tax/reconcile.ts";
import { vatDebitReason } from "../../src/core/spain-tax/scope.ts";

const filed3T = [{ year: 2026, quarter: 3, resultMinor: "0", pendingMinor: "0" }];
const base = { year: 2026, quarter: 4, sales: [] as VatSale[], expenses: [] as VatExpense[], debits: [] as VatDebit[],
  decisions: new Map(), invoices: new Map(), filed: filed3T };
const box = (view: ReturnType<typeof vatQuarter>, code: string) => view.boxes.find(row => row.box === code)?.minor ?? null;

test("B: клиент ЕС B2B без страны — страна из префикса номера НДС (EL → GR); без страны — 349 неполная, квартал неполный", () => {
  const sale = (id: string, taxId: string): VatSale => ({ id, number: id, date: "2026-11-30", currency: "EUR", minor: "200000",
    client: { id: `c-${id}`, name: `Cliente ${id}`, taxId, taxKind: "eu_business" } });
  const view = vatQuarter({ ...base, sales: [sale("1", "DE123456789"), sale("2", "EL123456789")] });
  assert.deepEqual(view.form349.rows.map(row => [row.key, row.country, row.vatNumber]), [["S", "DE", "DE123456789"], ["S", "GR", "EL123456789"]]);
  assert.equal(view.complete, true);
  const unknown = vatQuarter({ ...base, sales: [sale("3", "123456789")] });
  assert.deepEqual([unknown.complete, unknown.form349.needed, unknown.issues, unknown.form349.notes], [false, true,
    ["Контрагенты ЕС без страны для 349: 1."], ["Нет страны у «Cliente 3»: укажите её в «Клиентах» — без неё строка 349 не собирается."]]);
});

test("C: неподтверждённая подсказка счёта — конверт без суммы, только сколько не классифицировано", () => {
  const hinted: VatExpense = { projectId: "p", expenseId: "e1", supplier: "Asesoría Síntesis S.L.", basis: "Factura",
    vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" }, date: "2026-11-05", currency: "EUR", minor: "12100", category: "accountant", debit: null };
  const view = vatQuarter({ ...base, expenses: [hinted], decisions: new Map([["synthcloud", { key: "synthcloud", place: "unknown", country: null, vatNumber: null }]]),
    debits: [{ account: "a", id: "d1", date: "2026-11-06", minor: "-2000", currency: "EUR", description: "SYNTHCLOUD INC", reason: "business" }] });
  assert.deepEqual(envelopeVat(view), { minor: null, label: "IVA: не классифицировано — 1 поставщик, 1 счёт" });
  assert.deepEqual(envelopeVat({ ...view, unclassified: 0, rows: view.rows.filter(row => row.basis === "invoice_hint") }),
    { minor: null, label: "IVA: не классифицировано — 1 счёт" });
});

test("D: счёт в валюте — база по курсу банка с пометкой ст. 79.Once, причина в проблемах квартала", () => {
  const usd: VatExpense = { projectId: "p", expenseId: "e1", supplier: "SYNTHMIND IRELAND LTD", basis: "Factura", vat: null,
    date: "2026-11-01", currency: "USD", minor: "11000", category: "ai_subscription", debit: { account: "a", id: "d1", minor: "10000", currency: "EUR" } };
  const view = vatQuarter({ ...base, expenses: [usd], invoices: new Map([[invoiceId(usd), { projectId: "p", expenseId: "e1", regime: "eu_reverse",
    supplierName: "Synthmind Ireland Ltd", country: "IE", vatNumber: "IE9999999X", reference: "SM-11" }]]) });
  assert.deepEqual(view.rows.map(row => [row.baseMinor, row.outputMinor, row.note]), [["10000", "2100",
    "База в EUR по курсу банка из списания, не по курсу продажи Banco de España на дату devengo (ст. 79.Once LIVA) — ждёт бухгалтера."]]);
  assert.deepEqual(view.issues, ["База в валюте по курсу банка, не официальному (ст. 79.Once LIVA): 1 — ждёт бухгалтера."]);
});

test("E: неизвестный перенос делает квартал неполным; до начала деятельности переноса нет", () => {
  const unknown = vatQuarter({ ...base, filed: [] });
  assert.deepEqual([unknown.complete, unknown.issues], [false, ["Перенос из прошлого квартала неизвестен: внесите результат поданной 303."]]);
  const start = vatQuarter({ ...base, quarter: 2, filed: [], activityFrom: "2026-06-02" });
  assert.deepEqual([start.complete, start.carry], [true, { inMinor: "0", note: "До начала деятельности (02.06.2026) переноса нет." }]);
});

test("F: сверка — кварталы до начала деятельности и текущий до срока подачи не «не поданы»", () => {
  const quarters = [1, 2, 3, 4].map(quarter => vatQuarter({ ...base, quarter, filed: [], activityFrom: "2026-06-02" }));
  const view = reconcileYear({ year: 2026, quarters: [1, 2, 3, 4], vat: quarters, today: "2026-12-04", activityFrom: "2026-06-02",
    irpf: [1, 2, 3, 4].map(quarter => ({ quarter, estimateMinor: "0" })), filed: [] });
  assert.deepEqual(view.rows.filter(row => row.model === "303").map(row => [row.quarter, row.filedSource]), [
    [1, "До начала деятельности (02.06.2026)"], [2, "Не подана: в архиве AEAT нет декларации"],
    [3, "Не подана: в архиве AEAT нет декларации"], [4, "Срок подачи 01.02.2027"],
  ]);
});

test("G: возврат поставщика уменьшает базу и вычет своего квартала; возмещаемая клиентом подписка — как обычный расход, ждёт бухгалтера", () => {
  const view = vatQuarter({ ...base, decisions: new Map([["synthcloud", { key: "synthcloud", place: "non_eu", country: "US", vatNumber: null }]]),
    debits: [
      { account: "a", id: "d1", date: "2026-10-05", minor: "-20000", currency: "EUR", description: "SYNTHCLOUD INC", reason: "business", reimbursed: true },
      { account: "a", id: "r1", date: "2026-10-20", minor: "5000", currency: "EUR", description: "SYNTHCLOUD INC refund", reason: "business" },
    ] });
  assert.deepEqual(view.rows.map(row => [row.id, row.baseMinor, row.outputMinor, row.deductibleMinor]),
    [["d1", "20000", "4200", "4200"], ["r1", "-5000", "-1050", "-1050"]]);
  assert.deepEqual(["12", "13", "28", "29", "46"].map(code => box(view, code)), ["15000", "3150", "15000", "3150", "0"]);
  assert.equal(view.rows[0].note, "Счёта поставщика нет: право на вычет — вопрос бухгалтеру (ст. 97 LIVA; C-90/02 Bockemühl, C-95/07 Ecotrade). Ledger считает как раньше. Возмещает клиент: IVA учтён как обычный расход по счёту на владельца — ждёт бухгалтера.");
  assert.deepEqual(view.issues, ["Без счёта, по классификации поставщика: 2 — право на вычет без счёта — вопрос бухгалтеру.", "Возмещаемые клиентом расходы: 1 — IVA как обычный расход, ждёт бухгалтера."]);
});

const operation = (extra: Partial<CashOperation>): CashOperation => ({ account: "acc", id: "o", date: "2026-11-05", minor: "5000", currency: "EUR",
  description: "SYNTHCLOUD INC refund", accountTitle: "BBVA", region: "ES", sphere: "business", category: "income-refunds", source: "owner",
  invoice: null, expense: null, subscription: null, ...extra });

test("G: возврат в IVA — поступление «Возвраты», размеченное как autónomo; оплата клиента и прочие поступления — нет", () => {
  assert.equal(vatDebitReason(operation({}), undefined), "business");
  assert.equal(vatDebitReason(operation({ category: "income-clients" }), undefined), null);
  assert.equal(vatDebitReason(operation({ invoice: { archive: "a" } }), undefined), null);
  assert.equal(vatDebitReason(operation({ source: "default" }), undefined), null);
});

test("A: счёт в EUR, оплаченный с USD-счёта, — по сумме счёта и его дате; списание в USD не нужно", () => {
  const invoice: VatExpense = { projectId: "p", expenseId: "e1", supplier: "Asesoría Síntesis S.L.", basis: "Factura",
    vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" }, date: "2026-09-29", currency: "EUR", minor: "12100", category: "accountant", debit: null };
  const { expenses, debits } = matchDebits([invoice],
    [{ account: "usd", id: "u1", date: "2026-10-02", minor: "-14000", currency: "USD", description: "Asesoría Síntesis S.L.", reason: "business" }]);
  const q3 = vatQuarter({ ...base, quarter: 3, filed: [{ year: 2026, quarter: 2, resultMinor: "0", pendingMinor: "0" }], expenses, debits: [],
    invoices: new Map([[invoiceId(invoice), { projectId: "p", expenseId: "e1", regime: "es_vat", supplierName: "Asesoría Síntesis S.L.", country: "ES",
      vatNumber: null, reference: "F-09" }]]) });
  assert.deepEqual(q3.rows.map(row => [row.date, row.treatment, row.deductibleMinor]), [["2026-09-29", "es_vat", "2100"]]);
  assert.equal(q3.complete, true);
  assert.equal(debits.length, 1);
});
