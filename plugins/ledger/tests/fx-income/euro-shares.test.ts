// FX income, slice 3: the bank's euros of a receipt split over what it covered — literals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { euroShares } from "../../src/core/settlements/payment.ts";

test("3 407,33 € и комиссия 15,00 € за 3 700,00 USD: счёт 3 600,00 USD — 3 315,24 € и 14,59 €, аванс 100,00 USD — 92,09 € и 0,41 €", () => {
  assert.deepEqual(euroShares({ currency: "EUR", netMinor: "340733", feeMinor: "1500" }, "370000", ["360000", "10000"]),
    [{ netMinor: "331524", feeMinor: "1459" }, { netMinor: "9209", feeMinor: "41" }]);
});

test("Одна доля — весь платёж без деления", () => {
  assert.deepEqual(euroShares({ currency: "EUR", netMinor: "330000", feeMinor: "1524" }, "360000", ["360000"]), [{ netMinor: "330000", feeMinor: "1524" }]);
});
