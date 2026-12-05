// A invoice rectified to zero by parts stands as a voided one (K1c review): one definition — the rectifying invoices take
// its whole total — for the month's state, the compensations, the documents and the invoice's state. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { monthInvoiced, monthStates } from "../../src/adapters/bb/billing/month-state.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { closedMonth, invoiceOfMonth } from "./stand.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function rectify(stand: Stand, id: string, lines: { index: number; minor: string }[]) {
  const input = { id: id.slice("manual:".length), on: "2026-12-21", reason: "Исправление", lines };
  return stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
}
const expense = { projectId: "_general", id: "trip-1", supplier: "Синтетический перевозчик", category: "other", date: "2026-11-03",
  minor: "18000", currency: "EUR", basis: "Поездка к клиенту" };

test("7 856 − 1 000 − 6 856: счёт «аннулирован», месяц снова свободен, новый черновик из месяца; аннулировать ещё раз — отказ с текстом", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  const db = bb.storage.database() as unknown as ImportDatabase;
  await stand.startEmptyYear(2026);
  await closedMonth(stand);
  const invoice = await invoiceOfMonth(stand);
  assert.equal(invoice.totalMinor, "785600");
  await rectify(stand, invoice.id, [{ index: 1, minor: "-100000" }]);
  const zero = await rectify(stand, invoice.id, [{ index: 0, minor: "-585468" }, { index: 1, minor: "-100132" }]);
  assert.deepEqual([zero.state, zero.voided], ["void", { id: zero.rectifications[1].id, on: "2026-12-21", reason: "Исправление",
    reference: "DEAL/2026/R/2", amountMinor: "-685600", byRectifications: true }]);
  assert.deepEqual(monthStates(db, "deal").map(row => [row.month, row.state]), [["2026-11", "closed"]]);
  assert.equal(monthInvoiced(db, "deal", "2026-11"), false);
  assert.deepEqual((await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-12" })).invoicesToIssue,
    [{ month: "2026-11", version: 1 }]);
  const again = await call("invoices.draftFromMonth", { requestId: randomUUID(), contractId: "deal", month: "2026-11" });
  assert.deepEqual(again.lines.map((line: any) => line.minor), ["585468"]);
  const id = invoice.id.slice("manual:".length);
  await assert.rejects(call("invoices.previewVoid", { id, on: "2026-12-21", reason: "Ещё раз" }),
    { code: "conflict", message: "Счёт уже исправлен до нуля: аннулировать нечего." });
  await assert.rejects(call("invoices.previewDocument", { invoiceId: invoice.id, kind: "act", on: "2026-12-21" }),
    { code: "conflict", message: "Счёт аннулирован: новых документов при нём нет, квитанции остаются." });
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "0", advanceMinor: "0" }]);
  assert.equal((await call("settlements.check")).ok, true);
});

test("компенсация: счёт исправлен до нуля частями — расход снова «к компенсации»; полное аннулирование — тоже", async t => {
  const stand = await settlementStand(t, []);
  const { call } = stand;
  await call("expenses.create", { expense, clientId: "client" });
  await call("expenses.create", { expense: { ...expense, id: "trip-2" }, clientId: "client" });
  const mark = async (id: string) => (await call("expenses.compensationLedger", { year: 2026 })).rows.find((row: any) => row.expense.id === id).compensation;
  const parts = await stand.issue("2026-12-04", [{ description: "Работы", minor: "100000" },
    { description: "Компенсация поездки", minor: "18000", compensation: { projectId: "_general", expenseId: "trip-1" } }], { period: "2026-11" });
  assert.equal((await mark("trip-1")).state, "invoiced");
  await rectify(stand, parts.id, [{ index: 0, minor: "-100000" }]);
  assert.equal((await mark("trip-1")).state, "invoiced");
  await rectify(stand, parts.id, [{ index: 1, minor: "-18000" }]);
  assert.deepEqual(await mark("trip-1"), { state: "due", clientId: "client" });
  const whole = await stand.issue("2026-12-05", [{ description: "Компенсация", minor: "18000", compensation: { projectId: "_general", expenseId: "trip-2" } }],
    { period: "2026-11" });
  assert.equal((await mark("trip-2")).state, "invoiced");
  const input = { id: whole.id.slice("manual:".length), on: "2026-12-21", reason: "Ошибка" };
  await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewVoid", input)).token });
  assert.deepEqual(await mark("trip-2"), { state: "due", clientId: "client" });
});
