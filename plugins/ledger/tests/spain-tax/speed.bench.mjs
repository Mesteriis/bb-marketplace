// «Налоги Испании» on 20 000 autónomo debits and 60 invoices: matching the debits to the invoices and the four quarters of
// the year (what `spainTax.reconcile` counts) — the median of seven runs within 150 ms. Kept out of `npm test`; run it
// alone: `node --test tests/spain-tax/speed.bench.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { matchDebits } from "../../src/core/spain-tax/purchases.ts";
import { vatQuarter } from "../../src/core/spain-tax/quarter.ts";

test("20 000 списаний и 60 счетов — сопоставление и четыре квартала, медиана не дольше 150 мс", () => {
  const names = ["SYNTHCLOUD INC · Tarjeta •• 1111", "MERCADONA 0012 MADRID", "Café Síntesis", "SYNTHMIND IRELAND LTD", "Taxi Síntesis",
    "Farmacia Uno", "Gasolinera Dos", "OPENAI *CHATGPT SUBSCR"];
  const debits = [];
  for (let index = 0; index < 20_000; index++) {
    const date = `2026-${String(1 + (index % 12)).padStart(2, "0")}-${String(1 + (index % 28)).padStart(2, "0")}`;
    debits.push({ account: "acc", id: `d${index}`, date, minor: `-${1000 + (index % 900)}`, currency: "EUR",
      description: `${names[index % names.length]} ${index % 97}`, reason: "business" });
  }
  const expenses = Array.from({ length: 60 }, (_, index) => ({ projectId: "p", expenseId: `e${index}`, supplier: "OpenAI Ireland Limited",
    basis: "Factura", vat: { baseMinor: "2000", rate: "0", vatMinor: "0" }, date: `2026-${String(1 + (index % 12)).padStart(2, "0")}-15`,
    currency: "EUR", minor: "2000", category: "ai_subscription", debit: null }));
  const decisions = new Map([["synthcloud", { key: "synthcloud", place: "non_eu", country: "US", vatNumber: null }]]);
  const run = () => {
    const matched = matchDebits(expenses, debits);
    for (const quarter of [1, 2, 3, 4]) vatQuarter({ year: 2026, quarter, sales: [], ...matched, decisions, invoices: new Map(), filed: [] });
  };
  run();
  const runs = [];
  for (let index = 0; index < 7; index++) {
    const started = performance.now();
    run();
    runs.push(performance.now() - started);
  }
  runs.sort((a, b) => a - b);
  console.log(`медиана ${runs[3].toFixed(1)} мс, прогоны ${runs.map(value => value.toFixed(1)).join(" / ")}`);
  assert.ok(runs[3] <= 150, `${runs[3].toFixed(1)} мс`);
});
