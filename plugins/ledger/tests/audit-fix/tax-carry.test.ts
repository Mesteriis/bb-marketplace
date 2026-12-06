// Audit (installed version) № 2: an unpaid tax does not vanish at the turn of the year or the quarter.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import type { VatQuarterView } from "../../src/core/spain-tax/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
async function stand(t: TestContext, now: string, period = "2026-12") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { bb, rpc, unlock } = await setup(t);
  let token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  bb.storage.database().prepare(`INSERT INTO imported_invoices VALUES ('arch', 2026, 7, ?, 'EUR', '100000', x'00', 'h', x'00', 'p')`).run(period);
  // Only the clock moves, then a new session (the old one expires with the jump).
  const clock = async (at: string) => {
    t.mock.timers.setTime(new Date(at).getTime());
    token = await unlock();
  };
  return { bb, call, clock };
}
const taxRows = (view: BudgetMonthView) => view.ES.mandatory.rows.filter(row => row.kind === "tax").map(row => [row.key, row.minor, row.status]);
const taxEnvelope = (view: CashflowView) => view.spain.envelopes.find(row => row.id === "taxes")!;

test("303 IV квартала 210 € к 01.02.2027 (30.01 — суббота): 31.12 и 02.01 одинаково в февральском бюджете, пока не оплачено", async t => {
  const { call, clock } = await stand(t, "2026-12-31T10:00:00Z");
  const q4 = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.equal(q4.resultMinor, "21000");
  const before = await call<BudgetMonthView>("budget.month", { month: "2027-02" });
  assert.deepEqual(taxRows(before).filter(row => String(row[0]).startsWith("303:")), [["303:2027-02-01", "21000", "expected"]]);
  assert.ok(taxEnvelope(await call<CashflowView>("cashflow.view")).lines.some(line => line.minor === "21000"));

  await clock("2027-01-02T10:00:00Z");
  const after = await call<BudgetMonthView>("budget.month", { month: "2027-02" });
  assert.deepEqual(taxRows(after).filter(row => String(row[0]).startsWith("303:")), [["303:2027-02-01", "21000", "expected"]]);
  assert.ok(taxEnvelope(await call<CashflowView>("cashflow.view")).lines.some(line => line.minor === "21000"));
  assert.equal((await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 })).resultMinor, "21000");

  // Past its deadline and still unpaid: overdue, carried to the month of today.
  await clock("2027-02-10T10:00:00Z");
  const february = await call<BudgetMonthView>("budget.month", { month: "2027-02" });
  assert.deepEqual(taxRows(february).filter(row => String(row[0]).startsWith("303:")), [["303:2027-02-01", "21000", "overdue"]]);
});

test("смена квартала: 303 III квартала к 20.10 остаётся 01.10 и 15.10", async t => {
  const { call, clock } = await stand(t, "2026-09-30T10:00:00Z", "2026-09");
  const rows = async (month: string) => taxRows(await call<BudgetMonthView>("budget.month", { month })).filter(row => String(row[0]).startsWith("303:"));
  assert.deepEqual(await rows("2026-10"), [["303:2026-10-20", "21000", "expected"]]);
  await clock("2026-10-01T10:00:00Z");
  assert.deepEqual(await rows("2026-10"), [["303:2026-10-20", "21000", "expected"]]);
  // Madrid's civil day: 31.12 23:30 UTC is already 01.01 there — the same as any other source of «today».
  await clock("2026-10-15T22:30:00Z");
  assert.deepEqual(await rows("2026-10"), [["303:2026-10-20", "21000", "expected"]]);
});

import { mandatoryMonth } from "../../src/core/budget/mandatory.ts";
import { annual as annualDue, dues as settledDues, quarterly as quarterDue } from "../review2/dues.ts";
import { categoryList } from "../../src/core/personal/categories.ts";

test("130 прошлого года после 30.01 и 100 после 30.06: не оплачено — просрочено в месяце сегодняшнего дня", () => {
  const categories = categoryList([]);
  const taxes = settledDues([quarterDue("130", 2026, 4, "2027-01-30", "45000"), annualDue(2026, "100000")]);
  const month = (value: string, today: string) => mandatoryMonth({ month: value, today, categories, recurring: [], taxes, credits: [] })
    .ES.rows.map(row => [row.key, row.minor, row.status]);
  assert.deepEqual(month("2027-02", "2027-02-05"), [["130:2027-01-30", "45000", "overdue"]]);
  // A month that is not today's keeps only its own deadlines.
  assert.deepEqual(month("2027-03", "2027-02-05"), []);
  assert.deepEqual(month("2027-07", "2027-07-10"), [["130:2027-01-30", "45000", "overdue"], ["100:2026:1", "60000", "overdue"]]);
  // Paid: not carried.
  const paid = taxes.map(row => row.key === "100:2026:1" ? { ...row, status: "paid" as const } : row);
  assert.deepEqual(mandatoryMonth({ month: "2027-07", today: "2027-07-10", categories, recurring: [], taxes: paid, credits: [] }).ES.rows.map(row => row.key),
    ["130:2027-01-30"]);
});
