// Review 3 of K2a, 1 → K2b, stage 3: the reviewer's wide property by devengo, 200 histories («старый = новый» through the
// RPC). The target of model 130 and model 100 read the books by devengo; the reconciliation compares each year again — the
// books with the target and, as the transition, with the calculation's former selection (by the invoices): no unexplained
// difference, the transition empty, «Сходятся»; 303 and 349 agree as before. Posting twice adds nothing. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { wideHistory } from "./wide-history.ts";

test("K2b, этап 3: широкое свойство при начислении, 200 историй — цель 130 и модель 100 из книг = прежний расчёт до цента (transition пуст), «Сходятся»; 303 и 349 сходятся", { timeout: 3_600_000 }, async t => {
  const totals: Record<string, number> = { reconciled: 0, irpfRows: 0 };
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const history = await wideHistory(t, 8800 + round, "accrual");
    for (const [name, count] of Object.entries(history.counts)) totals[name] = (totals[name] ?? 0) + count;
    const { reconcile } = history;
    assert.deepEqual(reconcile.check.problems, [], `история ${round}: страж`);
    assert.equal(reconcile.accrual, null, `история ${round}: при начислении IRPF сверяется`);
    assert.deepEqual(reconcile.differences.filter((row: any) => row.explained === null), [], `история ${round}: книги = расчёт`);
    assert.deepEqual(reconcile.transition, [], `история ${round}: прежний расчёт = новый`);
    assert.equal(reconcile.ok, true, `история ${round}: «Сходятся»`);
    // Model 100 of 2026 (the target's year on 28.01.2027) reads the books unless the year is closed; 2027 is not counted yet.
    const annual = await history.call("irpf.annual", { year: 2026 });
    assert.ok(annual.source === "books" ? annual.sourceReason === null : annual.sourceReason === "closed", `история ${round}: источник 2026`);
    if (annual.source === "books") totals.irpfRows++;
    totals.reconciled++;
    await history.call("books.post");
    assert.deepEqual(await history.call("books.post"), { added: 0 }, `история ${round}: повтор`);
  });
  t.diagnostic(JSON.stringify(totals));
  assert.ok(totals.reconciled === 200 && totals.irpfRows >= 150 && totals.late >= 30 && totals.provisional >= 30 && totals.eu >= 60, JSON.stringify(totals));
});
