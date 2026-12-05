// «Бюджет» and «Обзор» on 20 000 operations (14 000 EUR, 6 000 RUB over three years) through the real RPC of the
// server, warm (an unchanged base) and cold (one label written before every run, as after the owner's edit): `budget.month`
// within 150 ms warm and at most 100 ms over the cold `cashflow.view`; «Обзор» — `cashflow.view` with the card
// `budget.card` side by side — no more than 20 ms slower than `cashflow.view` alone warm, and `forecast.card` beside them (F2) no
// more than 20 ms over that; cold, measured in alternating
// pairs so that the machine's load hits both alike, its median at most 1.3 × the median of `cashflow.view` alone. Best
// (or median) of seven runs each. Kept out of `npm test`, where parallel files make millisecond bounds flaky: `node --test tests/budget/speed.bench.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("скорость: budget.month ≤ 150 мс, «Обзор» с карточкой — не больше +20 мс к кешфлоу, после записи — не больше × 1,3", { timeout: 300_000 }, async t => {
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
  // F2: the card's plan line (nearest goal, first dip) is one more request beside them.
  const planned = await best("«Обзор» F2: cashflow.view + budget.card + forecast.card", () => Promise.all([call("cashflow.view"),
    call("budget.card", { month: "2026-12" }), call("forecast.card")]));
  // The cold path: one label changed before every run, as after the owner's edit — every cache misses once.
  let flip = 0;
  const write = () => call("personal.label", { operations: [{ account: es.id, id: "op1" }], category: flip++ % 2 ? "cafe" : "groceries" });
  const coldRuns = async (label, run) => {
    const runs = [];
    for (let round = 0; round < 7; round++) {
      await write();
      const started = performance.now();
      await run();
      runs.push(performance.now() - started);
    }
    runs.sort((a, b) => a - b);
    console.log(`${label} (после записи): лучший ${runs[0].toFixed(1)} мс, медиана ${runs[3].toFixed(1)} мс`);
    return runs[0];
  };
  const coldMonth = await coldRuns("budget.month", () => call("budget.month", { month: "2026-11" }));
  // F2: the 12-month forecast after a write (taxes of every month, the exchange and the quarters ahead).
  const coldForecast = await coldRuns("forecast.view", () => call("forecast.view"));
  const coldCashflow = await coldRuns("cashflow.view", () => call("cashflow.view"));
  // The screen asks the card after the cashflow came: «Обзор» waits for the cashflow only.
  const coldOverview = await coldRuns("«Обзор»: cashflow.view, затем budget.card", async () => { await call("cashflow.view"); await call("budget.card", { month: "2026-12" }); });
  // Alone and together in alternating pairs after a write each: a load spike slows both sides of a pair, not one of them.
  const alone = [];
  const together = [];
  for (let round = 0; round < 9; round++) {
    await write();
    let started = performance.now();
    await call("cashflow.view");
    alone.push(performance.now() - started);
    await write();
    started = performance.now();
    await Promise.all([call("cashflow.view"), call("budget.card", { month: "2026-12" })]);
    together.push(performance.now() - started);
  }
  const median = runs => [...runs].sort((a, b) => a - b)[Math.floor(runs.length / 2)];
  const ratio = median(together) / median(alone);
  console.log(`карточка после кешфлоу: +${(coldOverview - coldCashflow).toFixed(1)} мс; одновременно (медианы пар): ` +
    `${median(together).toFixed(1)} мс против ${median(alone).toFixed(1)} мс, × ${ratio.toFixed(2)}`);
  assert.ok(month <= 150, `budget.month ${month.toFixed(1)} мс`);
  assert.ok(coldForecast <= 100, `forecast.view после записи ${coldForecast.toFixed(1)} мс`);
  // After a write every read labels 20 000 operations again (as `cashflow.view` did before «Бюджет»): the budget's own
  // share on top of that is bounded, the absolute figure depends on the machine's load and is printed above.
  console.log(`нагрузка машины: ${(await import("node:os")).loadavg().map(value => value.toFixed(1)).join(" ")}`);
  assert.ok(coldMonth - coldCashflow <= 100, `budget.month после записи дороже кешфлоу на ${(coldMonth - coldCashflow).toFixed(1)} мс`);
  assert.ok(ratio <= 1.3, `«Обзор» после записи медленнее кешфлоу в ${ratio.toFixed(2)} раза`);
  assert.ok(overview - cashflow <= 20, `«Обзор» медленнее кешфлоу на ${(overview - cashflow).toFixed(1)} мс`);
  assert.ok(planned - overview <= 20, `строка цели и провала замедляет «Обзор» на ${(planned - overview).toFixed(1)} мс`);
});
