import assert from "node:assert/strict";
import { test } from "node:test";
import { vatQuarter, type VatDebit, type VatExpense, type VatSale } from "../../src/core/spain-tax/quarter.ts";
import type { SupplierDecision } from "../../src/core/spain-tax/suppliers.ts";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";

const debit = (id: string, description: string, minor: string, extra: Partial<VatDebit> = {}): VatDebit =>
  ({ account: "acc-es", id, date: "2026-11-10", minor, currency: "EUR", description, reason: "subscription", ...extra });
const sale = (id: string, client: VatSale["client"], minor: string, extra: Partial<VatSale> = {}): VatSale =>
  ({ id, number: id, date: "2026-11-30", client, currency: "EUR", minor, ...extra });
const decisions = (...rows: SupplierDecision[]) => new Map(rows.map(row => [row.key, row]));
const invoices = (...rows: InvoiceDecision[]) => new Map(rows.map(row => [invoiceId(row), row]));
const box = (result: ReturnType<typeof vatQuarter>, code: string) => result.boxes.find(row => row.box === code)?.minor ?? null;
/** The III quarter filed with 0: the IV quarter's carry is known. */
const q4 = { year: 2026, quarter: 4, filed: [{ year: 2026, quarter: 3, resultMinor: "0", pendingMinor: "0" }], invoices: new Map(), expenses: [] as VatExpense[] };

test("клиент третьей страны 5 000 € — no sujeta (casilla 120), IVA 0, 349 не нужна", () => {
  const result = vatQuarter({ ...q4, debits: [], decisions: new Map(),
    sales: [sale("7", { id: "itq", name: "Synthetic Inc.", country: "US", taxKind: "non_eu_business" }, "500000")] });
  assert.deepEqual(result.rows.map(row => [row.treatment, row.baseMinor, row.outputMinor, row.boxes]),
    [["non_eu", "500000", "0", ["120"]]]);
  assert.deepEqual([box(result, "120"), box(result, "27"), box(result, "71")], ["500000", "0", "0"]);
  assert.deepEqual(result.form349, { needed: false, rows: [], notes: ["Контрагентов из ЕС в квартале нет: 349 не нужна."] });
  assert.equal(result.complete, true);
  assert.equal(result.review, "needs_review");
});

test("клиент ЕС B2B с номером НДС 2 000 € — casilla 59, 349 clave S, IVA 0", () => {
  const result = vatQuarter({ ...q4, debits: [], decisions: new Map(),
    sales: [sale("8", { id: "de", name: "Synthetic GmbH", country: "DE", taxId: "DE123456789", taxKind: "eu_business" }, "200000")] });
  assert.deepEqual(result.rows.map(row => [row.treatment, row.outputMinor, row.boxes]), [["eu_b2b", "0", ["59"]]]);
  assert.equal(box(result, "59"), "200000");
  assert.deepEqual(result.form349.rows, [{ key: "S", country: "DE", vatNumber: "DE123456789", name: "Synthetic GmbH", baseMinor: "200000" }]);
  assert.equal(result.form349.needed, true);
  assert.equal(box(result, "71"), "0");
});

// Without the supplier's invoice the reverse charge is due and the deduction is not claimed (art. 97 LIVA; tax audit 2026-12-05 № 4).
test("подписка поставщика третьей страны 200 € без счёта — ISP: начислено 42,00 (12/13), вычет не заявляется, итог 42,00", () => {
  const result = vatQuarter({ ...q4, sales: [], debits: [debit("s1", "SYNTHCLOUD INC · Tarjeta •• 1111", "-20000")],
    decisions: decisions({ key: "synthcloud", place: "non_eu", country: "US", vatNumber: null }) });
  assert.deepEqual(result.rows.map(row => [row.treatment, row.baseMinor, row.outputMinor, row.deductibleMinor, row.boxes]),
    [["isp", "20000", "4200", "0", ["12", "13"]]]);
  assert.deepEqual(["12", "13", "27", "28", "29", "45", "46", "71"].map(code => box(result, code)),
    ["20000", "4200", "4200", "0", "0", "0", "4200", "4200"]);
  assert.equal(result.form349.needed, false);
  assert.deepEqual([result.rows[0].basis, result.complete, result.issues], ["supplier", false, ["Без счёта, по классификации поставщика: 1."]]);
});

test("поставщик ЕС 100 € без счёта — adquisición intracomunitaria: 21,00 начислено (10/11), вычет не заявляется, 349 clave I", () => {
  const result = vatQuarter({ ...q4, sales: [], debits: [debit("e1", "SYNTHSOFT LTD", "-10000")],
    decisions: decisions({ key: "synthsoft", place: "eu", country: "IE", vatNumber: "IE1234567X" }) });
  assert.deepEqual(["10", "11", "36", "37", "27", "45", "46"].map(code => box(result, code)),
    ["10000", "2100", "0", "0", "2100", "0", "2100"]);
  assert.deepEqual(result.form349.rows, [{ key: "I", country: "IE", vatNumber: "IE1234567X", name: "SYNTHSOFT LTD", baseMinor: "10000" }]);
});

test("испанский расход 121 € с IVA 100/21 (счёт подтверждён) — к вычету 21,00; без выделенного IVA — не вычитается", () => {
  const ledger = (expenseId: string, supplier: string, vat: VatExpense["vat"]): VatExpense => ({ projectId: "p", expenseId, supplier,
    basis: "Factura", vat, date: "2026-11-10", currency: "EUR", minor: "12100", category: "accountant", debit: null });
  const withVat = ledger("e1", "Asesoría Síntesis S.L.", { baseMinor: "10000", rate: "21", vatMinor: "2100" });
  const without = ledger("e2", "Papelería Síntesis", null);
  const result = vatQuarter({ ...q4, sales: [], debits: [], expenses: [withVat, without], decisions: new Map(), invoices: invoices(
    { projectId: "p", expenseId: "e1", regime: "es_vat", supplierName: "Asesoría Síntesis S.L.", country: "ES", vatNumber: null, reference: "F-2026-11" },
    { projectId: "p", expenseId: "e2", regime: "no_invoice", supplierName: "Papelería Síntesis", country: "ES", vatNumber: null, reference: "Ticket 18" }) });
  assert.deepEqual(result.rows.map(row => [row.id, row.treatment, row.basis, row.baseMinor, row.deductibleMinor, row.boxes, row.note]), [
    ["e1", "es_vat", "invoice", "10000", "2100", ["28", "29"], null],
    ["e2", "no_invoice", "invoice", "12100", "0", [], "Нет фактуры с IVA: не вычитается."],
  ]);
  assert.deepEqual(["28", "29", "45", "46", "71"].map(code => box(result, code)), ["10000", "2100", "2100", "-2100", "-2100"]);
  assert.equal(result.complete, true);
});

test("неклассифицированный поставщик — квартал неполный, считается сколько; «не знаю» тоже неполный", () => {
  const result = vatQuarter({ ...q4, sales: [], decisions: decisions({ key: "mystery", place: "unknown", country: null, vatNumber: null }),
    debits: [debit("u1", "SYNTHCLOUD INC", "-20000"), debit("u2", "SYNTHCLOUD INC", "-20000"), debit("u3", "MYSTERY SERVICE", "-5000")] });
  assert.equal(result.complete, false);
  assert.equal(result.unclassified, 2);
  assert.deepEqual(result.rows.map(row => row.treatment), ["unclassified", "unclassified", "unclassified"]);
  assert.deepEqual(result.issues, ["Не классифицированы поставщики: 2."]);
});

test("перенос a compensar: поданная 303 3T −14,11 → 4T: 110 = 14,11, 78 = 14,11, 71 = 6,89", () => {
  const result = vatQuarter({ ...q4, debits: [], decisions: new Map(),
    sales: [sale("9", { id: "es", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" }, "10000")],
    filed: [{ year: 2026, quarter: 3, resultMinor: "-1411", pendingMinor: "0" }] });
  assert.deepEqual(["07", "09", "27", "46", "64", "66", "110", "78", "87", "69", "71"].map(code => box(result, code)),
    ["10000", "2100", "2100", "2100", "2100", "2100", "1411", "1411", "0", "689", "689"]);
  assert.equal(result.carry.note, "Из поданной 303 за III квартал 2026: −14,11 € a compensar.");
});

test("перенос больше результата: остаток уходит в 87; отрицательный итог не применяет перенос", () => {
  const result = vatQuarter({ ...q4, debits: [], decisions: new Map(),
    sales: [sale("9", { id: "es", name: "Cliente", country: "ES" }, "1000")],
    filed: [{ year: 2026, quarter: 3, resultMinor: "-1411", pendingMinor: "500" }] });
  assert.deepEqual(["66", "110", "78", "87", "71"].map(code => box(result, code)), ["210", "1911", "210", "1701", "0"]);
  const none = vatQuarter({ ...q4, quarter: 1, debits: [], sales: [], decisions: new Map() });
  assert.equal(none.carry.note, "Перенос неизвестен: результат поданной 303 за IV квартал 2025 не внесён.");
  assert.equal(box(none, "110"), "0");
});

test("операции вне квартала и валютные: вне квартала не видны, валютное делает квартал неполным", () => {
  const result = vatQuarter({ ...q4, sales: [], decisions: decisions({ key: "synthcloud", place: "non_eu", country: "US", vatNumber: null }),
    debits: [debit("old", "SYNTHCLOUD INC", "-20000", { date: "2026-09-30" }), debit("usd", "SYNTHCLOUD INC", "-2000", { currency: "USD" })] });
  assert.deepEqual(result.rows.map(row => [row.id, row.treatment]), [["usd", "foreign_currency"]]);
  assert.equal(result.complete, false);
  assert.deepEqual(result.issues, ["Списания не в EUR без суммы в EUR: 1."]);
});

test("строка конверта: 1/5 поставщиков не классифицированы, полный квартал — к уплате не ниже нуля", async () => {
  const { envelopeVat } = await import("../../src/core/spain-tax/quarter.ts");
  const base = vatQuarter({ ...q4, sales: [], debits: [], decisions: new Map() });
  assert.deepEqual(envelopeVat({ ...base, complete: false, unclassified: 1 }), { minor: null, label: "IVA: 1 поставщик не классифицирован" });
  assert.deepEqual(envelopeVat({ ...base, complete: false, unclassified: 5 }), { minor: null, label: "IVA: 5 поставщиков не классифицированы" });
  assert.deepEqual(envelopeVat({ ...base, resultMinor: "689" }), { minor: "689", label: "IVA 303 · IV квартал" });
  assert.deepEqual(envelopeVat({ ...base, resultMinor: "-1411" }), { minor: "0", label: "IVA 303 · IV квартал" });
});
