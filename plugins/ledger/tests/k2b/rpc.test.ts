// K2b, stage 1, through the plugin's RPC on a synthetic autónomo: by cash the IRPF of models 130 and 100 is read from the
// record books, and the answer says so (`source`). What changes is said literally (was / now / why by the norm); a filed
// quarter, a closed year and a document in roubles do not move. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { rectify } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("K2b: по кассе модель 100 и цель 130 — из книг (source «books»); при начислении — прежний расчёт (source «calculation»)", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  const cash = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([cash.source, cash.incomeMinor], ["books", "640000"]);
  assert.equal((await stand.call("cashflow.view")).taxTarget.source, "books");
  await stand.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const accrual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([accrual.source, accrual.incomeMinor], ["calculation", "640000"]);
});

// Was: the calculation took the client's advance for income (books' specification, §5, «не закрыты»: defect 1).
test("K2b, изменение поведения: оплата 7 744,00, затем исправление счёта −45,32 — было: доход 6 409,52 (переплата 54,84 как доход); стало: 6 354,68 — база счёта после исправления; 54,84 — деньги клиента (аванс), не доход деятельности (ст. 28.1 LIRPF → ст. 10.3 LIS: доход — по базе счёта)", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await rectify(stand, invoice.id, "2026-12-21", "-4532");
  const annual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.source, annual.incomeMinor], ["books", "635468"]);
  assert.equal((await stand.call("cashflow.view")).taxTarget.incomeMinor, "635468");
  // The transition: the books against the calculation's former selection — exactly the advance, said, not hidden.
  const reconcile = await stand.call("books.reconcile");
  assert.deepEqual([reconcile.ok, reconcile.differences, reconcile.transition.map((row: any) => [row.period, row.title, row.book, row.calc])], [true, [], [
    ["2026", "доход (прежний расчёт 130)", "6 354,68 €", "6 409,52 €"]]]);
});

test("K2b: поданный 130 IV не меняется — покупка, внесённая после подачи, в расходы IV не входит (как было), видна после подачи", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-10-10", amount: "7744.00" }], "2026-10-05T10:00:00Z");
  const invoice = await stand.issue("2026-10-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "130-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "130", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-11-20", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-9" });
  const annual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.source, annual.incomeMinor, annual.expensesMinor], ["books", "640000", "0"]);
  const deductions = await stand.call("irpf.deductions", { year: 2026 });
  assert.deepEqual(deductions.afterFiling.map((row: any) => [row.quarter, row.differenceMinor]), [[4, "20000"]]);
});

test("K2b: закрытый 2026 не пересчитывается — источник прежний, цифры закрытия", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }], "2026-12-05T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.travel("2027-02-02");
  await stand.call("irpf.saveSettings", { ...defaultSettings(2026), closed: true });
  const closed = await stand.call("irpf.annual", { year: 2026 });
  await rectify(stand, invoice.id, "2027-02-02", "-4532");
  const after = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([after.incomeMinor, after.expensesMinor, after.resultMinor], [closed.incomeMinor, closed.expensesMinor, closed.resultMinor]);
  assert.equal(after.incomeMinor, "640000");
});

test("K2b: расход 5 000,00 RUB без курса — в EUR не попадает: расходы 0,00, в книге «вне книги» в рублях", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "rub1", supplier: "СИНТЕТИКА ООО", category: "other", date: "2026-12-07",
    minor: "500000", currency: "RUB", basis: "Сервис (синтетика)" } });
  const annual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.source, annual.incomeMinor, annual.expensesMinor], ["books", "640000", "0"]);
  assert.deepEqual((await stand.call("books.reconcile")).outside.map((row: any) => [row.currency, row.minor]), [["RUB", "500000"]]);
});

test("K2b: сверка по кассе «Сходятся» по построению — не тавтология: проведённая запись, расходящаяся с выводом из документов (доход 6 400,00 → 6 000,00), страж books.check называет её «записано 6 000,00, сейчас 6 400,00»", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.call("books.post");
  assert.deepEqual(await stand.call("books.check"), { ok: true, problems: [], pending: [] });
  const db = stand.bb.storage.database() as unknown as { prepare(sql: string): { run(...args: unknown[]): unknown } };
  db.prepare(`UPDATE ledger_books_entries SET body = json_set(body, '$.irpf.minor', '600000') WHERE document LIKE 'income:%'`).run();
  const reconcile = await stand.call("books.reconcile");
  assert.equal(reconcile.differences.length, 0);
  const check = await stand.call("books.check");
  assert.deepEqual(check.pending.map((row: string) => row.replace(/income:[^ ]+/u, "income:ID")),
    ["Документ income:ID в книге «Счета выставленные и доходы»: записано база 0,00 €, IVA 0,00 €, IRPF 6 000,00 €, сейчас база 0,00 €, IVA 0,00 €, IRPF 6 400,00 € — ждёт «Провести»."]);
  assert.deepEqual(reconcile.check.pending, check.pending);
});
