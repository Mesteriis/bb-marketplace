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
// Review 3 of the second queue, finding 2: a pin carries what the filed quarter claimed (its parts), whether the form is known
// (`certain`) and where a rest of the deduction counts (art. 99.Tres LIVA).
const filedWith = (deductibleMinor: string, certain = true) => new Map([[invoiceId(invoice), { year: 2026, quarter: 3, deducted: deductibleMinor !== "0",
  parts: [{ year: 2026, quarter: 3, deductibleMinor, baseMinor: deductibleMinor === "0" ? "0" : "100000" }], restIn: { year: 2026, quarter: 4 }, certain }]]);
const correction = "поправка следующим периодом или complementaria — решение владельца";

test("поданный III кв.: строка счёта говорит, что дата получения — сведение; IV кв. называет счёт в замечаниях, без строки", () => {
  const q3 = quarter(3, filedWith("21000"));
  assert.equal(q3.rows[0].note, `В поданной 303 за III квартал 2026 по этому счёту заявлено 210,00 €; дата получения 05.10.2026 — сведение; ${correction}.`);
  const q4 = quarter(4, filedWith("21000"));
  assert.deepEqual(q4.rows, []);
  assert.ok(q4.issues.includes(`Synthtools SL: счёт 15.09.2026 получен 05.10.2026 — в составе 303 за III квартал 2026, вычет заявлен там; ${correction}.`));
});

test("строки IRPF: у счёта поданного квартала нет текста «вычет с квартала получения»", () => {
  const [row] = purchaseRows({ expenses: [invoice], debits: [], decisions: new Map(), invoices }, date => date.startsWith("2026"), false, filedWith("21000"));
  assert.equal(row.note, `В поданной 303 за III квартал 2026 по этому счёту заявлено 210,00 €; дата получения 05.10.2026 — сведение; ${correction}.`);
});

test("подан с вычетом 0, теперь вычет 210 €: в поданном квартале прежние 0, остаток 210 € — в IV кв. (ст. 99.Tres LIVA), без «только complementaria»", () => {
  const q3 = quarter(3, filedWith("0"));
  assert.equal(q3.rows[0].deductibleMinor, "0");
  assert.equal(q3.rows[0].note, "В поданной 303 за III квартал 2026 по этому счёту заявлено 0,00 €; дата получения 05.10.2026 — сведение; остаток 210,00 € учтён в IV квартале 2026 "
    + "(ст. 99.Tres LIVA: в последующих периодах в течение четырёх лет — период вправе выбрать владелец с бухгалтером).");
  const q4 = quarter(4, filedWith("0"));
  assert.deepEqual(q4.rows.map(row => [row.id, row.deductibleMinor, row.outputMinor]), [["inv-9", "21000", "0"]]);
  assert.match(q4.rows[0].note ?? "", /^Остаток вычета по счёту из состава 303 за III квартал 2026: 210,00 €/u);
  assert.doesNotMatch(JSON.stringify([q3, q4]), /только complementaria/u);
});

test("состав зафиксирован не по форме (предварительный, при обновлении, расхождение): текст условный — «сверьте с поданной формой»", () => {
  const q3 = quarter(3, filedWith("0", false));
  assert.match(q3.rows[0].note ?? "", /^В зафиксированном составе 303 за III квартал 2026 вычет по этому счёту 0,00 € — сверьте с поданной формой; /u);
  assert.doesNotMatch(q3.rows[0].note ?? "", /вошёл|без вычета/u);
});

test("вычета нет по существу и ничего не менялось (нет фактуры): пометки нет, остаётся «не вычитается»", () => {
  const plain = { ...invoice, vat: { baseMinor: "100000", rate: "21" as const, vatMinor: "21000" } };
  const noInvoice = new Map<string, InvoiceDecision>([[invoiceId(plain), { ...invoices.get(invoiceId(invoice))!, regime: "no_invoice" }]]);
  const q3 = vatQuarter({ year: 2026, quarter: 3, sales: [], expenses: [plain], debits: [], decisions: new Map(), invoices: noInvoice, filed: [], claimed: filedWith("0") });
  assert.equal(q3.rows[0].note, "Нет фактуры с IVA: не вычитается.");
  assert.deepEqual(vatQuarter({ year: 2026, quarter: 4, sales: [], expenses: [plain], debits: [], decisions: new Map(), invoices: noInvoice, filed: [], claimed: filedWith("0") }).rows, []);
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
  // Merged onto K1: the declaration in the archive gives a provisional list — what the form held is not known for sure.
  assert.deepEqual((await call("expenses.compensationLedger", { year: 2026 })).rows[0].filedIn, { year: 2026, quarter: 3, deducted: true, certain: false });
  const q3 = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.ok(q3.issues.includes("Synthtools SL: В зафиксированном составе 303 за III квартал 2026 вычет по этому счёту 210,00 € — сверьте с поданной формой; "
    + "дата получения 05.10.2026 — сведение; поправка следующим периодом или complementaria — решение владельца."), JSON.stringify(q3.issues));
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.ok(q4.issues.includes("Synthtools SL: счёт 15.09.2026 получен 05.10.2026 — в составе 303 за III квартал 2026, вычет заявлен там; поправка следующим периодом или complementaria — решение владельца."), JSON.stringify(q4.issues));
  const deductions = await call("irpf.deductions", { year: 2026 });
  const row = deductions.rows.find((item: any) => item.expense?.expenseId === "inv-9");
  assert.doesNotMatch(row.note ?? "", /вычет с квартала получения/u);
  assert.match(row.note ?? "", /В зафиксированном составе 303 за III квартал 2026 вычет по этому счёту 210,00 € — сверьте с поданной формой; дата получения 05\.10\.2026 — сведение/u);
});

test("форма расхода: пометка о поданном квартале — с вычетом и без", async () => {
  const { filedNotice } = await import("../../src/ui/expense-reconciliation/expense-rows.ts");
  assert.equal(filedNotice({ year: 2026, quarter: 3, deducted: true, certain: true }),
    "Счёт в поданной 303 за III квартал 2026, вычет заявлен там: дата получения, доля и другие правки IVA сохраняются как сведения. Если вычет по счёту вырос, "
    + "остаток учитывается в следующем незафиксированном квартале (ст. 99.Tres LIVA, в течение четырёх лет); уменьшение: поправка следующим периодом или complementaria — решение владельца.");
  assert.equal(filedNotice({ year: 2026, quarter: 3, deducted: true, certain: false }),
    "Счёт в составе 303 за III квартал 2026, который Ledger зафиксировал не по поданной форме, — сверьте с ней. Дата получения, доля и другие правки IVA сохраняются как сведения. "
    + "Если вычет по счёту вырос, остаток учитывается в следующем незафиксированном квартале (ст. 99.Tres LIVA, в течение четырёх лет); уменьшение: поправка следующим периодом или complementaria — решение владельца.");
});
