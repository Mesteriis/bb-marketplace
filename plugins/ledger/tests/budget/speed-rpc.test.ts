import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

// Probe of 07ccd9f5: budget.month took 1108 ms first and 277 ms again on the owner's copy. Over 20 000 operations a read
// of an unchanged base must stay within 150 ms (best of five warm calls).
test("скорость: budget.month через RPC на 20 000 операций ≤ 150 мс над неизменной базой", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input });
  const account = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } }) as { id: string };
  const db = bb.storage.database();
  const put = db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)");
  db.exec("BEGIN");
  for (let index = 0; index < 20_000; index++) {
    const month = 1 + index % 11;
    put.run(account.id, `op${index}`, `2026-${String(month).padStart(2, "0")}-${String(1 + index % 28).padStart(2, "0")}`,
      index % 13 ? `-${1000 + index % 7000}` : `${50000 + index}`, "EUR",
      ["Mercadona Síntesis", "Café Síntesis", "Ret. efectivo a debito con tarj. en cajero. aut.", "Synthetic shop"][index % 4] + ` ${index % 50}`);
  }
  db.exec("COMMIT");
  await call("budget.month", { month: "2026-11" });
  let best = Infinity;
  for (let round = 0; round < 5; round++) {
    const started = performance.now();
    await call("budget.month", { month: "2026-11" });
    best = Math.min(best, performance.now() - started);
  }
  t.diagnostic(`budget.month: ${best.toFixed(1)} мс`);
  assert.ok(best <= 150, `budget.month: ${best.toFixed(1)} мс`);
});
