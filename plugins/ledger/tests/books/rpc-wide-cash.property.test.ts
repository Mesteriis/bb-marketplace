// Review 2 of K2a, 3 → K2b, stage 1: the reviewer's wide property, 200 histories by collections (cobros, the owner's
// criterion), now «старый расчёт = новый» through the RPC. The calculation reads the books by cash, so the reconciliation
// has no difference at all (new = books, to the cent); the transition compares the books with the calculation's former
// selection — empty in every history (old = new), the client's advance included: by cash it is income of the receipt's day
// in both (spec, «Аванс клиента: норма»). Posting is idempotent and the guard green. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { wideHistory } from "./wide-history.ts";

test("K2b, широкое свойство по кассе: 200 историй — новый расчёт = книги до цента; прежний = новый до цента (аванс клиента — доход дня поступления в обоих)", { timeout: 3_600_000 }, async t => {
  const totals: Record<string, number> = { oldEqualsNew: 0, advance: 0, simple: 0 };
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const history = await wideHistory(t, 7300 + round, "cash");
    for (const [name, count] of Object.entries(history.counts)) totals[name] = (totals[name] ?? 0) + count;
    const { reconcile } = history;
    assert.deepEqual(reconcile.check.problems, [], `история ${round}: страж`);
    assert.equal(reconcile.accrual, null, `история ${round}: по кассе IRPF сверяется`);
    assert.deepEqual(reconcile.differences.filter((row: any) => row.explained === null), [], `история ${round}: новый расчёт = книги`);
    assert.equal(reconcile.ok, true, `история ${round}: «Сходятся»`);
    assert.deepEqual(reconcile.transition, [], `история ${round}: прежний расчёт = новый`);
    totals.oldEqualsNew++;
    if (history.advance !== 0n) totals.advance++;
    if (history.simple) totals.simple++;
    await history.call("books.post");
    assert.deepEqual(await history.call("books.post"), { added: 0 }, `история ${round}: повтор`);
    assert.equal((await history.call("books.check")).ok, true, `история ${round}: страж после проведения`);
  });
  t.diagnostic(JSON.stringify(totals));
  assert.ok(totals.oldEqualsNew === 200 && totals.advance >= 20 && totals.simple >= 50 && totals.fee >= 20 && totals.suplido >= 30 && totals.retention >= 40
    && totals.usd >= 40 && totals.asset >= 50 && totals.filed >= 50, JSON.stringify(totals));
});
