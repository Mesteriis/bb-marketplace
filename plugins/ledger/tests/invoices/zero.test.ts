// A invoice rectified to zero by parts stands as a voided one (K1c review): one definition — the rectifying invoices take
// its whole total — for the month's state, the compensations, the documents and the invoice's state. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { monthInvoiced, monthStates } from "../../src/adapters/bb/billing/month-state.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { manualInvoiceClaim } from "../../src/adapters/bb/invoices/claims.ts";
import { invoiceCounts } from "../../src/adapters/bb/settlements/receivables.ts";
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

/**
 * Every consumer of «is this invoice in force» for an invoice taken to zero by one void and by parts: the same answer.
 * Consumers: the invoice's state, the month's state (monthStates), the compensation mark (compensationLedger), the
 * expense's claim (manualInvoiceClaim → a new draft, the month's close), a new draft from the month, documents at the
 * invoice, open invoices for a payment, the overview's invoices by payment (invoiceCounts), the balance.
 */
test("страж одного определения: счёт, обнулённый аннулированием и частями, — каждый потребитель ведёт себя одинаково", async t => {
  const observe = async (st: any, mode: "void" | "parts") => {
    const stand = await settlementStand(st, [], "2026-12-21T10:00:00Z");
    const { call, bb } = stand;
    const db = bb.storage.database() as unknown as ImportDatabase;
    await stand.startEmptyYear(2026);
    await closedMonth(stand);
    await call("expenses.create", { expense, clientId: "client" });
    const made = await call("invoices.draftFromMonth", { requestId: randomUUID(), contractId: "deal", month: "2026-11" });
    const id = made.id.slice("manual:".length);
    await call("invoices.updateDraft", { id, expectedRevision: 1, fields: { clientId: "client", contractId: "deal", issuedOn: "2026-12-01",
      period: "2026-11", currency: "EUR", note: "", lines: [
        { kind: "calculation", description: "Расчёт за 11.2026", minor: "585468", vat: "client", calculation: { month: "2026-11", version: 1 } },
        { kind: "compensation", description: "Компенсация поездки", minor: "18000", vat: "client", compensation: { projectId: "_general", expenseId: "trip-1" } },
      ] } });
    const invoice = await call("invoices.issue", { id, confirmation: (await call("invoices.previewIssue", { id })).token });
    if (mode === "void") {
      const input = { id, on: "2026-12-21", reason: "Ошибка" };
      await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewVoid", input)).token });
    } else {
      await rectify(stand, invoice.id, [{ index: 0, minor: "-585468" }]);
      await rectify(stand, invoice.id, [{ index: 1, minor: "-18000" }]);
    }
    // Read-only consumers first; then the ones that write (a new draft holds the month and the expense as a draft).
    const state = (await call("invoices.list", { contractId: "deal" })).find((row: any) => row.id === invoice.id).state;
    const month = monthStates(db, "deal").map(row => row.state);
    const mark = (await call("expenses.compensationLedger", { year: 2026 })).rows.find((row: any) => row.expense.id === "trip-1").compensation.state;
    const claim = manualInvoiceClaim(db, { projectId: "_general", expenseId: "trip-1" });
    const document = await call("invoices.previewDocument", { invoiceId: invoice.id, kind: "act", on: "2026-12-21" }).then(() => "ok", (error: Error) => error.message);
    const open = (await call("settlements.openInvoices", { clientId: "client", contractId: "deal" })).map((row: any) => row.invoiceId);
    const counts = invoiceCounts(db, { clientId: "client", contractId: "deal" });
    const balance = (await call("settlements.balances")).map((row: any) => row.minor);
    const fromMonth = await call("invoices.draftFromMonth", { requestId: randomUUID(), contractId: "deal", month: "2026-11" }).then(() => "ok", (error: Error) => error.message);
    const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", issuedOn: "2026-12-21",
      period: null, currency: "EUR", note: "", lines: [{ description: "Компенсация", minor: "18000", vat: "client", compensation: { projectId: "_general", expenseId: "trip-1" } }] } })
      .then((row: any) => row.state, (error: Error) => error.message);
    return { state, month, mark, claim, draft, fromMonth, document, open, counts, balance };
  };
  const expected = { state: "void", month: ["closed"], mark: "due", claim: null, draft: "draft", fromMonth: "ok",
    document: "Счёт аннулирован: новых документов при нём нет, квитанции остаются.", open: [], counts: { paid: 0, partial: 0, unpaid: 0 }, balance: ["0"] };
  await t.test("аннулирование", async st => assert.deepEqual(await observe(st, "void"), expected));
  await t.test("исправления частями", async st => assert.deepEqual(await observe(st, "parts"), expected));
});
