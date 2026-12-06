// Tax audit, Russia (НК РФ ст. 225, 226 п. 3 — cumulative to date): a payslip that states a corrected, lower «Общий
// облагаемый доход» is read as the base to date, and the year «требует сверки» — the fall itself proves neither a refund nor
// a wrong document.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ndflYear } from "../../src/core/russia-tax/ndfl.ts";

test("N: январь 100 000 ₽ (удержано 13 000), февраль — исправлено до 90 000 ₽, начислено 0 — база 90 000, налог 11 700, возврат 1 300, нужна сверка", () => {
  const view = ndflYear({ year: 2026, today: "2026-03-05", status: "resident", remote: true, startMonth: "2026-01", months: [
    { month: "2026-01", accruedMinor: "10000000", ndflMinor: "1300000", document: "Листок 01", taxableYtdMinor: "10000000" },
    { month: "2026-02", accruedMinor: "0", ndflMinor: "0", document: "Листок 02", taxableYtdMinor: "9000000" },
  ] });
  assert.deepEqual([view.baseMinor, view.taxMinor, view.differenceMinor, view.result, view.complete], ["9000000", "1170000", "-130000", "возврат", false]);
  assert.deepEqual(view.months.map(row => [row.month, row.baseMinor, row.baseFrom]), [["2026-01", "10000000", "taxable"], ["2026-02", "-1000000", "taxable"]]);
  assert.ok(view.issues.includes("Нужна сверка: «Общий облагаемый доход» в листке 02.2026 меньше прежнего (100 000,00 ₽ → 90 000,00 ₽) — корректировка базы; проверьте документ работодателя, возврат по ней не доказан."));
});

test("контрольные границы шкалы 13–22 %: 2,4 / 5 / 20 / 50 / 51 млн ₽ — 312 000 / 702 000 / 3 402 000 / 9 402 000 / 9 622 000 ₽", () => {
  const tax = (rub: number) => ndflYear({ year: 2026, today: "2027-01-10", status: "resident", remote: true, startMonth: "2026-12",
    months: [{ month: "2026-12", accruedMinor: String(rub * 100), ndflMinor: "0", document: null, taxableYtdMinor: String(rub * 100) }] }).taxMinor;
  assert.deepEqual([2_400_000, 5_000_000, 20_000_000, 50_000_000, 51_000_000].map(tax), ["31200000", "70200000", "340200000", "940200000", "962200000"]);
});
