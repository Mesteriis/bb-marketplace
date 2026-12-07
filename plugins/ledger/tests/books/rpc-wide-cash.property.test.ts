// Review 2 of K2a, 3 → K2b, stage 1: the reviewer's wide property, 200 histories by collections (cobros, the owner's
// criterion), now «старый расчёт = новый» through the RPC. The calculation reads the books by cash, so the reconciliation
// has no difference at all (new = books, to the cent); the transition compares the books with the calculation's former
// selection: its only difference is the IRPF income of a year, exactly the client's advance (old − new = advance; the
// books' specification, §5, defect 1 — the change K2b makes, literal in tests/k2b/rpc.test.ts). A history without an
// advance: old = new. Posting is idempotent and the guard green. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { euros, wideHistory } from "./wide-history.ts";

test("K2b, широкое свойство по кассе: 200 историй — новый расчёт = книги до цента; прежний = новый, кроме дохода ровно на аванс клиента", { timeout: 3_600_000 }, async t => {
  const totals: Record<string, number> = { oldEqualsNew: 0, advance: 0, simple: 0 };
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const history = await wideHistory(t, 7300 + round, "cash");
    for (const [name, count] of Object.entries(history.counts)) totals[name] = (totals[name] ?? 0) + count;
    const { reconcile } = history;
    assert.deepEqual(reconcile.check.problems, [], `история ${round}: страж`);
    assert.equal(reconcile.accrual, null, `история ${round}: по кассе IRPF сверяется`);
    assert.deepEqual(reconcile.differences.filter((row: any) => row.explained === null), [], `история ${round}: новый расчёт = книги`);
    assert.equal(reconcile.ok, true, `история ${round}: «Сходятся»`);
    for (const row of reconcile.transition) assert.ok(row.area === "IRPF" && row.title === "доход (прежний расчёт 130)", `история ${round}: ${JSON.stringify(row)}`);
    if (history.advance === 0n) {
      totals.oldEqualsNew++;
      assert.deepEqual(reconcile.transition, [], `история ${round}: без аванса — прежний = новый`);
    } else totals.advance++;
    if (history.simple) {
      totals.simple++;
      for (const row of reconcile.transition) assert.equal(euros(row.calc) - euros(row.book), history.advance, `история ${round}: ${row.book} / ${row.calc}`);
      assert.equal(reconcile.transition.length > 0, history.advance !== 0n, `история ${round}: переход ↔ аванс`);
    }
    await history.call("books.post");
    assert.deepEqual(await history.call("books.post"), { added: 0 }, `история ${round}: повтор`);
    assert.equal((await history.call("books.check")).ok, true, `история ${round}: страж после проведения`);
  });
  t.diagnostic(JSON.stringify(totals));
  assert.ok(totals.oldEqualsNew >= 100 && totals.advance >= 20 && totals.simple >= 50 && totals.fee >= 20 && totals.suplido >= 30 && totals.retention >= 40
    && totals.usd >= 40 && totals.asset >= 50 && totals.filed >= 50, JSON.stringify(totals));
});
