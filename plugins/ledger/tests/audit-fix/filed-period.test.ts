// Audit (installed version) № 5: what changes after a quarter is filed does not change its figures; it is listed apart.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { DeductionsView } from "../../src/core/irpf/contract.ts";
import type { VatQuarterView } from "../../src/core/spain-tax/contract.ts";
import { setup } from "../server/fixture.ts";
import { recordFiling } from "../settlements/filing.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  for (const row of [{ kind: "business", id: "business", name: "Синтетическое дело" },
    { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" },
    { kind: "project", id: "project-p", clientId: "client-k", name: "Проект П" }]) await call("registry.add", row);
  return { call };
}
async function file(call: Call, model: "130" | "303", quarter = 3) {
  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: `per-${model}`, taxpayerId: "tp", year: 2026, code: `${quarter}T` });
  await add({ kind: "document", id: `doc-${model}`, periodId: `per-${model}`, name: `${model}.pdf`, contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from(`%PDF-${model}`).toString("base64") });
  await add({ kind: "declaration", id: `dec-${model}`, periodId: `per-${model}`, documentId: `doc-${model}`, model, formVersion: "2026",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  // 303: the owner records the filing with the day on the form (review 3 of the K1 audit); 130 is fixed by the archive.
  if (model === "303") await recordFiling(call as never, "303", 2026, quarter, "2026-10-20");
}
const supplierInvoice = (id: string, date: string, minor: string, base: string, vat: string, projectId = "project-p") => ({ projectId, id,
  supplier: "SYNTHTOOLS SL", category: "other", date, minor, currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: base, rate: "21", vatMinor: vat } });

test("130 III квартала подана; компенсация 11.12 вне счёта не обнуляет сентябрьский вычет 100 € — она в списке «после подачи»", async t => {
  const { call } = await stand(t);
  await call("expenses.create", { clientId: "client-k", expense: supplierInvoice("tool", "2026-09-10", "12100", "10000", "2100") });
  const row = async () => (await call<DeductionsView>("irpf.deductions", { year: 2026 })).rows.find(item => item.id === "tool")!;
  assert.equal((await row()).irpfMinor, "10000");
  await file(call, "130");
  await call("expenses.settleCompensation", { projectId: "project-p", expenseId: "tool", way: "separate", on: "2026-12-11" });
  const view = await call<DeductionsView>("irpf.deductions", { year: 2026 });
  assert.equal(view.rows.find(item => item.id === "tool")!.irpfMinor, "10000");
  assert.equal(view.quarters[2].expensesMinor, "10000");
  assert.deepEqual(view.afterFiling?.map(item => [item.quarter, item.id, item.filedMinor, item.nowMinor, item.differenceMinor]),
    [[3, "tool", "10000", "0", "-10000"]]);
});

test("303 III квартала подана со 100/21; поздний сентябрьский чек 242 € не меняет ячейки 28/29 — он в списке «после подачи»", async t => {
  const { call } = await stand(t);
  await call("expenses.create", { clientId: null, expense: supplierInvoice("first", "2026-09-11", "12100", "10000", "2100", "_general") });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "first", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
  const cells = (view: VatQuarterView) => ["28", "29"].map(box => view.boxes.find(row => row.box === box)?.minor);
  assert.deepEqual(cells(await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 3 })), ["10000", "2100"]);
  await file(call, "303");
  await call("expenses.create", { clientId: null, expense: supplierInvoice("late", "2026-09-20", "24200", "20000", "4200", "_general") });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-2" });
  const view = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(cells(view), ["10000", "2100"]);
  assert.deepEqual(view.afterFiling?.rows.map(item => [item.id, item.baseMinor, item.vatMinor]), [["late", "20000", "4200"]]);
  assert.match(view.afterFiling?.note ?? "", /Не вошло в декларацию — 1, база 200,00\s€, IVA 42,00\s€: учтено в периоде исправления/u);
  // Not in the filed list: counted once, in the open IV (review 3 of the K1 audit).
  assert.deepEqual(cells(await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 })), ["20000", "4200"]);
});

test("303 III квартала подана; переклассификация счёта в eu_charged после подачи не меняет вычет 21 € квартала (tech № 3)", async t => {
  const { call } = await stand(t);
  await call("expenses.create", { clientId: null, expense: supplierInvoice("first", "2026-09-11", "12100", "10000", "2100", "_general") });
  await file(call, "303");
  await call("spainTax.recordFiled", { declarationId: "dec-303", resultMinor: "-2100", pendingMinor: "0" });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "first", regime: "eu_charged", supplierName: "Synthtools", country: "IE",
    vatNumber: null, reference: "ST-1" });
  const view = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.equal(view.rows.find(row => row.id === "first")!.deductibleMinor, "2100");
  assert.deepEqual(view.afterFiling?.rows.map(item => [item.id, item.vatMinor]), [["first", "-2100"]]);
  const reconcile = await call<{ rows: { quarter: number; model: string; ledgerMinor: string; filedMinor: string | null }[] }>("spainTax.reconcile", { year: 2026 });
  assert.deepEqual(reconcile.rows.filter(row => row.quarter === 3 && row.model === "303").map(row => [row.ledgerMinor, row.filedMinor]), [["-2100", "-2100"]]);
});
