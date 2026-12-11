// Small slice 19 through the plugin's RPC: an expense of 180,00 € on 12.10.2026 the client reimburses, the contract's
// invoice for 10.2026 paid on 28.10.2026. «В составе счёта» — the expense deducted in full, no line of reimbursement;
// «отдельным платежом 28.10.2026» — 180,00 and −180,00 on 28.10.2026; no way — refused; an earlier mark without the
// invoice — as «отдельным платежом»; the warning without an incoming payment of the client. Synthetic data only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { legacyArchive, seedInvoices } from "../settlements/legacy-seed.ts";

const key = { projectId: "_general", expenseId: "tool" };
const warning = "отдельного поступления не видно: возможно, возмещение в составе счёта";

async function stand(t: TestContext, receipts: { id: string; date: string; amount: string }[] = [], now = "2026-12-01T10:00:00Z") {
  const s = await settlementStand(t, [{ id: "p1", date: "2026-10-28", amount: "1000.00" }, ...receipts], now);
  const invoice = await s.issue("2026-10-27", [{ description: "Work October", minor: "100000" }], { period: "2026-10" });
  await s.pay("p1", [{ invoiceId: invoice.id, minor: "100000" }]);
  // A service from Ireland, reverse charge: the IRPF cost is the whole 180,00.
  await s.call("expenses.create", { clientId: "client", expense: { projectId: "_general", id: "tool", supplier: "SYNTHCLOUD LTD", category: "other",
    date: "2026-10-12", minor: "18000", currency: "EUR", basis: "Cloud (sintética)", vat: { baseMinor: "18000", rate: "0", vatMinor: "0" } } });
  await s.call("spainTax.classifyInvoice", { ...key, regime: "eu_reverse", supplierName: "Synthcloud Ltd", country: "IE", vatNumber: "IE9999999W", reference: "SC-1" });
  const received = async () => {
    await s.call("books.post");
    return (await s.call("books.view", { book: "received", year: 2026, quarter: 4 })).entries
      .filter((row: any) => !row.reverses).map((row: any) => [row.document, row.operationOn, row.irpf?.minor ?? null]);
  };
  const deduction = async () => (await s.call("irpf.deductions", { year: 2026 })).rows.filter((row: any) => row.expense?.expenseId === "tool")
    .map((row: any) => [row.date, row.irpfMinor]);
  const row = async () => (await s.call("expenses.compensationLedger", { year: 2026 })).rows.find((item: any) => item.expense.id === "tool");
  const issues = async () => (await s.call("spainTax.quarter", { year: 2026, quarter: 4 })).issues.filter((text: string) => text.startsWith("Трата "));
  // The tax answers: 303 of the quarter, IRPF of the year (model 100 with 130's estimates), the deductions' figures, the book.
  const answers = async () => JSON.stringify(await Promise.all([s.call("spainTax.quarter", { year: 2026, quarter: 4 }), s.call("irpf.annual", { year: 2026 }),
    s.call("irpf.deductions", { year: 2026 }).then((view: any) => [view.quarters, view.expensesMinor, view.totalMinor,
      view.rows.map((row: any) => [row.id, row.date, row.irpfMinor])]), received()]));
  return { ...s, invoice, received, deduction, row, issues, answers };
}

test("срез 19: «в составе счёта» — в вычетах 180,00, строки возмещения нет, чистый доход квартала от отметки не меняется", async t => {
  const s = await stand(t);
  assert.deepEqual(await s.call("expenses.compensationChoices", key),
    { invoices: [{ contractId: "deal", month: "2026-10", number: "DEAL/2026/1", source: "manual", paidOn: "2026-10-28" }],
      receipts: [{ account: s.account, operationId: "p1", date: "2026-10-28", minor: "100000", currency: "EUR", description: "Synthetic client payment" }] });
  const before = await s.answers();
  const marked = await s.call("expenses.settleCompensation", { ...key, way: "invoice", on: "2026-10-28", invoice: { contractId: "deal", month: "2026-10" } });
  assert.deepEqual([marked.compensation, marked.compensationNote, marked.compensationWarning], [
    { state: "settled", clientId: "client", settledOn: "2026-10-28", invoice: { contractId: "deal", month: "2026-10" }, automatic: false },
    "в счёте № DEAL/2026/1 за 10.2026 — расход вычитается, возмещение в доходе счёта", null]);
  assert.deepEqual(await s.deduction(), [["2026-10-12", "18000"]]);
  assert.equal((await s.call("irpf.deductions", { year: 2026 })).rows[0].note,
    "В счёте клиенту: брутто — расход вычитается, возмещение — доход по оплате счёта (ждёт бухгалтера).");
  assert.deepEqual(await s.received(), [["purchase:tool", "2026-10-12", "18000"]]);
  assert.equal(await s.answers(), before);
  assert.deepEqual(await s.issues(), []);
  // Another way: «Вернуть» and mark again, as before.
  assert.deepEqual((await s.call("expenses.revertCompensation", key)).compensation, { state: "due", clientId: "client" });
  await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  assert.deepEqual(await s.received(), [["purchase:tool", "2026-10-12", "18000"], ["compensation:purchase:tool", "2026-10-28", "-18000"]]);
});

test("срез 19: «отдельным платежом 28.10.2026» — 180,00 и −180,00 на 28.10.2026; без входящего платежа клиента — предупреждение в строке и в квартале", async t => {
  const s = await stand(t, [{ id: "p2", date: "2026-10-29", amount: "180.00" }]);
  const marked = await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  assert.deepEqual([marked.compensation, marked.compensationNote, marked.compensationWarning], [
    { state: "settled", clientId: "client", settledOn: "2026-10-28", automatic: false },
    "отдельным платежом 28.10.2026 — расход уменьшен на 180,00 €", warning]);
  assert.deepEqual(await s.received(), [["purchase:tool", "2026-10-12", "18000"], ["compensation:purchase:tool", "2026-10-28", "-18000"]]);
  assert.deepEqual(await s.deduction(), [["2026-10-12", "0"]]);
  assert.deepEqual(await s.issues(), [`Трата SYNTHCLOUD LTD от 12.10.2026 возмещена отдельным платежом 28.10.2026: ${warning}.`]);
  // Reads write nothing.
  const db = s.bb.storage.database() as any;
  const changes = () => Number(db.prepare("SELECT total_changes() AS n").get().n);
  const at = changes();
  await s.row();
  await s.call("spainTax.quarter", { year: 2026, quarter: 4 });
  await s.call("expenses.compensationChoices", key);
  assert.equal(changes(), at);
  // The incoming operation named: no warning.
  await s.call("expenses.revertCompensation", key);
  const named = await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-29", receipt: { account: s.account, operationId: "p2" } });
  assert.deepEqual([named.compensation.receipt, named.compensationWarning], [{ account: s.account, operationId: "p2" }, null]);
  await s.call("expenses.revertCompensation", key);
  await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  // The client's 180,00 € of 29.10.2026 linked as its money beyond invoices: no warning anywhere.
  await s.pay("p2", []);
  assert.equal((await s.row()).compensationWarning, null);
  assert.deepEqual(await s.issues(), []);
});

test("срез 19: отметка без способа — отказ словами; «в счёте» — только счёт этого клиента; архивный счёт выбирается наравне", async t => {
  const s = await stand(t);
  await assert.rejects(s.call("expenses.settleCompensation", { ...key, on: "2026-10-28" }),
    { code: "invalid", message: "Выберите, как возмещена трата: «В составе счёта клиенту» или «Отдельным платежом»." });
  await assert.rejects(s.call("expenses.settleCompensation", { ...key, way: "invoice", on: "2026-10-28", invoice: { contractId: "deal", month: "2026-07" } }),
    { code: "not_found", message: "Счёт клиенту за этот месяц не найден: выберите счёт договора этого клиента." });
  assert.equal((await s.row()).compensation.state, "due");
  // An invoice carried over from the archive (one line, no breakdown): offered and accepted as Ledger's own.
  await s.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, importedArchive: legacyArchive });
  seedInvoices(s.bb.storage.database() as unknown as ImportDatabase, "deal", s.account, "mactower", { issued: [], imported: [{ number: 9, period: "2026-09", minor: "90000" }], payments: [] });
  assert.deepEqual((await s.call("expenses.compensationChoices", key)).invoices.map((row: any) => [row.month, row.number, row.source, row.paidOn]),
    [["2026-09", "9", "imported", null], ["2026-10", "DEAL/2026/1", "manual", "2026-10-28"]]);
  const marked = await s.call("expenses.settleCompensation", { ...key, way: "invoice", on: "2026-10-28", invoice: { contractId: "deal", month: "2026-09" } });
  assert.equal(marked.compensationNote, "в счёте № 9 за 09.2026 — расход вычитается, возмещение в доходе счёта");
  assert.deepEqual(await s.received(), [["purchase:tool", "2026-10-12", "18000"]]);
});

// Review of small slice 19: the invoice must exist on the day of the reimbursement — one issued later cannot hold it. An
// invoice of an earlier month than the expense stays possible (by design: the browser scenario offers October's for November).
test("срез 19, хвост: счёт за 11.2026, выставленный 20.11, при возмещении 28.10 — отказ; выставленный 27.10 за 10.2026 — как прежде", async t => {
  const s = await stand(t);
  await s.issue("2026-11-20", [{ description: "Work November", minor: "50000" }], { period: "2026-11" });
  await assert.rejects(s.call("expenses.settleCompensation", { ...key, way: "invoice", on: "2026-10-28", invoice: { contractId: "deal", month: "2026-11" } }),
    { code: "conflict", message: "Счёт № DEAL/2026/2 за 11.2026 выставлен 20.11.2026 — позже дня возмещения 28.10.2026: выберите счёт, выставленный до этого дня." });
  assert.equal((await s.row()).compensation.state, "due");
  // Reimbursed on 20.11 or later — accepted.
  assert.equal((await s.call("expenses.settleCompensation", { ...key, way: "invoice", on: "2026-11-20", invoice: { contractId: "deal", month: "2026-11" } }))
    .compensation.state, "settled");
});

// Review of money pass 2, item 1: a second invoice of the same month issued later (05.11) does not hide the first (27.10) —
// a reimbursement of 28.10 in October's invoice is accepted.
test("срез 19, хвост: два счёта за 10.2026 (27.10 и 05.11) — возмещение 28.10 в составе счёта за 10.2026 принято", async t => {
  const s = await stand(t);
  await s.issue("2026-11-05", [{ description: "Work October, extra", minor: "20000" }], { period: "2026-10" });
  const marked = await s.call("expenses.settleCompensation", { ...key, way: "invoice", on: "2026-10-28", invoice: { contractId: "deal", month: "2026-10" } });
  assert.deepEqual(marked.compensation, { state: "settled", clientId: "client", settledOn: "2026-10-28", invoice: { contractId: "deal", month: "2026-10" }, automatic: false });
});

test("срез 19: прежняя отметка без поля и без счёта читается как «отдельным платежом», ответы те же, хранится так же", async t => {
  const s = await stand(t);
  const db = s.bb.storage.database() as any;
  const body = () => db.prepare("SELECT body FROM ledger_expense_marks WHERE project_id=? AND expense_id=?").get("_general", "tool")?.body;
  await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  const marked = await s.answers();
  const stored = body();
  assert.equal(stored, JSON.stringify({ compensation: { state: "settled", clientId: "client", settledOn: "2026-10-28" } }));
  await s.call("expenses.revertCompensation", key);
  // The body an earlier build wrote for «Компенсировано» on 28.10.2026, put back as it was.
  db.prepare("UPDATE ledger_expense_marks SET body=? WHERE project_id=? AND expense_id=?")
    .run(JSON.stringify({ compensation: { state: "settled", clientId: "client", settledOn: "2026-10-28" } }), "_general", "tool");
  assert.equal(await s.answers(), marked);
  assert.equal((await s.row()).compensationNote, "отдельным платежом 28.10.2026 — расход уменьшен на 180,00 €");
});

test("срез 19, проверка 1: предупреждение — сомнение в отметке, не пропуск в расчёте: находка в квартале есть, «complete» и подпись обязательства не меняются", async t => {
  const s = await stand(t);
  // The activity starts with the quarter: no carry from an earlier 303 — the quarter is complete by itself.
  (s.bb.storage.database() as any).prepare("INSERT INTO ledger_tax_planning_profiles (id, taxpayer_id, family, body) VALUES (?, ?, ?, ?)").run("irpf-1", "biz", "irpf",
    JSON.stringify({ id: "irpf-1", taxpayerId: "biz", startsOn: "2026-10-01", endsBefore: null,
      regime: { rule: "irpf-direct", territory: "common", method: "simplified", activity: "professional" },
      verification: { checkedOn: "2026-10-01", gestor: "Синтетическая gestoría", reference: "Modelo 036" } }));
  const quarter = async () => {
    const view = await s.call("spainTax.quarter", { year: 2026, quarter: 4 });
    const envelope = (await s.call("cashflow.view")).spain.envelopes.find((row: any) => row.id === "taxes");
    return { complete: view.complete, issues: view.issues, line: envelope.lines.find((row: any) => row.label.startsWith("IVA 303"))?.label ?? null };
  };
  const before = await quarter();
  assert.deepEqual(before, { complete: true, issues: [], line: "IVA 303 · IV квартал" });
  await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  const doubt = `Трата SYNTHCLOUD LTD от 12.10.2026 возмещена отдельным платежом 28.10.2026: ${warning}.`;
  assert.deepEqual(await quarter(), { complete: true, issues: [doubt], line: "IVA 303 · IV квартал" });
  // Any other finding still makes the estimate incomplete: an issued invoice of a month's calculation without its issue day.
  const db = s.bb.storage.database() as any;
  const calculation = { kind: "calculated_direct", month: "2026-11", contractId: "deal", versionId: "deal-v1", currency: "EUR", lines: [], compensations: [],
    servicesMinor: "0", compensationMinor: "0", totalMinor: "0" };
  db.prepare("INSERT INTO ledger_billing_versions VALUES (?, ?, ?, ?)").run("deal", "2026-11", 1, JSON.stringify({ contractId: "deal", month: "2026-11", version: 1,
    calculation, digest: createHash("sha256").update(JSON.stringify(calculation)).digest("hex"), closedBy: "ledger-owner", closedAt: "2026-11-30T09:00:00.000Z",
    confirmationId: null }));
  db.prepare("INSERT INTO ledger_billing_documents VALUES (?, ?, ?, ?, ?, ?)").run("deal", "2026-11", 1, 1, JSON.stringify({ kind: "issued" }), Buffer.from("%PDF"));
  assert.deepEqual(await quarter(), { complete: false,
    issues: ["Счёт за 2026-11 по договору deal: нет суммы или даты выпуска.", doubt], line: "IVA 303 · IV квартал · оценка неполная" });
});

/** The stand of 20.01.2027 with the activity from 01.10.2026 (no carry): IV quarter 2026 complete, books posted. */
async function lateStand(t: TestContext) {
  const s = await stand(t, [], "2027-01-20T10:00:00Z");
  (s.bb.storage.database() as any).prepare("INSERT INTO ledger_tax_planning_profiles (id, taxpayer_id, family, body) VALUES (?, ?, ?, ?)").run("irpf-1", "biz", "irpf",
    JSON.stringify({ id: "irpf-1", taxpayerId: "biz", startsOn: "2026-10-01", endsBefore: null,
      regime: { rule: "irpf-direct", territory: "common", method: "simplified", activity: "professional" },
      verification: { checkedOn: "2026-10-01", gestor: "Синтетическая gestoría", reference: "Modelo 036" } }));
  await s.received();
  const q4 = async () => {
    const view = await s.call("spainTax.quarter", { year: 2026, quarter: 4 });
    return { composition: JSON.stringify([view.rows, view.boxes, view.resultMinor, view.form349]), complete: view.complete, issues: view.issues };
  };
  const dry = async () => (await s.call("periods.dry", { year: 2026, quarter: 4, after: null, limit: 20 })).lines.map((line: any) => line.text);
  const deductions = async () => (await s.call("irpf.deductions", { year: 2026 })).quarters[3].expensesMinor;
  return { ...s, q4, dry, deductions };
}
const doubt = `Трата SYNTHCLOUD LTD от 12.10.2026 возмещена отдельным платежом 28.10.2026: ${warning}.`;

test("срез 19, проверка 1: предупреждение не находка стража «Периодов» и не мешает закрытию квартала", async t => {
  const s = await lateStand(t);
  await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  await s.received();
  assert.deepEqual((await s.q4()).issues, [doubt]);
  assert.deepEqual(await s.call("periods.check"), { ok: true, findings: [] });
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  // The composition with the mark (IRPF deductions net 0) and no line about the doubt.
  assert.deepEqual([preview.fixed, preview.warnings], [["Состав 303: продажи — 1, база 1 000,00 €, IVA 0,00 €; покупки — 1, база 180,00 €, IVA 37,80 €",
    "Вычеты IRPF: строк 1 — 0,00 €", "Доход квартала (IRPF): строк 1 — 1 000,00 €"], []]);
  assert.deepEqual(await s.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: preview.token }), { changed: true });
  assert.deepEqual(await s.call("periods.check"), { ok: true, findings: [] });
});

// As it is now (2d431b07 + slice 19), named, not changed: a filed 303 shows the findings of its day; a quarter closed
// without filing reads live.
test("срез 19, проверка: поданный 303 — состав не меняется; предупреждение после подачи не появляется, бывшее на день подачи остаётся", async t => {
  const s = await lateStand(t);
  await recordFiling(s.call, "303", 2026, 4, "2027-01-20");
  const filed = await s.q4();
  assert.deepEqual([filed.complete, filed.issues, await s.deductions()], [true, [], "18000"]);
  await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  const marked = await s.q4();
  assert.equal(marked.composition, filed.composition);
  // No warning after the filing day; IRPF of the quarter (130 not filed here) takes the mark, the gate writes nothing.
  assert.deepEqual([marked.complete, marked.issues, await s.deductions(), await s.dry()], [true, [], "0", []]);
});

test("срез 19, проверка: отметка до подачи — предупреждение в поданном 303 остаётся, как было на день подачи, даже после «Вернуть»", async t => {
  const s = await lateStand(t);
  await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  await recordFiling(s.call, "303", 2026, 4, "2027-01-20");
  assert.deepEqual((await s.q4()).issues, [doubt]);
  await s.call("expenses.revertCompensation", key);
  assert.deepEqual([(await s.q4()).issues, await s.deductions()], [[doubt], "18000"]);
});

test("срез 19, проверка: квартал закрыт без подачи — отметка после закрытия пишет «отказал бы», а предупреждение появляется в квартале (живое чтение)", async t => {
  const s = await lateStand(t);
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: preview.token });
  const closed = await s.q4();
  assert.deepEqual([closed.complete, closed.issues], [true, []]);
  await s.call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-28" });
  const marked = await s.q4();
  assert.equal(marked.composition, closed.composition);
  assert.deepEqual([marked.complete, marked.issues, await s.deductions(), await s.dry()], [true, [doubt], "0",
    ["IV квартал 2026 закрыт владельцем 20.01.2027: отметка компенсации датой 12.10.2026 не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с 01.01.2027)."]]);
});
