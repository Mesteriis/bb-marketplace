import assert from "node:assert/strict";
import { test } from "node:test";
import type { FixedAsset } from "../../src/core/irpf/assets.ts";
import { irpfDeductions, taxDeductions, type DeductionsInput } from "../../src/core/irpf/deductions.ts";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";
import type { VatDebit, VatExpense } from "../../src/core/spain-tax/quarter.ts";

const invoice = (expenseId: string, date: string, minor: string, vat: VatExpense["vat"], extra: Partial<VatExpense> = {}): VatExpense =>
  ({ projectId: "p", expenseId, supplier: "Synthetic Supplier", basis: "Factura", vat, date, currency: "EUR", minor, category: "other", debit: null, ...extra });
const decision = (expenseId: string, regime: InvoiceDecision["regime"], country: string | null): InvoiceDecision =>
  ({ projectId: "p", expenseId, regime, supplierName: "Synthetic Supplier", country, vatNumber: null, reference: `F-${expenseId}` });
const debit = (id: string, date: string, minor: string, description: string, extra: Partial<VatDebit> = {}): VatDebit =>
  ({ account: "acc", id, date, minor, currency: "EUR", description, reason: "business", ...extra });

const input = (over: Partial<DeductionsInput>): DeductionsInput => ({ year: 2026, expenses: [], debits: [], outside: [], decisions: new Map(),
  invoices: new Map(), assets: [], activityFrom: "2026-06-02", ...over });
const decided = (...rows: InvoiceDecision[]) => new Map(rows.map(row => [invoiceId(row), row]));
const pick = (view: ReturnType<typeof irpfDeductions>) => view.rows.map(row => [row.id, row.treatment, row.paidMinor, row.vatDeductedMinor, row.irpfMinor]);

test("режим 3 — 121 € (IVA 21 не вычитается в 303) → расход IRPF 121 €; режим 1 — 121 € (вычет 21) → 100 €", () => {
  const view = irpfDeductions(input({
    expenses: [invoice("r3", "2026-10-05", "12100", { baseMinor: "10000", rate: "21", vatMinor: "2100" }),
      invoice("r1", "2026-10-06", "12100", { baseMinor: "10000", rate: "21", vatMinor: "2100" })],
    invoices: decided(decision("r3", "eu_charged", "IE"), decision("r1", "es_vat", "ES")),
  }));
  assert.deepEqual(pick(view), [["r3", "eu_charged", "12100", "0", "12100"], ["r1", "es_vat", "12100", "2100", "10000"]]);
  assert.deepEqual([view.expensesMinor, view.totalMinor], ["22100", "22100"]);
  assert.deepEqual(view.quarters.map(row => row.expensesMinor), ["0", "0", "0", "22100"]);
});

test("режимы 2, 4, 5: сумма счёта целиком (самоначисление вычтено тем же IVA; без фактуры IVA — часть расхода)", () => {
  const view = irpfDeductions(input({
    expenses: [invoice("r2", "2026-07-01", "10000", { baseMinor: "10000", rate: "0", vatMinor: "0" }),
      invoice("r4", "2026-07-02", "3000", { baseMinor: "3000", rate: "0", vatMinor: "0" }), invoice("r5", "2026-07-03", "1500", null)],
    invoices: decided(decision("r2", "eu_reverse", "IE"), decision("r4", "foreign_reverse", "HK"), decision("r5", "no_invoice", "ES")),
  }));
  assert.deepEqual(pick(view), [["r2", "eu_services", "10000", "0", "10000"], ["r4", "isp", "3000", "0", "3000"],
    ["r5", "no_invoice", "1500", "0", "1500"]]);
});

test("без счёта и неклассифицированный — полной суммой; вне IVA (RETA, банк) — полной суммой; возврат уменьшает", () => {
  const view = irpfDeductions(input({
    debits: [debit("cloud", "2026-08-01", "-20000", "SYNTHCLOUD INC"), debit("refund", "2026-08-10", "5000", "SYNTHCLOUD INC refund")],
    outside: [debit("reta", "2026-08-31", "-29400", "SEGURIDAD SOCIAL RETA"), debit("fee", "2026-09-01", "-300", "COMISION MANTENIMIENTO")],
  }));
  assert.deepEqual(pick(view), [["cloud", "unclassified", "20000", "0", "20000"], ["refund", "unclassified", "-5000", "0", "-5000"],
    ["reta", "outside_vat", "29400", "0", "29400"], ["fee", "outside_vat", "300", "0", "300"]]);
  assert.equal(view.expensesMinor, "44700");
});

test("валюта без суммы в EUR не считается и названа; до начала деятельности не входит", () => {
  const view = irpfDeductions(input({
    expenses: [invoice("usd", "2026-07-01", "5000", null, { currency: "USD" }), invoice("early", "2026-05-01", "9900", null)],
  }));
  assert.deepEqual(pick(view), [["usd", "foreign_currency", "0", "0", null]]);
  assert.deepEqual(view.issues, ["Счета в валюте без суммы в EUR: 1 — не вычтены.", "До начала деятельности (02.06.2026): 1 — не вычтены (ждёт PBA)."]);
});

test("возмещаемый клиентом расход без возврата — вычитается полностью, помечен «ждёт PBA»", () => {
  const view = irpfDeductions(input({ debits: [debit("sub", "2026-09-05", "-4000", "SYNTHTOOLS LTD", { reimbursed: true, reason: "subscription" })] }));
  assert.deepEqual(view.rows.map(row => [row.irpfMinor, row.reimbursed, row.reason]), [["4000", true, "subscription"]]);
  assert.match(view.rows[0].note ?? "", /Возмещает клиент: пока возмещение не получено — расход полностью; в счёте клиенту — брутто — ждёт PBA\./u);
});

test("ноутбук стал основным средством: расход уходит, амортизация 2026 = 196,60; кандидат — подсказка", () => {
  const laptop = invoice("lap", "2026-07-01", "181500", { baseMinor: "150000", rate: "21", vatMinor: "31500" },
    { supplier: "AMAZON BUSINESS EU SARL", category: "equipment" });
  const other = invoice("mon", "2026-07-02", "60500", { baseMinor: "50000", rate: "21", vatMinor: "10500" }, { supplier: "AMAZON BUSINESS EU SARL" });
  const before = irpfDeductions(input({ expenses: [laptop, other], invoices: decided(decision("lap", "es_vat", "LU"), decision("mon", "es_vat", "LU")) }));
  assert.deepEqual(before.rows.map(row => [row.id, row.irpfMinor, row.candidate !== null]), [["lap", "150000", true], ["mon", "50000", true]]);
  const asset: FixedAsset = { id: "a-lap", title: "Ноутбук", group: "information", inServiceOn: "2026-07-01", costMinor: "150000", isNew: true,
    source: { projectId: "p", expenseId: "lap" }, review: "needs_review" };
  const after = irpfDeductions(input({ expenses: [laptop, other], invoices: before.rows.length ? decided(decision("lap", "es_vat", "LU"), decision("mon", "es_vat", "LU")) : new Map(),
    assets: [asset] }));
  assert.deepEqual(after.rows.map(row => [row.id, row.irpfMinor, row.assetId, row.candidate]), [["lap", "150000", "a-lap", null], ["mon", "50000", null, before.rows[1].candidate]]);
  assert.deepEqual([after.expensesMinor, after.depreciationMinor, after.totalMinor], ["50000", "19660", "69660"]);
  assert.deepEqual(after.quarters.map(row => [row.expensesMinor, row.depreciationMinor]), [["0", "0"], ["0", "0"], ["50000", "9830"], ["0", "9830"]]);
});

test("вне IVA, но расход IRPF: RETA и комиссия банка autónomo; налог и личное — нет", async () => {
  const { irpfOutsideVatReason } = await import("../../src/core/irpf/scope.ts");
  const op = (description: string, category: string | null, sphere = "business", minor = "-29400") => ({ account: "a", id: "x", date: "2026-08-31",
    minor, currency: "EUR", description, accountTitle: "BBVA", region: "ES" as const, sphere, category, source: "owner", invoice: null, expense: null,
    subscription: null });
  assert.equal(irpfOutsideVatReason(op("SEGURIDAD SOCIAL RETA", "social-security"), undefined), "business");
  assert.equal(irpfOutsideVatReason(op("COMISION MANTENIMIENTO", "bank-fees"), undefined), "business");
  assert.equal(irpfOutsideVatReason(op("Pago de impuestos", "taxes"), undefined), null);
  assert.equal(irpfOutsideVatReason(op("SEGURIDAD SOCIAL RETA", "social-security", "personal"), undefined), null);
  assert.equal(irpfOutsideVatReason(op("SYNTHCLOUD INC", null), undefined), null);
});

test("R1: RETA 294 € оформлена расходом Ledger и связана со своим списанием — вычет 294, не 588", async () => {
  const { irpfOutsideVatReason } = await import("../../src/core/irpf/scope.ts");
  const reta = invoice("reta-x", "2026-08-31", "29400", null, { supplier: "SEGURIDAD SOCIAL RETA",
    debit: { account: "acc", id: "reta", minor: "29400", currency: "EUR" } });
  const linked = irpfDeductions(input({ expenses: [reta], outside: [debit("reta", "2026-08-31", "-29400", "SEGURIDAD SOCIAL RETA")] }));
  assert.deepEqual([linked.rows.map(row => [row.id, row.irpfMinor]), linked.expensesMinor], [[["reta-x", "29400"]], "29400"]);
  // Not linked, same supplier, sum and within 5 days: the same payment.
  const near = irpfDeductions(input({ expenses: [{ ...reta, debit: null }], outside: [debit("reta", "2026-09-02", "-29400", "SEGURIDAD SOCIAL RETA")] }));
  assert.equal(near.expensesMinor, "29400");
  // The scope itself never takes a debit an expense stands behind.
  const op = { account: "a", id: "x", date: "2026-08-31", minor: "-29400", currency: "EUR", description: "SEGURIDAD SOCIAL RETA", accountTitle: "BBVA",
    region: "ES" as const, sphere: "business", category: "social-security", source: "owner", invoice: null,
    expense: { projectId: "p", expenseId: "reta-x" }, subscription: null };
  assert.equal(irpfOutsideVatReason(op, undefined), null);
});

test("E1: возмещаемая подписка 40 € и возврат 40 € переводом — нетто 0; пока не возмещено — расход 40", () => {
  const sub = debit("sub", "2026-09-05", "-4000", "SYNTHTOOLS LTD", { reimbursed: true, reason: "subscription" });
  const back = { account: "acc", id: "back", date: "2026-09-20", minor: "4000", currency: "EUR" };
  const received = irpfDeductions(input({ debits: [sub], credits: [back] }));
  assert.deepEqual(received.rows.map(row => [row.id, row.paidMinor, row.irpfMinor]), [["sub", "4000", "0"]]);
  assert.match(received.rows[0].note ?? "", /Возмещено клиентом 20\.09\.2026: нетто 0/u);
  assert.equal(received.expensesMinor, "0");
  const waiting = irpfDeductions(input({ debits: [sub], credits: [] }));
  assert.deepEqual([waiting.rows[0].irpfMinor, waiting.expensesMinor], ["4000", "4000"]);
  // Another sum or before the charge is not its reimbursement.
  const other = irpfDeductions(input({ debits: [sub], credits: [{ ...back, minor: "3999" }, { ...back, id: "early", date: "2026-09-01" }] }));
  assert.equal(other.expensesMinor, "4000");
});

test("E2: основное средство введено 01.03, alta 02.06 — амортизация с 02.06 (213 дней)", () => {
  const pc: FixedAsset = { id: "pc", title: "PC", group: "information", inServiceOn: "2026-03-01", costMinor: "150000", isNew: true, source: null,
    review: "needs_review" };
  const view = irpfDeductions(input({ assets: [pc] }));
  // 1 500 × 26 % × 213/365 = 227,59; II quarter 02.06–30.06: 29 days = 30,99.
  assert.deepEqual([view.depreciationMinor, view.depreciation[0].daysInService], ["22759", 213]);
  assert.deepEqual(view.quarters.map(row => row.depreciationMinor), ["0", "3099", "9830", "9830"]);
  const model = taxDeductions([view], [pc], () => "x", "2026-06-02");
  assert.equal(model.depreciationThrough("2026-06-30").minor, 3099n);
});
