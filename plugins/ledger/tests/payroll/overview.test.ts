import assert from "node:assert/strict";
import { test } from "node:test";
import { payrollPending } from "../../src/core/payroll/overview.ts";
import type { PayrollView } from "../../src/core/payroll/contract.ts";

const pay = (number: string, date: string, minor: string, state: PayrollView["months"][number]["payments"][number]["state"], delayDays: number | null) =>
  ({ key: `${number}/${date}/${minor}`, number, date, minor, operation: delayDays === null ? null : { id: number, date }, state, delayDays, manual: false });
const view: PayrollView = {
  today: "2026-12-03",
  months: [
    { month: "2026-12", document: null, status: "missing", payments: [] },
    { month: "2026-11", document: "nov", status: "parsed", payments: [
      pay("1", "2026-11-01", "1000000", "missing", null), pay("2", "2026-11-05", "700000", "late", 20), pay("3", "2026-11-20", "4250000", "expected", null)] },
    { month: "2026-10", document: "oct", status: "parsed", payments: [pay("4", "2026-10-05", "4250000", "late", 13), pay("5", "2026-10-20", "4250000", "received", 1)] },
    { month: "2026-09", document: "sep", status: "parsed", payments: [pay("6", "2026-09-05", "300000", "missing", null), pay("7", "2026-09-20", "4250000", "late", 5)] },
  ],
  unmatched: [
    { id: "a", date: "2026-11-25", minor: "1000000", description: "Synthetic", similar: false, mark: null },
    { id: "b", date: "2026-12-01", minor: "4300000", description: "Synthetic", similar: true, mark: null },
    { id: "c", date: "2026-12-02", minor: "5000", description: "Synthetic", similar: false, mark: { kind: "notSalary" } },
  ],
  missingPayslips: ["2026-12"],
  received: [],
};

test("обзор трудового договора: месяцы без листка, неполученные за всё время, опоздавшие за месяц и предыдущий, похожие на зарплату без решения", () => {
  assert.deepEqual(payrollPending(view, "2026-11"), {
    missingPayslips: ["2026-12"],
    notReceived: { count: 2, minor: "1300000" },
    late: { count: 2, minor: "4950000", maxDays: 20 },
    // Only receipts like salary wait for a decision; the 10 000,00 transfer stays on the reconciliation screen.
    withoutPayslip: { count: 1, minor: "4300000" },
  });
  assert.deepEqual(payrollPending(view, "2026-09").late, { count: 1, minor: "4250000", maxDays: 5 });
  assert.deepEqual(payrollPending({ ...view, months: [], unmatched: [], missingPayslips: [] }, "2026-11"), {
    missingPayslips: [], notReceived: { count: 0, minor: "0" }, late: { count: 0, minor: "0", maxDays: 0 }, withoutPayslip: { count: 0, minor: "0" },
  });
});

test("обзор трудового договора: поступление с устаревшей привязкой ждёт решения", () => {
  const stale = { ...view, unmatched: [...view.unmatched,
    { id: "s", date: "2026-11-27", minor: "700000", description: "Other", similar: false, mark: { kind: "link" as const, payment: "9/2026-11-01/700000" } }] };
  assert.deepEqual(payrollPending(stale, "2026-11").withoutPayslip, { count: 2, minor: "5000000" });
});
