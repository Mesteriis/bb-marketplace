import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import type { InvoiceView, ReconcileView, SupplierView, VatQuarterView } from "../../src/core/spain-tax/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
const business = { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } };

async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock, post } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id } = await call<{ id: string }>("accounts.create", business);
  const content = ["id,date,amount,currency,description",
    "s1,2026-10-05,-200.00,EUR,SYNTHCLOUD INC · Tarjeta •• 1111",
    "m1,2026-11-05,-121.00,EUR,SYNTHMIND IRELAND LTD",
    "h1,2026-11-07,-45.00,EUR,Ferretería Síntesis",
    "c1,2026-11-12,-3.50,EUR,Café Síntesis",
    "x1,2026-11-20,-80.00,EUR,Regalo Síntesis"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  // The owner's word: the cloud and the AI service are autónomo, the café is personal, the gift does not count.
  // «Ferretería» keeps the default sphere of the autónomo account: not his word, so not in IVA.
  await call("personal.label", { operations: [{ account: id, id: "s1" }, { account: id, id: "m1" }], sphere: "business" });
  await call("personal.label", { operations: [{ account: id, id: "c1" }], sphere: "personal" });
  await call("personal.label", { operations: [{ account: id, id: "x1" }], sphere: "excluded", reason: "Подарок" });
  return { bb, call, post, rpc, token, account: id };
}

test("spainTax: неклассифицированный поставщик — квартал неполный и конверт пишет сколько; классификация идемпотентна", async t => {
  const { call, account } = await stand(t);
  const before = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(before.rows.map(row => [row.id, row.treatment]), [["s1", "unclassified"], ["m1", "unclassified"]]);
  assert.deepEqual([before.complete, before.unclassified], [false, 2]);
  const view = await call<CashflowView>("cashflow.view");
  const taxes = view.spain.envelopes.find(row => row.id === "taxes")!;
  assert.deepEqual(taxes.lines.at(-1), { label: "IVA: 2 поставщика не классифицированы", minor: null });

  const { rows } = await call<{ rows: SupplierView[] }>("spainTax.suppliers", { year: 2026 });
  assert.deepEqual(rows.map(row => [row.key, row.title, row.count, row.totalMinor, row.decision]),
    [["synthcloud", "SYNTHCLOUD INC", 1, "20000", null], ["synthmind", "SYNTHMIND IRELAND LTD", 1, "12100", null]]);

  const decision = { key: "synthcloud", place: "non_eu", country: "US", vatNumber: null };
  assert.deepEqual(await call("spainTax.classify", decision), { decision, changed: true });
  assert.deepEqual(await call("spainTax.classify", decision), { decision, changed: false });
  await assert.rejects(call("spainTax.classify", { ...decision, country: "DE" }), { code: "invalid" });
  await call("spainTax.classify", { key: "synthmind", place: "eu", country: "IE", vatNumber: "IE9999999X" });

  const after = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(after.rows.map(row => [row.id, row.treatment, row.basis, row.outputMinor, row.deductibleMinor]),
    [["s1", "isp", "supplier", "4200", "4200"], ["m1", "eu_services", "supplier", "2541", "2541"]]);
  assert.deepEqual(after.form349.rows, [{ key: "I", country: "IE", vatNumber: "IE9999999X", name: "SYNTHMIND IRELAND LTD", baseMinor: "12100" }]);
  const envelope = (await call<CashflowView>("cashflow.view")).spain.envelopes.find(row => row.id === "taxes")!;
  assert.deepEqual(envelope.lines.at(-1), { label: "IVA 303 · IV квартал · оценка неполная", minor: "0" });
  assert.ok(account);
});

test("spainTax: счёт поставщика решает режим — IVA начислен ирландцем без NIF-IVA не вычитается", async t => {
  const { call, account } = await stand(t);
  const expense = { projectId: "_general", id: "inv-m1", supplier: "SYNTHMIND IRELAND LTD", category: "ai_subscription", date: "2026-11-05",
    minor: "12100", currency: "EUR", basis: "Suscripción noviembre", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } };
  await call("expenses.create", { expense, clientId: null });
  await call("expenses.linkSpent", { projectId: "_general", expenseId: "inv-m1", spent: { account, operationId: "m1" } });

  const { rows } = await call<{ rows: InvoiceView[] }>("spainTax.invoices", { year: 2026 });
  assert.deepEqual(rows.map(row => [row.expenseId, row.debitMinor, row.decision, row.hint.regime]), [["inv-m1", "12100", null, "es_vat"]]);
  const hinted = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(hinted.rows.filter(row => row.id === "m1").map(row => [row.treatment, row.basis, row.deductibleMinor]),
    [["es_vat", "invoice_hint", "2100"]]);

  const decision = { projectId: "_general", expenseId: "inv-m1", regime: "eu_charged", supplierName: "Synthmind Ireland Ltd",
    country: "IE", vatNumber: null, reference: "SM-2026-11" };
  assert.deepEqual(await call("spainTax.classifyInvoice", decision), { decision, changed: true });
  assert.deepEqual(await call("spainTax.classifyInvoice", decision), { decision, changed: false });
  await assert.rejects(call("spainTax.classifyInvoice", { ...decision, expenseId: "missing" }), { code: "not_found" });
  const charged = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(charged.rows.filter(row => row.id === "m1").map(row => [row.treatment, row.basis, row.deductibleMinor, row.reference]),
    [["eu_charged", "invoice", "0", "SM-2026-11"]]);
});

test("spainTax: поданная 303 3T −14,11 переносится в 4T и сверяется; 130 3T 2 817,85 из архива", async t => {
  const { bb, call } = await stand(t);
  await call("spainTax.classify", { key: "synthcloud", place: "non_eu", country: "US", vatNumber: null });
  await call("spainTax.classify", { key: "synthmind", place: "eu", country: "IE", vatNumber: "IE9999999X" });
  const db = bb.storage.database();
  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await add({ kind: "document", id: "doc-130", periodId: "per-3t", name: "130.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-130").toString("base64") });
  const declaration = { kind: "declaration", periodId: "per-3t", formVersion: "2026", filingYear: 2026, filingDueOn: null,
    directDebitDueOn: null, deadlineSource: null };
  await add({ ...declaration, id: "dec-303", documentId: "doc-303", model: "303" });
  await add({ ...declaration, id: "dec-130", documentId: "doc-130", model: "130" });
  await add({ kind: "payment", id: "pay-130", periodId: "per-3t", documentId: "doc-130", declarationId: "dec-130", paidOn: "2026-10-20",
    minor: "281785", reference: "NRC-SYNTH" });
  assert.ok(db);

  const filed = { declarationId: "dec-303", resultMinor: "-1411", pendingMinor: "0" };
  assert.deepEqual(await call("spainTax.recordFiled", filed), { filed, changed: true });
  assert.deepEqual(await call("spainTax.recordFiled", filed), { filed, changed: false });
  await assert.rejects(call("spainTax.recordFiled", { ...filed, declarationId: "missing" }), { code: "not_found" });

  const q4 = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([q4.carry, q4.boxes.find(row => row.box === "110")?.minor, q4.resultMinor],
    [{ inMinor: "1411", note: "Из поданной 303 за III квартал 2026: −14,11 € a compensar." }, "1411", "0"]);

  const view = await call<ReconcileView>("spainTax.reconcile", { year: 2026 });
  assert.deepEqual(view.rows.filter(row => row.quarter === 3).map(row => [row.model, row.ledgerMinor, row.filedMinor, row.differenceMinor]),
    [["303", "0", "-1411", "1411"], ["130", "0", "281785", "-281785"]]);
});

test("spainTax: без сеанса — отказ", async t => {
  const { post, rpc, token } = await stand(t);
  await post("/owner/revoke", token);
  await assert.rejects(rpc("spainTax.quarter", { token, year: 2026, quarter: 4 }), { code: "forbidden", message: sessionRefusedMessage });
});
