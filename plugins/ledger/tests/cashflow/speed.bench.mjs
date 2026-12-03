// «Кешфлоу» on 20 000 operations: the median of seven runs within 150 ms. Kept out of `npm test`, where parallel files
// make a millisecond bound flaky; run it alone: `node --test tests/cashflow/speed.bench.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cashflowView } from "../../src/core/cashflow/view.ts";

test("20 000 операций — медиана семи прогонов не дольше 150 мс", () => {
  const invoice = { archive: "a", year: 2026, number: 1 };
  const operations = [];
  for (let index = 0; index < 20_000; index++) {
    const day = String(1 + (index % 28)).padStart(2, "0");
    const month = String(1 + (index % 11)).padStart(2, "0");
    operations.push({ account: "AUT", id: `s${index}`, date: `2026-${month}-${day}`, minor: index % 3 ? "-1250" : "50000", currency: "EUR",
      description: index % 500 ? "Синтетика" : "Pago de impuestos NRC X", accountTitle: "Банк AUT", region: "ES",
      sphere: index % 2 ? "business" : "personal", category: null, source: index % 4 ? "default" : "owner",
      invoice: index % 3 ? null : invoice, expense: null, subscription: null });
  }
  const input = { today: "2026-12-03", accounts: [{ id: "AUT", title: "BBVA", country: "ES", kind: "current", purpose: "business",
    currencies: ["EUR"], archived: false }], balances: [], operations, subscriptions: [], upcoming: [], compensations: [],
    archivePayments: [], vat: null, regime: { method: "simplified", activity: "professional", startsOn: null, source: "Синтетика", confirmed: false } };
  cashflowView(input);
  const runs = [];
  for (let run = 0; run < 7; run++) {
    const started = performance.now();
    cashflowView(input);
    runs.push(performance.now() - started);
  }
  runs.sort((a, b) => a - b);
  const median = runs[3];
  console.log(`медиана ${median.toFixed(1)} мс, прогоны ${runs.map(value => value.toFixed(1)).join(" / ")}`);
  assert.ok(median <= 150, `${median.toFixed(1)} мс`);
});
