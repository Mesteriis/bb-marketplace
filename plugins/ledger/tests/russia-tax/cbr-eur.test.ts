import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cbrEurRates } from "../../src/adapters/bb/russia-tax/cbr-eur.ts";

// The Bank of Russia's daily rates of 30.10.2026 (synthetic copy of billing-fx): EUR 89,8167 ₽.
const cbr = readFileSync(new URL("../billing-fx/cbr-2026-10-30.xml", import.meta.url));

test("курс ЦБ: неудачный запрос дня помнится 10 минут — без сети модель 100 не ходит в cbr.ru на каждый вызов", async () => {
  let calls = 0;
  let online = false;
  let clock = 1_000_000;
  const rates = cbrEurRates(() => (async () => {
    calls++;
    if (!online) throw new TypeError("network down");
    return new Response(cbr, { status: 200 });
  }) as unknown as typeof fetch, () => clock);
  assert.equal(await rates("2026-10-30"), null);
  assert.equal(await rates("2026-10-30"), null);
  assert.equal(calls, 1);
  online = true;
  clock += 9 * 60_000;
  assert.equal(await rates("2026-10-30"), null);
  assert.equal(calls, 1);
  clock += 60_000;
  assert.deepEqual(await rates("2026-10-30"), { date: "30.10.2026", value: "89.8167", nominal: 1,
    source: "https://www.cbr.ru/scripts/XML_daily.asp?date_req=30/10/2026" });
  assert.equal(calls, 2);
  await rates("2026-10-30");
  assert.equal(calls, 2);
});
