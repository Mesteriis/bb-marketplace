import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "./fixture.ts";

const expense = { projectId: "_general", id: "trip-1", supplier: "Синтетический перевозчик", category: "other", date: "2026-11-03",
  minor: "18000", currency: "EUR", basis: "Поездка к клиенту" };

test("ручной счёт с расходом «к компенсации»: расход выставлен, после полной оплаты закрыт автоматически датой оплаты; второй раз не выставить", async t => {
  const { call, issue, pay } = await settlementStand(t, [{ id: "r1", date: "2026-12-12", amount: "1180.00" }]);
  await call("expenses.create", { expense, clientId: "client" });
  const mark = async () => (await call("expenses.compensationLedger", { year: 2026 })).rows
    .find((row: any) => row.expense.id === expense.id).compensation;
  const invoice = await issue("2026-12-04", [{ description: "Работы", minor: "100000" },
    { description: "Компенсация поездки", minor: "18000", compensation: { projectId: "_general", expenseId: "trip-1" } }], { period: "2026-11" });
  assert.deepEqual(await mark(), { state: "invoiced", clientId: "client", invoice: { contractId: "deal", month: "2026-11" } });
  await assert.rejects(call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", 
    issuedOn: "2026-12-05", period: null, currency: "EUR", note: "",
    lines: [{ description: "Ещё раз", minor: "18000", vat: "client", compensation: { projectId: "_general", expenseId: "trip-1" } }] } }),
  { code: "conflict", message: "Расход уже включён в другой расчёт или счёт." });
  await pay("r1", [{ invoiceId: invoice.id, minor: "118000" }]);
  assert.deepEqual(await mark(), { state: "settled", clientId: "client", settledOn: "2026-12-12",
    invoice: { contractId: "deal", month: "2026-11" }, automatic: true });
});

test("аудит K1-5: строка компенсации — только расход «к компенсации» этого клиента, в валюте счёта, на его сумму; чужой расход 900 € — отказ", async t => {
  const { call, issue } = await settlementStand(t, []);
  await call("registry.add", { kind: "client", id: "client2", businessId: "biz", name: "Второй клиент", country: "DE", taxId: "DE888888888",
    taxKind: "eu_business", address: "Beispielweg 2, 10117 Berlin" });
  await call("expenses.create", { expense: { ...expense, id: "b-900", minor: "90000" }, clientId: "client2" });
  await call("expenses.create", { expense: { ...expense, id: "a-180" }, clientId: "client" });
  await call("expenses.create", { expense: { ...expense, id: "a-usd", currency: "USD" }, clientId: "client" });
  await call("expenses.create", { expense: { ...expense, id: "none" }, clientId: null });
  const line = (expenseId: string, minor: string) => [{ description: "Компенсация", minor, compensation: { projectId: "_general", expenseId } }];
  await assert.rejects(issue("2026-12-04", line("b-900", "100")), { code: "invalid", message: "Расход не отмечен «к компенсации» клиентом этого счёта." });
  await assert.rejects(issue("2026-12-04", line("none", "18000")), { code: "invalid", message: "Расход не отмечен «к компенсации» клиентом этого счёта." });
  await assert.rejects(issue("2026-12-04", line("a-usd", "18000")), { code: "invalid", message: "Валюта расхода (USD) отличается от валюты счёта (EUR)." });
  await assert.rejects(issue("2026-12-04", line("a-180", "100")), { code: "invalid",
    message: "Строка компенсации — на всю сумму расхода (180,00 EUR): частичная компенсация не поддерживается." });
  const ok = await issue("2026-12-04", line("a-180", "18000"));
  assert.equal(ok.totalMinor, "18000");
  const marks = (await call("expenses.compensationLedger", { year: 2026 })).rows;
  assert.deepEqual(marks.filter((row: any) => row.expense.id === "b-900").map((row: any) => row.compensation.state), ["due"]);
});

test("аудит K1-7: счёт 100 € услуг + 180 € компенсации, компенсация снята исправлением — расход снова «к компенсации», акт после исправления — 100 €", async t => {
  const { call, issue, pay } = await settlementStand(t, [{ id: "r1", date: "2026-12-12", amount: "100.00" }]);
  await call("expenses.create", { expense, clientId: "client" });
  const mark = async () => (await call("expenses.compensationLedger", { year: 2026 })).rows.find((row: any) => row.expense.id === expense.id).compensation.state;
  const invoice = await issue("2026-12-04", [{ description: "Работы", minor: "10000" },
    { description: "Компенсация поездки", minor: "18000", compensation: { projectId: "_general", expenseId: "trip-1" } }], { period: "2026-11" });
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Гостиница снята", lines: [{ index: 1, minor: "-18000" }] };
  await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  assert.equal(await mark(), "due");
  const act = await call("invoices.previewDocument", { invoiceId: invoice.id, kind: "act", on: "2026-12-21" });
  assert.deepEqual([act.content.totalMinor, act.content.lines], ["10000", [{ description: "Работы", minor: "10000" }]]);
  await assert.rejects(call("invoices.previewDocument", { invoiceId: invoice.id, kind: "compensations", on: "2026-12-21" }),
    { code: "invalid", message: "В счёте нет строк компенсации расходов." });
  await pay("r1", [{ invoiceId: invoice.id, minor: "10000" }]);
  assert.equal(await mark(), "due");
  const again = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", issuedOn: "2026-12-21",
    period: null, currency: "EUR", note: "", lines: [{ description: "Компенсация", minor: "18000", vat: "client", compensation: { projectId: "_general", expenseId: "trip-1" } }] } });
  assert.equal(again.state, "draft");
});
