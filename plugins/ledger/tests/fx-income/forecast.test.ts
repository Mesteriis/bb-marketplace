// FX income, slice 4: an open USD invoice enters the forecast of Spain in EUR at Ledger's last known rate — the bank's
// rate of the latest receipt that paid this currency — marked as an estimate with that rate's day; with no such rate it
// stays out (the debt in USD is shown apart, never added to euros). Literals; synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ForecastView } from "../../src/core/forecast/contract.ts";
import { fxStand } from "./fixture.ts";

const december = (view: ForecastView) => view.ES.base.rows.find(row => row.month === "2026-12")!.sources.income;

test("Остаток 1 600,00 USD после оплаты 2 000,00 USD за 1 842,00 € — в прогнозе декабря 1 473,60 € по курсу 0,9210 от 20.11.2026", async t => {
  const stand = await fxStand(t, [{ id: "r1", date: "2026-11-20", amount: "1842.00" }], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  assert.deepEqual(december(await stand.call<ForecastView>("forecast.view")).filter(row => row.label.includes("DEV/2026/1")), []);
  const input = { operation: { account: stand.account, id: "r1" }, ...stand.scope, feeMinor: "0", coveredMinor: "200000",
    allocations: [{ invoiceId: invoice.id, minor: "200000" }] };
  const { token } = await stand.call("settlements.previewPayment", input);
  await stand.call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: token });
  assert.deepEqual(december(await stand.call<ForecastView>("forecast.view")).filter(row => row.label.includes("DEV/2026/1")), [
    { label: "Счёт № DEV/2026/1 за 10.2026 (остаток), ожидается 03.12.2026 — 1 600,00 USD, оценка по курсу 0,9210 от 20.11.2026", minor: "147360" }]);
});
