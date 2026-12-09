// K3a: the summary the owner's probe prints for periods.view on a copy — counts by state and the first changes. Literals.
import assert from "node:assert/strict";
import test from "node:test";
import { summarizePeriods } from "./copy-summary.ts";

const none = { frozen: [], changed: [], journal: [] };
const change = (text: string) => ({ kind: "after_filing" as const, text, document: null });

test("periods.view summary: years, quarters and months by state, changes counted with the first lines", () => {
  const summary = summarizePeriods({
    today: "2026-12-08",
    years: [
      { year: 2026, state: "open", ...none, dry: [], dryTotal: 0, quarters: [
        { quarter: 3, state: "filed", frozen: [], journal: [], changed: [change("A"), change("B")], dry: [], dryTotal: 0, months: [
          { month: "2026-07", state: "closed", ...none, contracts: null },
          { month: "2026-08", state: "filed", frozen: [], journal: [], contracts: null, changed: [change("C")] },
        ] },
        { quarter: 4, state: "open", ...none, dry: [], dryTotal: 0, months: [{ month: "2026-10", state: "open", ...none, contracts: null }] },
      ] },
      { year: 2025, state: "closed_year", frozen: [], journal: [], changed: [change("D")], quarters: [], dry: [], dryTotal: 0 },
    ],
    dryCount: 0,
  }, 3);
  assert.deepEqual(summary, {
    today: "2026-12-08",
    years: { open: 1, closed_year: 1 },
    quarters: { filed: 1, open: 1 },
    months: { closed: 1, filed: 1, open: 1 },
    changed: { count: 4, first: ["2026 III: A", "2026 III: B", "2026-08: C"] },
  });
});
