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
    // Without the suppliers' invoices the deduction is not claimed (art. 97 LIVA).
    [["s1", "isp", "supplier", "4200", "0"], ["m1", "eu_services", "supplier", "2541", "0"]]);
  assert.deepEqual(after.form349.rows, [{ key: "I", country: "IE", vatNumber: "IE9999999X", name: "SYNTHMIND IRELAND LTD", baseMinor: "12100" }]);
  const envelope = (await call<CashflowView>("cashflow.view")).spain.envelopes.find(row => row.id === "taxes")!;
  assert.deepEqual(envelope.lines.at(-1), { label: "IVA 303 · IV квартал · оценка неполная", minor: "6741" });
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
  // The invoice counts once, by its date; its debit m1 is not a second purchase.
  assert.deepEqual(hinted.rows.map(row => [row.id, row.treatment, row.basis, row.deductibleMinor, row.account]),
    [["s1", "unclassified", "none", "0", account], ["inv-m1", "es_vat", "invoice_hint", "2100", account]]);

  const decision = { projectId: "_general", expenseId: "inv-m1", regime: "eu_charged", supplierName: "Synthmind Ireland Ltd",
    country: "IE", vatNumber: null, reference: "SM-2026-11" };
  assert.deepEqual(await call("spainTax.classifyInvoice", decision), { decision, changed: true });
  assert.deepEqual(await call("spainTax.classifyInvoice", decision), { decision, changed: false });
  await assert.rejects(call("spainTax.classifyInvoice", { ...decision, expenseId: "missing" }), { code: "not_found" });
  const charged = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(charged.rows.filter(row => row.id === "inv-m1").map(row => [row.treatment, row.basis, row.deductibleMinor, row.reference]),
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
    [{ inMinor: "1411", note: "Из поданной 303 за III квартал 2026: −14,11 € a compensar." }, "1411", "5330"]);

  const view = await call<ReconcileView>("spainTax.reconcile", { year: 2026 });
  assert.deepEqual(view.rows.filter(row => row.quarter === 3).map(row => [row.model, row.ledgerMinor, row.filedMinor, row.differenceMinor]),
    [["303", "0", "-1411", "1411"], ["130", "0", "281785", "-281785"]]);
});

test("spainTax: расход со счётом без связи — по дате счёта, списание той же суммы рядом не дублируется; квота Seguridad Social вне IVA", async t => {
  const { call, account } = await stand(t);
  const content = ["id,date,amount,currency,description",
    "r1,2026-11-28,-294.00,EUR,Adeudo de cuota de la seguridad social · Ref 12",
    "o1,2026-12-02,-20.00,EUR,OPENAI *CHATGPT SUBSCR"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id: account, format: "csv", content });
  await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: [{ account, id: "r1" }, { account, id: "o1" }], sphere: "business" });
  const expense = (id: string, supplier: string, date: string, minor: string, vat?: object) => call("expenses.create", { clientId: null,
    expense: { projectId: "_general", id, supplier, category: "ai_subscription", date, minor, currency: "EUR", basis: "Factura", ...vat ? { vat } : {} } });
  await expense("oa-11", "OpenAI Ireland Limited", "2026-11-30", "2000", { baseMinor: "2000", rate: "0", vatMinor: "0" });
  // An invoice of the III quarter never linked to a debit: still in the III quarter by its date.
  await expense("gest-09", "Asesoría Síntesis S.L.", "2026-09-30", "12100", { baseMinor: "10000", rate: "21", vatMinor: "2100" });

  const q4 = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(q4.rows.map(row => [row.id, row.date, row.account]), [
    ["s1", "2026-10-05", account], ["m1", "2026-11-05", account], ["oa-11", "2026-11-30", account],
  ]);
  const q3 = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(q3.rows.map(row => [row.id, row.treatment, row.deductibleMinor]), [["gest-09", "es_vat", "2100"]]);
  const { rows } = await call<{ rows: InvoiceView[] }>("spainTax.invoices", { year: 2026 });
  assert.deepEqual(rows.map(row => [row.expenseId, row.debitMinor]), [["gest-09", null], ["oa-11", "2000"]]);

  // Once the owner says the OpenAI invoice is Irish, the supplier hint of an OpenAI debit comes from it.
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "oa-11", regime: "eu_reverse", supplierName: "OpenAI Ireland Limited",
    country: "IE", vatNumber: "IE3668997OH", reference: "INV-OA-11" });
  const content2 = "id,date,amount,currency,description\no2,2026-12-03,-20.00,EUR,OPENAI *CHATGPT SUBSCR\n";
  const preview2 = await call<{ token: string }>("accounts.previewImport", { id: account, format: "csv", content: content2 });
  await call("accounts.applyImport", { id: account, format: "csv", content: content2, confirmation: preview2.token });
  await call("personal.label", { operations: [{ account, id: "o2" }], sphere: "business" });
  const suppliers = await call<{ rows: SupplierView[] }>("spainTax.suppliers", { year: 2026 });
  assert.deepEqual(suppliers.rows.filter(row => row.key.startsWith("openai")).map(row => row.hint),
    [{ place: "eu", country: "IE", reason: "По счёту «OpenAI Ireland Limited» (IE) — проверьте." }]);
});

test("spainTax: платёж 0 у поданной 303 — не результат; внесённый −14,11 за 3T переносится в 4T", async t => {
  const { call } = await stand(t);
  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await add({ kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await add({ kind: "payment", id: "pay-303", periodId: "per-3t", documentId: "doc-303", declarationId: "dec-303", paidOn: "2026-10-20",
    minor: "0", reference: "NRC-0" });
  const before = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(before.carry, { inMinor: "0", note: "Перенос неизвестен: результат поданной 303 за III квартал 2026 не внесён." });
  const reconcile = await call<ReconcileView>("spainTax.reconcile", { year: 2026 });
  assert.deepEqual(reconcile.rows.filter(row => row.quarter === 3 && row.model === "303").map(row => [row.filedMinor, row.filedSource]),
    [[null, "Декларация в архиве, результат не внесён: внесите casilla 71"]]);
  await call("spainTax.recordFiled", { declarationId: "dec-303", resultMinor: "-1411", pendingMinor: "0" });
  const after = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([after.carry.inMinor, after.boxes.find(row => row.box === "110")?.minor], ["1411", "1411"]);
});

test("spainTax: без сеанса — отказ", async t => {
  const { post, rpc, token } = await stand(t);
  await post("/owner/revoke", token);
  await assert.rejects(rpc("spainTax.quarter", { token, year: 2026, quarter: 4 }), { code: "forbidden", message: sessionRefusedMessage });
});

test("spainTax: решение и журнал — одна транзакция: сбой журнала не оставляет решения", async t => {
  const { bb, call } = await stand(t);
  const db = bb.storage.database();
  db.exec("ALTER TABLE ledger_spain_tax_journal RENAME TO ledger_spain_tax_journal_away");
  await assert.rejects(call("spainTax.classify", { key: "synthcloud", place: "non_eu", country: "US", vatNumber: null }));
  db.exec("ALTER TABLE ledger_spain_tax_journal_away RENAME TO ledger_spain_tax_journal");
  assert.deepEqual(db.prepare("SELECT count(*) AS n FROM ledger_spain_tax_suppliers").get(), { n: 0 });
});

test("spainTax: списание с USD-счёта, связанное со счётом в EUR, погашено им — отдельной строки «не в EUR» нет", async t => {
  const { call } = await stand(t);
  const { id: usd } = await call<{ id: string }>("accounts.create", { ...business, bank: "Revolut", currencies: ["USD"],
    requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = "id,date,amount,currency,description\nu1,2026-11-03,-140.00,USD,Asesoría Síntesis S.L.\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id: usd, format: "csv", content });
  await call("accounts.applyImport", { id: usd, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: [{ account: usd, id: "u1" }], sphere: "business" });
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "gest-11", supplier: "Asesoría Síntesis S.L.",
    category: "accountant", date: "2026-11-02", minor: "12100", currency: "EUR", basis: "Factura", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } } });
  await call("expenses.linkSpent", { projectId: "_general", expenseId: "gest-11", spent: { account: usd, operationId: "u1" } });
  const view = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(view.rows.filter(row => row.id === "gest-11" || row.id === "u1").map(row => [row.id, row.treatment, row.baseMinor, row.account]),
    [["gest-11", "es_vat", "10000", usd]]);
  assert.equal(view.issues.some(issue => issue.startsWith("Списания не в EUR")), false);
});

test("spainTax: кэш по версии данных — правка клиента в реестре сразу меняет квартал", async t => {
  const { bb, call } = await stand(t);
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  bb.storage.database().prepare(`INSERT INTO imported_invoices VALUES ('arch', 2026, 7, '2026-11', 'EUR', '500000', x'00', 'h', x'00', 'p')`).run();
  const before = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(before.rows.filter(row => row.kind === "sale").map(row => [row.date, row.treatment]), [["2026-11-30", "unknown_client"]]);
  await call("registry.update", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "US", taxKind: "non_eu_business" });
  const after = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(after.rows.filter(row => row.kind === "sale").map(row => [row.treatment, row.boxes]), [["non_eu", ["120"]]]);
});
