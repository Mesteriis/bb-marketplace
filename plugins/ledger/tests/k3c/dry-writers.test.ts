// K3c-1, move 2: every autónomo writer in dry mode leaves its line «отказал бы» for a day of a quarter closed without
// filing — one write, one line: a repeat of the same request (a double click) leaves none more. Synthetic data; the
// answers are as before (the writers' own tests stay green). Literals by hand.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { dryLines } from "../../src/adapters/bb/periods/dry.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const actions = (s: Stand) => dryLines(s.bb.storage.database() as any).map(row => `${row.action} ${row.day}`);
const purchase = { projectId: "_general", supplier: "SYNTHTOOLS SL", category: "other", minor: "24200", currency: "EUR", basis: "Licencia (sintética)",
  vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } };
const version = (from: string) => ({ scope: "date", from, until: null, appliedFrom: null, unitLimitMinor: "60000", annualCapMinor: "2500000",
  source: "Синтетика: решение владельца", setBy: "owner", priority: 1, priorityBasis: "Синтетика: письмо gestoría", sphere: { groups: null, condition: "new" } });

/** III with an invoice of 1 000,00 + IVA paid on 10.09 (receipt r1, 1 210,00), closed without filing on 05.10.2026. */
async function closedThird(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-09-10", amount: "1500.00" }], "2026-08-05T10:00:00Z");
  const invoice = await s.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-10-05");
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  return { s, invoice };
}

test("расход: перенос даты и его повтор — строки обоих дней; правка без переноса — строка правки; запрос компенсации — нет", async t => {
  const { s } = await closedThird(t);
  await s.call("expenses.create", { clientId: null, expense: { ...purchase, id: "e1", date: "2026-09-10" } });
  const edit = { projectId: "_general", expenseId: "e1", clientId: null, expense: { ...purchase, id: "e1", date: "2026-09-12" } };
  await s.call("expenses.update", edit);
  await s.call("expenses.update", edit);
  await s.call("expenses.requestCompensation", { projectId: "_general", expenseId: "e1", clientId: "client" });
  // 10.09 → 12.09 is a move of the date inside the closed III: refused for both days (K3c-1 review, item 3).
  await s.call("expenses.update", { ...edit, expense: { ...edit.expense, basis: "Licencia (исправлено)" } });
  // A request of compensation (due) changes no IRPF or IVA of the closed date: no line (item 4).
  assert.deepEqual(actions(s), ["expense.create 2026-09-10", "expense.move 2026-09-10", "expense.move 2026-09-12", "expense.edit 2026-09-12"]);
});

test("маршруты агента: expense_create и expense_save; повтор сохранения — без новой строки", async t => {
  const { s } = await closedThird(t);
  const expense = { ...purchase, id: "e2", date: "2026-09-10" };
  await s.call("expense_create", expense);
  await s.call("expense_save", { ...expense, basis: "Factura (исправлено)" });
  await s.call("expense_save", { ...expense, basis: "Factura (исправлено)" });
  await s.call("expense_save", { ...expense, basis: "Factura (исправлено)", date: "2026-11-02" });
  assert.deepEqual(actions(s), ["expense.create 2026-09-10", "expense.edit 2026-09-10", "expense.move 2026-09-10"]);
});

test("классификация: повтор того же решения — без новой строки", async t => {
  const { s } = await closedThird(t);
  await s.call("expenses.create", { clientId: null, expense: { ...purchase, id: "e3", date: "2026-09-10" } });
  const decision = { projectId: "_general", expenseId: "e3", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-3" };
  await s.call("spainTax.classifyInvoice", decision);
  await s.call("spainTax.classifyInvoice", decision);
  assert.deepEqual(actions(s), ["expense.create 2026-09-10", "expense.classify 2026-09-10"]);
});

test("средство: сохранение и удаление; правило порога: сохранение, повтор и удаление", async t => {
  const { s } = await closedThird(t);
  const asset = await s.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-08-20", isNew: true, source: null, costMinor: "45000" });
  await s.call("irpf.removeAsset", { id: asset.asset.id });
  const saved = await s.call("irpf.saveRule", version("2026-08-01"));
  await s.call("irpf.saveRule", version("2026-08-01"));
  await s.call("irpf.removeRule", { id: saved.rule.id });
  assert.deepEqual(actions(s), ["asset.save 2026-08-20", "asset.save 2026-08-20", "rule.save 2026-08-01", "rule.save 2026-08-01"]);
});

test("оплата: привязка и её повтор, отвязка и её повтор, исправление регистра и его повтор — по одной строке", async t => {
  const { s, invoice } = await closedThird(t);
  const account = s.account;
  const request = randomUUID();
  const link = { operation: { account, id: "r1" }, clientId: "client", contractId: "deal", feeMinor: "0", allocations: [{ invoiceId: invoice.id, minor: "121000" }] };
  const token = (await s.call("settlements.previewPayment", link)).token;
  await s.call("settlements.applyPayment", { requestId: request, ...link, confirmation: token });
  await s.call("settlements.applyPayment", { requestId: request, ...link, confirmation: token });
  const unlink = { paymentId: request, on: "2026-09-20", reason: "Не тот" };
  const unlinkRequest = randomUUID();
  const unlinkToken = (await s.call("settlements.previewUnlink", unlink)).token;
  await s.call("settlements.unlink", { requestId: unlinkRequest, ...unlink, confirmation: unlinkToken });
  await s.call("settlements.unlink", { requestId: unlinkRequest, ...unlink, confirmation: unlinkToken });
  const repairRequest = randomUUID();
  const repairToken = (await s.call("settlements.previewRepair", { on: "2026-09-25" })).token;
  await s.call("settlements.repair", { requestId: repairRequest, on: "2026-09-25", confirmation: repairToken });
  await s.call("settlements.repair", { requestId: repairRequest, on: "2026-09-25", confirmation: repairToken });
  assert.deepEqual(actions(s), ["payment.bind 2026-09-10", "payment.date 2026-09-20", "payment.date 2026-09-25"]);
});

const close = async (s: { call: (method: string, input?: object) => Promise<any> }, year: number, quarter: number) => {
  const preview = await s.call("periods.previewCloseQuarter", { year, quarter });
  await s.call("periods.closeQuarter", { year, quarter, confirmation: preview.token });
};

test("зачёт аванса датой закрытого квартала — строка «отказал бы»", async t => {
  const { s, invoice } = await closedThird(t);
  const second = await s.issue("2026-08-10", [{ description: "Консультации", minor: "10000", vat: "domestic" }], {}, false);
  const link = { operation: { account: s.account, id: "r1" }, clientId: "client", contractId: "deal", feeMinor: "0", allocations: [{ invoiceId: invoice.id, minor: "121000" }] };
  await s.call("settlements.applyPayment", { requestId: randomUUID(), ...link, confirmation: (await s.call("settlements.previewPayment", link)).token });
  // 1 500,00 − 1 210,00: an advance of 290,00; 100,00 of it set off against the second invoice on 20.09.
  const offset = { clientId: "client", contractId: "deal", invoiceId: second.id, minor: "10000", on: "2026-09-20" };
  await s.call("settlements.offset", { requestId: randomUUID(), ...offset, confirmation: (await s.call("settlements.previewOffset", offset)).token });
  assert.deepEqual(actions(s).filter(row => row.startsWith("payment.date")), ["payment.date 2026-09-20"]);
});

test("курс счёта в валюте с днём начисления в закрытом квартале — строка «отказал бы»; повтор того же курса — нет", async t => {
  const { fxStand } = await import("../fx-income/fixture.ts");
  const s = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await s.issue("2026-08-03", [{ description: "Backend development, July 2026", minor: "360000" }], "2026-07");
  await close(s, 2026, 3);
  const rate = { invoiceId: invoice.id, rate: "0.92", on: "2026-08-03", source: "Banco de España, tipo vendedor" };
  await s.call("spainTax.setSaleRate", rate);
  await s.call("spainTax.setSaleRate", rate);
  assert.deepEqual(actions(s as any).filter(row => row.startsWith("invoice.rate")), ["invoice.rate 2026-08-03"]);
});

test("прикрепление выпущенного счёта к расчёту месяца датой закрытого квартала — строка «отказал бы»", async t => {
  const { closedMonth } = await import("../invoices/stand.ts");
  const s = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(s);
  await s.startEmptyYear(2026);
  await close(s, 2026, 4);
  await s.call("billing.attach", { contractId: "deal", month: "2026-11", version: 1, kind: "issued", name: "x.pdf", issuedOn: "2026-12-05",
    channel: "Makosh Ledger", reference: "REF", contentBase64: Buffer.from("%PDF-1.4\n%x\n").toString("base64") });
  assert.deepEqual(actions(s).filter(row => row.startsWith("invoice.issue")), ["invoice.issue 2026-12-05"]);
});

test("старая отвязка банка датой закрытого квартала — строка «отказал бы»", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-11-10", amount: "700.00" }], "2026-12-05T10:00:00Z");
  await s.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, importedArchive: "test-archive" });
  (s.bb.storage.database() as any).exec(`INSERT INTO imported_invoices VALUES
    ('test-archive', 2026, 3, '2026-10', 'EUR', '70000', X'7B7D', '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a', X'25504446', 'x')`);
  await s.startSeries();
  const proposal = { clientId: "client", contractId: "deal", operation: { account: s.account, id: "r1" }, invoice: { archive: "test-archive", year: 2026, number: 3 }, feeMinor: "0" };
  await s.call("bank.confirm", { ...proposal, confirmation: (await s.call("bank.propose", proposal)).token, reason: null });
  await close(s, 2026, 4);
  const unlink = { account: s.account, operationId: "r1", on: "2026-12-05", reason: "Платёж по другому счёту" };
  await s.call("settlements.unlinkBank", { requestId: randomUUID(), ...unlink, confirmation: (await s.call("settlements.previewBankUnlink", unlink)).token });
  assert.deepEqual(actions(s).filter(row => row.startsWith("payment.date")), ["payment.date 2026-12-05"]);
});

test("проверка K3c-1, п. 4: отметка без налогового следа (к компенсации, отзыв) — без строки; компенсировано вне счёта в том же году — строка", async t => {
  const { s } = await closedThird(t);
  await s.call("expenses.create", { clientId: null, expense: { ...purchase, id: "e4", date: "2026-09-10" } });
  const key = { projectId: "_general", expenseId: "e4" };
  await s.call("expenses.requestCompensation", { ...key, clientId: "client" });
  await s.call("expenses.withdrawCompensation", key);
  assert.deepEqual(actions(s), ["expense.create 2026-09-10"]);
  await s.call("expenses.requestCompensation", { ...key, clientId: "client" });
  await s.call("expenses.settleCompensation", { ...key, on: "2026-11-20" });
  assert.deepEqual(actions(s), ["expense.create 2026-09-10", "expense.marks 2026-09-10"]);
});

test("проверка K3c-1, п. 5: квартал закрыт в 22:30 UTC 05.10.2026 — в Мадриде уже 00:30 06.10: текст называет 06.10.2026", async t => {
  const s = await settlementStand(t, [], "2026-10-05T22:30:00Z");
  await close(s, 2026, 3);
  await s.call("expenses.create", { clientId: null, expense: { ...purchase, id: "e5", date: "2026-08-14" } });
  assert.deepEqual(dryLines(s.bb.storage.database() as any).map(row => row.text),
    ["III квартал 2026 закрыт владельцем 06.10.2026: расход датой 14.08.2026 не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с 01.10.2026)."]);
});
