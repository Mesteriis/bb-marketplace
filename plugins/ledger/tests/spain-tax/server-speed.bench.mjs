// «Обзор» and «Налоги Испании» through the real server on 20 000 operations (a third marked autónomo) and 300 Ledger
// expenses not linked to debits: cashflow.view within 100 ms and spainTax.quarter within 150 ms, the median of five warm
// runs. Kept out of `npm test`; run it alone: `node --test tests/spain-tax/server-speed.bench.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

const median = async run => {
  const runs = [];
  for (let index = 0; index < 5; index++) {
    const started = performance.now();
    await run();
    runs.push(performance.now() - started);
  }
  runs.sort((a, b) => a - b);
  return { median: runs[2], runs };
};

test("20 000 операций и 300 расходов: cashflow.view ≤ 100 мс, spainTax.quarter ≤ 150 мс", { timeout: 600_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const { id } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  const names = ["SYNTHCLOUD INC", "MERCADONA", "Café Síntesis", "SYNTHMIND IRELAND LTD", "Taxi Síntesis", "Farmacia Uno", "Gasolinera Dos"];
  const lines = ["id,date,amount,currency,description"];
  for (let index = 0; index < 20_000; index++) {
    const date = `2026-${String(1 + (index % 11)).padStart(2, "0")}-${String(1 + (index % 28)).padStart(2, "0")}`;
    lines.push(`x${index},${date},-${(10 + (index % 90)).toFixed(2)},EUR,${names[index % names.length]} ${index % 13}`);
  }
  const content = lines.join("\n") + "\n";
  const preview = await call("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  const marked = Array.from({ length: 6_667 }, (_, index) => ({ account: id, id: `x${index * 3}` }));
  for (let index = 0; index < marked.length; index += 500) await call("personal.label", { operations: marked.slice(index, index + 500), sphere: "business" });
  for (let index = 0; index < 300; index++) {
    await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: `e${index}`, supplier: `Proveedor Síntesis ${index % 40}`,
      category: "other", date: `2026-${String(1 + (index % 11)).padStart(2, "0")}-${String(1 + (index % 27)).padStart(2, "0")}`,
      minor: String(1000 + index), currency: "EUR", basis: "Factura", vat: { baseMinor: String(1000 + index), rate: "0", vatMinor: "0" } } });
  }
  await call("cashflow.view");
  await call("spainTax.quarter", { year: 2026, quarter: 4 });
  const view = await median(() => call("cashflow.view"));
  const quarter = await median(() => call("spainTax.quarter", { year: 2026, quarter: 4 }));
  console.log(`cashflow.view медиана ${view.median.toFixed(1)} мс (${view.runs.map(value => value.toFixed(0)).join("/")}); `
    + `spainTax.quarter медиана ${quarter.median.toFixed(1)} мс (${quarter.runs.map(value => value.toFixed(0)).join("/")})`);
  assert.ok(view.median <= 100, `cashflow.view ${view.median.toFixed(1)} мс`);
  assert.ok(quarter.median <= 150, `spainTax.quarter ${quarter.median.toFixed(1)} мс`);
});
