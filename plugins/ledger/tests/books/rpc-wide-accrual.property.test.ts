// Review 2 of K2a, 3–4: the reviewer's wide property by devengo, 200 histories. Income by accrual comes from the invoices,
// so the defects of collections do not touch it: a document the books and the calculation count in different years is the
// ambiguity of the norm (named apart, not red); a costs difference is exactly the fee the calculation does not count. One
// more defect of the calculation this property found: by devengo it reads each row of 303 and of 349 as a sale, so an EU
// document 349 places apart from 303 (a late import, a correction after the quarter, a 349 filed without it) is income in
// both rows' years — named in the ambiguity as counted twice, not red. And a third: a document a provisional 303 holds with
// no 349 row (not EU) is in none of the placed sales the calculation reads — its income is lost, red by exactly its amount
// (with the shifts of that year, named apart, where they are not applied to it). Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { euros, wideHistory } from "./wide-history.ts";

// The late imports of these histories are imported on 28.01.2027: placement puts their 303 row in I 2027.
const LATE_303_YEAR = 2027;

/** The income of the documents a provisional 303 holds with no 349 row, by year: the calculation loses it. */
async function heldLost(call: (method: string, input?: object) => Promise<any>) {
  const lost = new Map<number, bigint>();
  for (const year of [2026, 2027]) {
    for (const entry of (await call("books.view", { book: "issued", year, quarter: null })).entries) {
      if (!entry.held || entry.vat || !entry.irpf || entry.currency !== "EUR") continue;
      const at = Number(entry.irpf.date.slice(0, 4));
      lost.set(at, (lost.get(at) ?? 0n) + BigInt(entry.irpf.minor));
    }
  }
  for (const [year, minor] of lost) if (minor === 0n) lost.delete(year);
  return lost;
}

/** The documents the calculation counts twice — an EU one whose 349 row stands in another quarter than its 303 row, in
 *  another year than the operation's (the books' own placement, read from the posted entries). */
async function doubleCounted(call: (method: string, input?: object) => Promise<any>) {
  const documents = new Map<string, { own: number; at303: string; at349: string; base: bigint }>();
  for (const year of [2026, 2027]) {
    for (const entry of (await call("books.view", { book: "issued", year, quarter: null })).entries) {
      if (!entry.vat?.form349 || entry.vat.held303 || entry.currency !== "EUR") continue;
      const at303 = entry.vat.amends ? `${LATE_303_YEAR}:1` : `${entry.period.year}:${entry.period.quarter}`;
      const known = documents.get(entry.document);
      documents.set(entry.document, { own: Number(entry.operationOn.slice(0, 4)), at303, at349: `${entry.vat.form349.period.year}:${entry.vat.form349.period.quarter}`,
        base: (known?.base ?? 0n) + BigInt(entry.vat.baseMinor) });
    }
  }
  return new Set([...documents].filter(([, row]) => row.at303 !== row.at349 && row.base !== 0n
    && [row.at303, row.at349].some(at => Number(at.slice(0, 4)) !== row.own)).map(([document]) => document));
}

test("проверка 2 K2a, 3–4, широкое свойство при начислении: 200 историй — доход расходится только как «неоднозначно по норме» (двойной учёт расчёта назван в нём) или ровно на потерянный расчётом задержанный документ, расходы — ровно на комиссию", { timeout: 3_600_000 }, async t => {
  const totals: Record<string, number> = { green: 0, defectFree: 0, ambiguous: 0, doubleCounted: 0, heldLost: 0 };
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const history = await wideHistory(t, 8800 + round, "accrual");
    for (const [name, count] of Object.entries(history.counts)) totals[name] = (totals[name] ?? 0) + count;
    const { reconcile } = history;
    const open = reconcile.differences.filter((row: any) => row.explained === null);
    assert.deepEqual(reconcile.check.problems, [], `история ${round}: страж`);
    assert.deepEqual(open.filter((row: any) => row.area !== "IRPF"), [], `история ${round}: только IRPF`);
    const costs = open.filter((row: any) => row.title.startsWith("расходы"));
    for (const row of costs) assert.equal(euros(row.calc) - euros(row.book), -history.feeExpense, `история ${round}: ${row.title} ${row.book} / ${row.calc}`);
    assert.equal(costs.length > 0, history.feeExpense > 0n, `история ${round}: комиссия ↔ строки расходов`);
    await history.call("books.post");
    const lost = await heldLost(history.call);
    if (lost.size) totals.heldLost++;
    for (const row of open.filter((row: any) => row.title.startsWith("доход"))) {
      const year = Number(row.period);
      const gap = euros(row.calc) - euros(row.book) + (lost.get(year) ?? 0n);
      const deltas = reconcile.ambiguous.filter((item: any) => item.bookYear === year || item.calcYear === year)
        .map((item: any) => (item.calcYear === year ? BigInt(item.minor) : 0n) - (item.bookYear === year ? BigInt(item.minor) : 0n));
      const explained = Array.from({ length: 1 << deltas.length }, (_, mask) => deltas.reduce((sum: bigint, delta: bigint, index: number) => mask & (1 << index) ? sum + delta : sum, 0n))
        .includes(gap);
      assert.ok(lost.has(year) && explained, `история ${round}: доход ${year} ${row.book} / ${row.calc}, потеряно ${lost.get(year) ?? 0n}`);
    }
    for (const year of lost.keys()) {
      assert.ok(open.some((row: any) => row.title === "доход (сбор года модели 130)" && row.period === String(year)), `история ${round}: потерянное ${year} не красное`);
    }
    const doubles = await doubleCounted(history.call);
    if (doubles.size) totals.doubleCounted++;
    for (const document of doubles) {
      assert.ok(reconcile.ambiguous.some((row: any) => row.document === document && row.text.includes("дважды")), `история ${round}: двойной учёт ${document} не назван`);
    }
    if (reconcile.ambiguous.length) totals.ambiguous++;
    if (reconcile.ok) totals.green++;
    if (history.feeExpense === 0n && !lost.size) {
      totals.defectFree++;
      assert.equal(reconcile.ok, true, `история ${round}: без комиссии — не красная`);
    }
    assert.deepEqual(await history.call("books.post"), { added: 0 }, `история ${round}: повтор`);
  });
  t.diagnostic(JSON.stringify(totals));
  assert.ok(totals.defectFree >= 100 && totals.ambiguous >= 10 && totals.doubleCounted >= 5 && totals.heldLost >= 3 && totals.late >= 30, JSON.stringify(totals));
});
