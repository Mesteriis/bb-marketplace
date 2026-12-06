// Review 2 of the second queue, findings 2 and 3: the owner sees that a later date of receipt of an invoice of a filed 303 is
// only a fact — on the filed quarter's row, in the quarter the date points to and in the IRPF rows; no text says the
// deduction moved. An invoice filed with no deduction says the deduction is possible only by a complementaria.
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";
import { purchaseRows, vatQuarter, type ClaimedQuarter, type VatExpense } from "../../src/core/spain-tax/quarter.ts";

const invoice: VatExpense = { projectId: "pr", expenseId: "inv-9", supplier: "Synthtools SL", basis: "Factura", date: "2026-09-15", currency: "EUR",
  minor: "121000", category: "other", debit: null, vat: { baseMinor: "100000", rate: "21", vatMinor: "21000", receivedOn: "2026-10-05" } };
const invoices = new Map<string, InvoiceDecision>([[invoiceId(invoice), { projectId: "pr", expenseId: "inv-9", regime: "es_vat", supplierName: "Synthtools SL",
  country: "ES", vatNumber: null, reference: "ST-9" }]]);
const quarter = (q: number, claimed: Map<string, ClaimedQuarter>, expense = invoice) => vatQuarter({ year: 2026, quarter: q, sales: [], expenses: [expense],
  debits: [], decisions: new Map(), invoices, filed: [], claimed });
const filedWith = (deducted: boolean) => new Map([[invoiceId(invoice), { year: 2026, quarter: 3, deducted }]]);

test("поданный III кв.: строка счёта говорит, что дата получения — сведение; IV кв. называет счёт в замечаниях, без строки", () => {
  const q3 = quarter(3, filedWith(true));
  assert.equal(q3.rows[0].note, "Вошёл в поданную 303 за III квартал 2026: дата получения 05.10.2026 — сведение, вычет остаётся в III квартале; изменить — только complementaria.");
  const q4 = quarter(4, filedWith(true));
  assert.deepEqual(q4.rows, []);
  assert.ok(q4.issues.includes("Synthtools SL: счёт 15.09.2026 получен 05.10.2026 — вошёл в поданную 303 за III квартал 2026, вычет остаётся там; изменить — только complementaria."));
});

test("строки IRPF: у счёта поданного квартала нет текста «вычет с квартала получения»", () => {
  const [row] = purchaseRows({ expenses: [invoice], debits: [], decisions: new Map(), invoices }, date => date.startsWith("2026"), false, filedWith(true));
  assert.equal(row.note, "Вошёл в поданную 303 за III квартал 2026: дата получения 05.10.2026 — сведение, вычет остаётся в III квартале; изменить — только complementaria.");
});

test("поданный с нулевым вычетом: «вычет возможен только complementaria за III квартал»", () => {
  const q3 = quarter(3, filedWith(false));
  assert.equal(q3.rows[0].note, "Вошёл в поданную 303 за III квартал 2026 без вычета: вычет возможен только complementaria за III квартал 2026; дата получения 05.10.2026 — сведение.");
});

test("через RPC: строка расхода знает поданный квартал, экраны кварталов и IRPF называют пометку", async t => {
  const { setup } = await import("../server/fixture.ts");
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const expense = { projectId: "_general", id: "inv-9", supplier: "Synthtools SL", category: "other", date: "2026-09-15", minor: "121000", currency: "EUR",
    basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } };
  await call("expenses.create", { clientId: null, expense });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "inv-9", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-9" });
  assert.equal((await call("expenses.compensationLedger", { year: 2026 })).rows[0].filedIn, undefined);
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("spainTax.recordFiled", { declarationId: "dec-303", resultMinor: "-21000", pendingMinor: "0", outcome: "compensate" });
  await call("expenses.update", { projectId: "_general", expenseId: "inv-9", expense: { ...expense, vat: { ...expense.vat, receivedOn: "2026-10-05" } } });
  assert.deepEqual((await call("expenses.compensationLedger", { year: 2026 })).rows[0].filedIn, { year: 2026, quarter: 3, deducted: true });
  const q3 = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.ok(q3.issues.includes("Synthtools SL: Вошёл в поданную 303 за III квартал 2026: дата получения 05.10.2026 — сведение, вычет остаётся в III квартале; изменить — только complementaria."));
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.ok(q4.issues.includes("Synthtools SL: счёт 15.09.2026 получен 05.10.2026 — вошёл в поданную 303 за III квартал 2026, вычет остаётся там; изменить — только complementaria."));
  const deductions = await call("irpf.deductions", { year: 2026 });
  const row = deductions.rows.find((item: any) => item.expense?.expenseId === "inv-9");
  assert.doesNotMatch(row.note ?? "", /вычет с квартала получения/u);
  assert.match(row.note ?? "", /Вошёл в поданную 303 за III квартал 2026: дата получения 05\.10\.2026 — сведение/u);
});

test("форма расхода: пометка о поданном квартале — с вычетом и без", async () => {
  const { filedNotice } = await import("../../src/ui/expense-reconciliation/expense-rows.ts");
  assert.equal(filedNotice({ year: 2026, quarter: 3, deducted: true }),
    "Счёт вошёл в поданную 303 за III квартал 2026: дата получения, доля и другие правки IVA сохраняются как сведения, вычет остаётся в III квартале 2026; изменить можно только complementaria.");
  assert.equal(filedNotice({ year: 2026, quarter: 3, deducted: false }),
    "Счёт вошёл в поданную 303 за III квартал 2026 без вычета: вычет возможен только complementaria за III квартал 2026; правки IVA сохраняются как сведения.");
});
