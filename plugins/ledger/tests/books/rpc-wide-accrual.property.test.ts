// Review 3 of K2a, 1: the reviewer's wide property by devengo, 200 histories. The IRPF of a year «по начислению» is not
// reconciled: every history answers «Сверка при начислении пока не выполняется» for its years, never «Сходятся», and lists
// no IRPF difference; 303 and 349 are reconciled as usual — the books and the calculation agree on them in every history
// (a difference there is the books' own). Posting twice adds nothing. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { wideHistory } from "./wide-history.ts";

test("проверка 3 K2a, 1, широкое свойство при начислении: 200 историй — IRPF не сверяется («не выполняется», не «Сходятся»), 303 и 349 сходятся", { timeout: 3_600_000 }, async t => {
  const totals: Record<string, number> = { notReconciled: 0 };
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const history = await wideHistory(t, 8800 + round, "accrual");
    for (const [name, count] of Object.entries(history.counts)) totals[name] = (totals[name] ?? 0) + count;
    const { reconcile } = history;
    assert.deepEqual(reconcile.check.problems, [], `история ${round}: страж`);
    assert.equal(reconcile.ok, false, `история ${round}: «Сходятся» при начислении`);
    assert.deepEqual(reconcile.accrual?.years, [2026, 2027], `история ${round}: годы по начислению`);
    assert.deepEqual(reconcile.differences.filter((row: any) => row.area === "IRPF"), [], `история ${round}: IRPF не сравнивается`);
    assert.deepEqual(reconcile.differences.filter((row: any) => row.explained === null), [], `история ${round}: 303 и 349`);
    totals.notReconciled++;
    await history.call("books.post");
    assert.deepEqual(await history.call("books.post"), { added: 0 }, `история ${round}: повтор`);
  });
  t.diagnostic(JSON.stringify(totals));
  assert.ok(totals.notReconciled === 200 && totals.late >= 30 && totals.provisional >= 30 && totals.eu >= 60, JSON.stringify(totals));
});
