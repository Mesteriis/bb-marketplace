// «Бюджет» and «Обзор» on 20 000 operations (14 000 EUR, 6 000 RUB over three years) through the real RPC of the
// server: a warm `budget.month` within 150 ms, and «Обзор» — `cashflow.view` with the card `budget.card` side by side, as
// the screen asks them — no more than 20 ms slower than `cashflow.view` alone. Best of seven warm runs each. Kept out of
// `npm test`, where parallel files make millisecond bounds flaky: `node --test tests/budget/speed.bench.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("скорость: budget.month ≤ 150 мс, «Обзор» с карточкой не медленнее кешфлоу больше чем на 20 мс", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const es = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const ru = await call("accounts.create", { bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current",
    currencies: ["RUB"], requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
      inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" } });
  const db = bb.storage.database();
  const put = db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)");
  db.exec("BEGIN");
  for (let index = 0; index < 20_000; index++) {
    const rub = index % 10 >= 7;
    const year = 2024 + index % 3;
    const month = String(1 + index % 12).padStart(2, "0");
    const date = `${year}-${month}-${String(1 + index % 28).padStart(2, "0")}`;
    put.run(rub ? ru.id : es.id, `op${index}`, date > "2026-12-03" ? `2026-11-${String(1 + index % 28).padStart(2, "0")}` : date,
      index % 13 ? `-${1000 + index % 7000}` : `${50000 + index}`, rub ? "RUB" : "EUR",
      ["Mercadona Síntesis", "Café Síntesis", "Ret. efectivo a debito con tarj. en cajero. aut.", "Synthetic shop", "Pago de impuestos · NRC SYNTH"][index % 5]
        + ` ${index % 50}`);
  }
  db.exec("COMMIT");
  const best = async (label, run) => {
    await run();
    const runs = [];
    for (let round = 0; round < 7; round++) {
      const started = performance.now();
      await run();
      runs.push(performance.now() - started);
    }
    runs.sort((a, b) => a - b);
    console.log(`${label}: лучший ${runs[0].toFixed(1)} мс, медиана ${runs[3].toFixed(1)} мс`);
    return runs[0];
  };
  const month = await best("budget.month", () => call("budget.month", { month: "2026-11" }));
  const cashflow = await best("cashflow.view", () => call("cashflow.view"));
  const overview = await best("«Обзор»: cashflow.view + budget.card", () => Promise.all([call("cashflow.view"), call("budget.card", { month: "2026-12" })]));
  assert.ok(month <= 150, `budget.month ${month.toFixed(1)} мс`);
  assert.ok(overview - cashflow <= 20, `«Обзор» медленнее кешфлоу на ${(overview - cashflow).toFixed(1)} мс`);
});
