// K2b, stage 1, through the plugin's RPC on a synthetic autónomo: by cash the IRPF of models 130 and 100 is read from the
// record books, and the answer says so (`source`). What changes is said literally (was / now / why by the norm); a filed
// quarter, a closed year and a document in roubles do not move. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { rectify } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("K2b: по кассе и при начислении (этап 3) модель 100 и цель 130 — из книг (source «books»), доход тот же: 6 400,00", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  const cash = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([cash.source, cash.sourceReason, cash.incomeMinor], ["books", null, "640000"]);
  const target = (await stand.call("cashflow.view")).taxTarget;
  assert.deepEqual([target.source, target.sourceReason], ["books", null]);
  await stand.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const accrual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([accrual.source, accrual.sourceReason, accrual.incomeMinor], ["books", null, "640000"]);
  const accrualTarget = (await stand.call("cashflow.view")).taxTarget;
  assert.deepEqual([accrualTarget.source, accrualTarget.sourceReason], ["books", null]);
});

// The client's advance by cash (spec, «Аванс клиента: норма»): a cobro is income of its day (art. 7.2 RIRPF); whether the
// excess is an advance for future work or an overpayment to refund, and whether its IVA is income, is the accountant's
// question — the calculation's behaviour stays: the whole advance is income on the receipt's day, and the books count it so.
test("K2b: оплата 7 744,00, затем исправление счёта −45,32 — переплата 54,84 (аванс) — доход дня поступления, как прежде: 6 354,68 + 54,84 = 6 409,52; переходная сверка пуста", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await rectify(stand, invoice.id, "2026-12-21", "-4532");
  const annual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.source, annual.incomeMinor], ["books", "640952"]);
  assert.equal((await stand.call("cashflow.view")).taxTarget.incomeMinor, "640952");
  await stand.call("books.post");
  const advance = (await stand.call("books.view", { book: "issued", year: 2026, quarter: null })).entries.filter((row: any) => row.document.startsWith("advance:"));
  assert.deepEqual(advance.map((row: any) => [row.operationOn, row.irpf.minor]), [["2026-12-10", "5484"]]);
  const reconcile = await stand.call("books.reconcile");
  assert.deepEqual([reconcile.ok, reconcile.differences, reconcile.transition], [true, [], []]);
});

test("K2b: поданный 130 IV не меняется — покупка, внесённая после подачи, в расходы IV не входит (как было), видна после подачи; модель 100 её берёт", async t => {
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
  // Small slice 7, item 3: model 100 counts the year whole (art. 28 LIRPF); the filed 130 keeps its quarter. Was: expenses 0,00.
  assert.deepEqual([annual.source, annual.incomeMinor, annual.expensesMinor], ["books", "640000", "20000"]);
  const deductions = await stand.call("irpf.deductions", { year: 2026 });
  assert.deepEqual(deductions.afterFiling.map((row: any) => [row.quarter, row.differenceMinor]), [[4, "20000"]]);
});

// Check 1, finding 2: the books count the purchase (200,00), the target keeps the filed quarter's rows — the difference is
// named as the filing's composition, the books agree, and the transition (former = new) is empty.
test("K2b, проверка 1: покупка 200,00 после поданной 130 IV — сверка книг «Сходятся», разница расходов объяснена поданной 130, transition пуст", async t => {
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
  const reconcile = await stand.call("books.reconcile");
  const irpf = reconcile.differences.filter((row: any) => row.area === "IRPF").map((row: any) => [row.title, row.book, row.calc, row.explained]);
  assert.deepEqual(irpf, [
    ["расходы и амортизация (сбор года модели 130)", "200,00 €", "0,00 €", "поданная 130 за IV квартал 2026: расходы — состав подачи, книга больше на 200,00 €"],
    // Small slice 7, item 3: model 100 takes the purchase, so it agrees with the books — no model 100 row any more.
  ]);
  assert.equal(reconcile.ok, true);
  assert.deepEqual(reconcile.transition, []);
});

// A purchase 200,00 + IVA 42,00 whose regime the owner did not confirm: the books count it whole (242,00), the target keeps
// the calculation's row (200,00 by the hint; 303 deducts 42,00 by it) — named, not red.
test("K2b, проверка 1: покупка 200,00 + 42,00 без подтверждённого режима IVA — разница 42,00 объяснена, «Сходятся», transition пуст", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "hint", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-12-01", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  const reconcile = await stand.call("books.reconcile");
  const irpf = reconcile.differences.filter((row: any) => row.area === "IRPF").map((row: any) => [row.title, row.book, row.calc, row.explained]);
  const why = "режим IVA покупки не подтверждён: расход — по подсказке расчёта (303 вычитает IVA по ней), книга больше на 42,00 €";
  assert.deepEqual(irpf, [["расходы и амортизация (сбор года модели 130)", "242,00 €", "200,00 €", why], ["расходы и амортизация (модель 100)", "242,00 €", "200,00 €", why]]);
  assert.equal(reconcile.ok, true);
  assert.deepEqual(reconcile.transition, []);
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
  assert.deepEqual([after.source, after.sourceReason], ["calculation", "closed"]);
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

test("K2b: сверка по кассе — не тавтология: проведённая запись, расходящаяся с выводом из документов (доход 6 400,00 → 6 000,00), страж books.check называет её «записано 6 000,00, сейчас 6 400,00»", async t => {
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

test("K2b: счёт MacTower 1 000,00, оплаченный 1 210,00 прежней сверкой (ledger_bank_payments), пока регистр не проведён — книга и цель 130 его видят: 1 000,00 по счёту + аванс 210,00", async t => {
  const stand = await settlementStand(t, []);
  await stand.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, importedArchive: "arch" });
  const db = stand.bb.storage.database() as unknown as { prepare(sql: string): { run(...args: unknown[]): unknown } };
  db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 1, '2026-11', 'EUR', '100000', x'00', 'h', x'00', 'p')").run();
  db.prepare(`INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, 'in1', '2026-12-01', '121000', 'EUR', 'Transferencia')`).run(stand.account);
  db.prepare("INSERT INTO ledger_bank_payments VALUES (?, 'in1', 'arch', 2026, 1, '121000', '0', 'x', '{}')").run(stand.account);
  const annual = await stand.call("irpf.annual", { year: 2026 });
  // 1 000,00 pays the invoice (the register's debt), 210,00 above it is the client's advance — income of the day, as before.
  assert.deepEqual([annual.source, annual.incomeMinor], ["books", "121000"]);
});

test("K2b: поступление 2 420,00 на счёт 1 000,00 + 210,00 — аванс 1 210,00 — доход дня поступления (1 000,00 + 1 210,00); зачёт аванса 605,00 в новый счёт 500,00 + 105,00 — не второй доход: 2 210,00", async t => {
  const { randomUUID } = await import("node:crypto");
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-11-10", amount: "2420.00" }], "2026-11-05T10:00:00Z");
  await stand.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Real 1, València" });
  const first = await stand.issue("2026-11-05", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
  await stand.travel("2026-11-10");
  await stand.pay("r1", [{ invoiceId: first.id, minor: "121000" }]);
  await stand.travel("2026-12-01");
  const second = await stand.issue("2026-12-01", [{ description: "Honorarios", minor: "50000", vat: "domestic", rate: "21" }]);
  const input = { clientId: "client", contractId: "deal", invoiceId: second.id, minor: "60500", on: "2026-12-01" };
  await stand.call("settlements.offset", { requestId: randomUUID(), ...input, confirmation: (await stand.call("settlements.previewOffset", input)).token });
  const annual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.source, annual.incomeMinor], ["books", "221000"]);
  const reconcile = await stand.call("books.reconcile");
  assert.deepEqual([reconcile.ok, reconcile.differences], [true, []]);
});

test("K2b: поступление 1 511,69, связанное прежней сверкой со счётом архива, которого нет в Ledger (архив не загружен) — доход дня поступления целиком, как прежде: 1 511,69", async t => {
  const stand = await settlementStand(t, []);
  const db = stand.bb.storage.database() as unknown as { prepare(sql: string): { run(...args: unknown[]): unknown } };
  db.prepare(`INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, 'inc1', '2026-08-10', '151169', 'EUR', 'Synthetic Client invoice 1')`).run(stand.account);
  db.prepare("INSERT INTO ledger_bank_payments VALUES (?, 'inc1', 'synthetic', 2026, 1, '151169', '0', 'x', '{}')").run(stand.account);
  const annual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.source, annual.incomeMinor], ["books", "151169"]);
  assert.deepEqual((await stand.call("books.reconcile")).transition, []);
});
