import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceDecision, invoiceHint, invoiceId, readInvoiceDecision, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";
import { vatQuarter, type VatExpense } from "../../src/core/spain-tax/quarter.ts";

type Expense = VatExpense;
/** A Ledger expense (the supplier's invoice) dated `date`, `minor` EUR cents. */
const debit = (id: string, date: string, minor: string, expense: Expense): VatExpense => ({ ...expense, date, minor: minor.replace("-", "") });
const expense = (expenseId: string, supplier: string, vat: Expense["vat"], basis = "Suscripción"): Expense =>
  ({ projectId: "p", expenseId, supplier, basis, vat, date: "2026-10-01", currency: "EUR", minor: "0", category: "other", debit: null });
const confirmed = (...rows: InvoiceDecision[]) => new Map(rows.map(row => [invoiceId(row), row]));
const quarter = (expenses: VatExpense[], invoices: ReturnType<typeof confirmed>) =>
  vatQuarter({ year: 2026, quarter: 4, sales: [], expenses, debits: [], decisions: new Map(), invoices,
    filed: [{ year: 2026, quarter: 3, resultMinor: "0", pendingMinor: "0" }] });
const box = (result: ReturnType<typeof quarter>, code: string) => result.boxes.find(row => row.box === code)?.minor ?? null;
const decision = (expenseId: string, regime: InvoiceDecision["regime"], country: string | null, vatNumber: string | null = null): InvoiceDecision =>
  ({ projectId: "p", expenseId, regime, supplierName: "Synthetic Supplier", country, vatNumber, reference: `INV-${expenseId}` });

test("режим 1: испанский IVA в счёте маркетплейса (юр. лицо в LU) — к вычету 28/29", () => {
  const result = quarter([debit("d1", "2026-10-05", "-6050", expense("e1", "SYNTHMARKET EU SARL", { baseMinor: "5000", rate: "21", vatMinor: "1050" }))],
    confirmed(decision("e1", "es_vat", "LU")));
  assert.deepEqual(result.rows.map(row => [row.treatment, row.baseMinor, row.outputMinor, row.deductibleMinor, row.boxes]),
    [["es_vat", "5000", "0", "1050", ["28", "29"]]]);
  assert.equal(box(result, "71"), "-1050");
});

test("режим 2: поставщик ЕС, inversión del sujeto pasivo 0 % — 10/11 и 36/37 по 21 %, 349 clave I с номером из счёта", () => {
  const result = quarter([debit("d2", "2026-11-05", "-10000", expense("e2", "SYNTHMIND IRELAND LTD", { baseMinor: "10000", rate: "0", vatMinor: "0" }))],
    confirmed(decision("e2", "eu_reverse", "IE", "IE9999999X")));
  assert.deepEqual(["10", "11", "36", "37", "46"].map(code => box(result, code)), ["10000", "2100", "10000", "2100", "0"]);
  assert.deepEqual(result.form349.rows, [{ key: "I", country: "IE", vatNumber: "IE9999999X", name: "Synthetic Supplier", baseMinor: "10000" }]);
});

test("режим 3: ирландский поставщик начислил испанский IVA 21 % без NIF-IVA — к вычету нельзя, не в 349", () => {
  const result = quarter([debit("d3", "2026-10-05", "-12100", expense("e3", "SYNTHMIND IRELAND LTD", { baseMinor: "10000", rate: "21", vatMinor: "2100" }))],
    confirmed(decision("e3", "eu_charged", "IE")));
  assert.deepEqual(result.rows.map(row => [row.treatment, row.baseMinor, row.outputMinor, row.deductibleMinor, row.boxes, row.note]), [[
    "eu_charged", "12100", "0", "0", [],
    "IVA начислен поставщиком ЕС как частному лицу — к вычету нельзя; попросите исправленный счёт (ст. 94.Tres LIVA).",
  ]]);
  assert.deepEqual(["29", "37", "45", "71"].map(code => box(result, code)), ["0", "0", "0", "0"]);
  assert.equal(result.form349.needed, false);
});

test("режим 4: продавец из Гонконга, ISP 0 % на товар в Испании — 12/13 и 28/29, в 349 не идёт", () => {
  const result = quarter([debit("d4", "2026-12-01", "-3000", expense("e4", "SYNTH TRADING HK", { baseMinor: "3000", rate: "0", vatMinor: "0" }))],
    confirmed(decision("e4", "foreign_reverse", "HK")));
  assert.deepEqual(["12", "13", "28", "29", "46"].map(code => box(result, code)), ["3000", "630", "3000", "630", "0"]);
  assert.equal(result.form349.needed, false);
});

test("режим 5: квитанция без IVA — не вычитается, «нет фактуры»", () => {
  const result = quarter([debit("d5", "2026-10-20", "-1500", expense("e5", "Taxi Síntesis", null))], confirmed(decision("e5", "no_invoice", "ES")));
  assert.deepEqual(result.rows.map(row => [row.treatment, row.deductibleMinor, row.note]), [["no_invoice", "0", "Нет фактуры с IVA: не вычитается."]]);
  assert.equal(result.complete, true);
});

test("один поставщик меняет режим: октябрь — IVA начислен (не вычитается), ноябрь — inversión (10/11, 36/37, 349 I)", () => {
  const result = quarter([
    debit("oct", "2026-10-05", "-12100", expense("e-oct", "SYNTHMIND IRELAND LTD", { baseMinor: "10000", rate: "21", vatMinor: "2100" })),
    debit("nov", "2026-11-05", "-10000", expense("e-nov", "SYNTHMIND IRELAND LTD", { baseMinor: "10000", rate: "0", vatMinor: "0" })),
  ], confirmed(decision("e-oct", "eu_charged", "IE"), decision("e-nov", "eu_reverse", "IE", "IE9999999X")));
  assert.deepEqual(result.rows.map(row => [row.id, row.treatment, row.deductibleMinor]), [["e-oct", "eu_charged", "0"], ["e-nov", "eu_services", "2100"]]);
  assert.deepEqual(["11", "29", "37", "45", "71"].map(code => box(result, code)), ["2100", "0", "2100", "2100", "0"]);
  assert.deepEqual(result.form349.rows.map(row => [row.key, row.baseMinor]), [["I", "10000"]]);
});

test("подсказка из полей расхода — только «проверьте»; без подтверждения квартал неполный", () => {
  assert.deepEqual(invoiceHint(expense("a", "Asesoría Síntesis S.L.", { baseMinor: "10000", rate: "21", vatMinor: "2100" })), {
    regime: "es_vat", country: null,
    reason: "В расходе IVA 21 % — проверьте: если поставщик из ЕС начислил IVA без вашего NIF-IVA, выберите «IVA начислен поставщиком ЕС».",
  });
  assert.deepEqual(invoiceHint(expense("b", "SYNTHMIND IRELAND LTD IE", { baseMinor: "10000", rate: "0", vatMinor: "0" })),
    { regime: "eu_reverse", country: "IE", reason: "IVA 0 % или inversión del sujeto pasivo в счёте, поставщик из IE — проверьте." });
  assert.deepEqual(invoiceHint(expense("c", "SYNTH TRADING", null, "Factura con inversión del sujeto pasivo")),
    { regime: null, country: null, reason: "Inversión del sujeto pasivo в счёте: укажите страну поставщика." });
  assert.deepEqual(invoiceHint(expense("d", "Taxi Síntesis", null)), { regime: "no_invoice", country: null, reason: "В расходе нет выделенного IVA — проверьте счёт." });

  const result = quarter([debit("h", "2026-10-05", "-12100", expense("e-h", "Asesoría Síntesis S.L.", { baseMinor: "10000", rate: "21", vatMinor: "2100" }))], new Map());
  assert.deepEqual(result.rows.map(row => [row.treatment, row.basis, row.deductibleMinor]), [["es_vat", "invoice_hint", "2100"]]);
  assert.deepEqual([result.complete, result.issues.filter(issue => !/не задана: 1/u.test(issue))], [false, ["Режим IVA счёта не подтверждён: 1."]]);
});

test("решение по счёту: ЕС — страна ЕС кроме Испании, номер НДС с её кодом; источник обязателен", () => {
  assert.equal(invoiceDecision.safeParse(decision("x", "eu_reverse", "IE", "IE9999999X")).success, true);
  assert.equal(invoiceDecision.safeParse(decision("x", "eu_charged", "US")).success, false);
  assert.equal(invoiceDecision.safeParse(decision("x", "eu_reverse", "IE", "DE123456789")).success, false);
  assert.equal(invoiceDecision.safeParse({ ...decision("x", "es_vat", "ES"), reference: "" }).success, false);
});

test("режим 4 по смыслу: продавец не установлен в Испании (ст. 84.Uno.2º) — FR с испанским N-номером допустим, ISP 12/13, не в 349", () => {
  assert.equal(invoiceDecision.safeParse(decision("fr", "foreign_reverse", "FR", "ESN0012345A")).success, true);
  assert.equal(invoiceDecision.safeParse(decision("fr", "foreign_reverse", "FR", "FR12345678901")).success, true);
  assert.equal(invoiceDecision.safeParse(decision("fr", "foreign_reverse", "FR", "DE123456789")).success, false);
  assert.equal(invoiceDecision.safeParse(decision("es", "foreign_reverse", "ES")).success, false);
  const result = quarter([debit("fr", "2026-11-03", "-5000", expense("fr", "SYNTHVENTE SAS", { baseMinor: "5000", rate: "0", vatMinor: "0" }))],
    confirmed(decision("fr", "foreign_reverse", "FR", "ESN0012345A")));
  assert.deepEqual(result.rows.map(row => [row.treatment, row.boxes]), [["isp", ["12", "13", "28", "29"]]]);
  assert.deepEqual(["12", "13", "28", "29", "10", "36"].map(code => box(result, code)), ["5000", "1050", "5000", "1050", "0", "0"]);
  assert.deepEqual([result.form349.needed, result.form349.rows], [false, []]);
});

test("старое имя режима 4 (af0c7694) читается как новое", () => {
  const old = { ...decision("hk", "foreign_reverse", "HK"), regime: "non_eu_reverse" };
  assert.equal(invoiceDecision.safeParse(old).success, false);
  assert.deepEqual(readInvoiceDecision(old), decision("hk", "foreign_reverse", "HK"));
  assert.equal(readInvoiceDecision({ ...old, country: "ES" }), null);
});
