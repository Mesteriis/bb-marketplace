// Review 2 of K2a, 3: the reviewer's wide property, 200 histories by collections (cobros, the owner's criterion). Every
// difference without an explanation is the IRPF of a year and has exactly the size of the calculation's known defects in
// that history (calculation − books: income = advance − the fee's share − the retention gap; costs = − the fee); a history
// without them is green. Posting is idempotent and the guard green. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { euros, wideHistory } from "./wide-history.ts";

test("проверка 2 K2a, 3, широкое свойство по кассе: 200 историй — открытые расхождения только IRPF и ровно на известные дефекты расчёта; бездефектные зелёные", { timeout: 3_600_000 }, async t => {
  const totals: Record<string, number> = { green: 0, defectFree: 0, simple: 0 };
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const history = await wideHistory(t, 7300 + round, "cash");
    for (const [name, count] of Object.entries(history.counts)) totals[name] = (totals[name] ?? 0) + count;
    const { reconcile } = history;
    const open = reconcile.differences.filter((row: any) => row.explained === null);
    assert.deepEqual(reconcile.check.problems, [], `история ${round}: страж`);
    assert.deepEqual(reconcile.ambiguous, [], `история ${round}: по кассе неоднозначного нет`);
    for (const row of open) assert.ok(row.area === "IRPF" && /^(доход|расходы)/u.test(row.title), `история ${round}: ${JSON.stringify(row)}`);
    if (reconcile.ok) totals.green++;
    if (history.advance === 0n && history.feeExpense === 0n && !history.skipped) {
      totals.defectFree++;
      assert.deepEqual(open, [], `история ${round}: без дефектов — зелёная`);
    }
    if (history.simple) {
      totals.simple++;
      const income = history.advance - history.feeIncome - history.retentionGap;
      const costs = -history.feeExpense;
      for (const row of open) {
        const gap = euros(row.calc) - euros(row.book);
        assert.equal(gap, row.title.startsWith("доход") ? income : costs, `история ${round}: ${row.title} ${row.book} / ${row.calc}`);
      }
      assert.equal(open.some((row: any) => row.title.startsWith("доход")), income !== 0n, `история ${round}: строки дохода`);
      assert.equal(open.some((row: any) => row.title.startsWith("расходы")), costs !== 0n, `история ${round}: строки расходов`);
    }
    await history.call("books.post");
    assert.deepEqual(await history.call("books.post"), { added: 0 }, `история ${round}: повтор`);
    assert.equal((await history.call("books.check")).ok, true, `история ${round}: страж после проведения`);
  });
  t.diagnostic(JSON.stringify(totals));
  assert.ok(totals.defectFree >= 40 && totals.simple >= 50 && totals.fee >= 20 && totals.suplido >= 30 && totals.retention >= 40 && totals.usd >= 40, JSON.stringify(totals));
});
