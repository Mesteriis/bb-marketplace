// K2b, stage 2, «старый расчёт = новый» through the RPC: 200 wide histories by cash (sales by type and regime, EU and
// non-EU clients, purchases under every regime with shares, USD and RUB, suplidos, corrections and voids, fixed assets,
// MacTower) with IV 2026 left open — 303 of IV 2026 and I 2027 reads the books. The transition compares the books with
// 303 counted without them (by document) and 349 (by operator): empty in every history; the books agree; the quarter
// names its source and what stays the calculation's. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { wideHistory } from "../books/wide-history.ts";

test("K2b, этап 2: 200 историй с открытым IV 2026 — 303 и 349 из книг = прежний расчёт по каждому документу, «Сходятся», transition пуст", { timeout: 3_600_000 }, async t => {
  const totals: Record<string, number> = { histories: 0, quarters: 0, rows: 0, kept: 0, form349: 0 };
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const history = await wideHistory(t, 9300 + round, "cash", { open303: true });
    for (const [name, count] of Object.entries(history.counts)) totals[name] = (totals[name] ?? 0) + count;
    const { reconcile } = history;
    assert.deepEqual(reconcile.differences.filter((row: any) => row.explained === null), [], `история ${round}: расхождения`);
    assert.deepEqual(reconcile.transition, [], `история ${round}: прежний расчёт = новый`);
    assert.equal(reconcile.ok, true, `история ${round}: «Сходятся»`);
    for (const [year, quarter] of [[2026, 4], [2027, 1]]) {
      const view = await history.call("spainTax.quarter", { year, quarter });
      assert.deepEqual([view.source, view.sourceReason], ["books", null], `история ${round}: ${quarter} квартал ${year}`);
      totals.quarters++;
      totals.rows += view.rows.length - view.calculationRows.length;
      totals.kept += view.calculationRows.length;
      totals.form349 += view.form349.rows.length;
    }
    totals.histories++;
  });
  t.diagnostic(JSON.stringify(totals));
  assert.ok(totals.histories === 200 && totals.quarters === 400 && totals.rows >= 800 && totals.form349 >= 50 && totals.usd >= 40 && totals.eu >= 50, JSON.stringify(totals));
});
