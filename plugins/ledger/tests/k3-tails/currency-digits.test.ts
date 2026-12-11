// Tails of K3 («Список валют без копеек в core/zenmoney — объединить с core/money.ts»): ZenMoney's amounts take their minor
// units by the same places the screens show them with (core/money.ts, currencyPlaces). The lists differed in IQD: ZenMoney
// kept 3 places, the screens 0 — 1 000 IQD from ZenMoney was shown as 1 000 000 IQD. Literals: 0 places JPY, IQD; 3 KWD; 2 EUR.
import assert from "node:assert/strict";
import { test } from "node:test";
import { currencyDigits, minorOf } from "../../src/core/zenmoney/money.ts";
import { moneyText } from "../../src/core/money.ts";

test("ZenMoney и экраны — одни знаки валюты: 1 000 IQD — «1000» и «1 000 IQD»", () => {
  assert.deepEqual(["JPY", "IQD", "KWD", "EUR"].map(currencyDigits), [0, 0, 3, 2]);
  assert.equal(minorOf(1000, "IQD"), "1000");
  assert.equal(moneyText(minorOf(1000, "IQD"), "IQD"), "1 000 IQD");
  assert.equal(minorOf(12.345, "KWD"), "12345");
  // A code outside ISO 4217 (ZenMoney's USDT): two places, as before.
  assert.equal(currencyDigits("USDT"), 2);
});
