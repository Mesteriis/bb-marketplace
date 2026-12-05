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
  const invoice = await issue("81", "2026-12-04", [{ description: "Работы", minor: "100000" },
    { description: "Компенсация поездки", minor: "18000", compensation: { projectId: "_general", expenseId: "trip-1" } }], { period: "2026-11" });
  assert.deepEqual(await mark(), { state: "invoiced", clientId: "client", invoice: { contractId: "deal", month: "2026-11" } });
  await assert.rejects(call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", number: "82",
    issuedOn: "2026-12-05", period: null, currency: "EUR", note: "",
    lines: [{ description: "Ещё раз", minor: "18000", vat: "client", compensation: { projectId: "_general", expenseId: "trip-1" } }] } }),
  { code: "conflict", message: "Расход уже включён в другой расчёт или счёт." });
  await pay("r1", [{ invoiceId: invoice.id, minor: "118000" }]);
  assert.deepEqual(await mark(), { state: "settled", clientId: "client", settledOn: "2026-12-12",
    invoice: { contractId: "deal", month: "2026-11" }, automatic: true });
});
