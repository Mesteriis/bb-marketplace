import assert from "node:assert/strict";
import { test } from "node:test";
import { createRussiaTax } from "../../src/adapters/bb/russia-tax/service.ts";
import { treatyNote } from "../../src/core/russia-tax/treaty.ts";

const actor = { id: "owner", role: "owner" } as never;
const slip = (contractId: string, month: string, accrued: string, ndfl: string, ytd: string) =>
  ({ month, contractId, document: `${contractId}-${month}`, accruedMinor: accrued, ndflMinor: ndfl, taxableYtdMinor: ytd, paidOn: null });

test("два договора, у одного нет листка за месяц: база месяца не уходит в минус, месяц неполный", async () => {
  // A: 300 000 ₽ a month, «Общий облагаемый доход» 300 000 / 600 000. B: 500 000 ₽ in January only, no February payslip.
  const months = [slip("a", "2026-01", "30000000", "3900000", "30000000"), slip("b", "2026-01", "50000000", "6500000", "50000000"),
    slip("a", "2026-02", "30000000", "3900000", "60000000")];
  const russia = createRussiaTax({ today: () => "2026-03-05", residence: { all: () => [] }, eurRate: async () => null,
    residenceJournal: () => [], payroll: { taxMonths: async () => ({ months, startMonth: null }) } });
  const view = await russia.year(actor, 2026);
  assert.deepEqual(view.ndfl.months.map(row => [row.month, row.state, row.baseMinor]),
    [["2026-01", "ok", "80000000"], ["2026-02", "unrecognized", "30000000"]]);
  assert.equal(view.ndfl.complete, false);
});

test("пояснение договора называет ст. 23.1.a: зачёт только по доходам, которые договор позволяет облагать в России", () => {
  assert.match(treatyNote, /ст\. 23\.1\.a договора Испания засчитывает налог России только по доходам, которые договор позволяет облагать в России/u);
});
