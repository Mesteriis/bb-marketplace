import assert from "node:assert/strict";
import { test } from "node:test";
import { incomeShares } from "../../src/core/settlements/income.ts";

const invoice = { invoiceId: "manual:a", totalMinor: "121000", baseMinor: "100000" };

test("оплата 1 210,00 счёта с IVA — доход 1 000,00: из поступления вычитается 210,00", () => {
  assert.deepEqual([...incomeShares([invoice], [{ operation: "r1", invoiceId: "manual:a", netMinor: "121000", feeMinor: "0" }])], [["r1", -21000n]]);
});

test("частичные оплаты 605,00 + 605,00 — по 500,00; неровные 400,00 + 810,00 — 330,57 и последняя добирает 669,43", () => {
  assert.deepEqual([...incomeShares([invoice], [{ operation: "r1", invoiceId: "manual:a", netMinor: "60500", feeMinor: "0" },
    { operation: "r2", invoiceId: "manual:a", netMinor: "60500", feeMinor: "0" }])], [["r1", -10500n], ["r2", -10500n]]);
  // 400,00 × 1000/1210 = 330,578… → 330,57; the closing payment takes 1 000,00 − 330,57 = 669,43.
  assert.deepEqual([...incomeShares([invoice], [{ operation: "r1", invoiceId: "manual:a", netMinor: "40000", feeMinor: "0" },
    { operation: "r2", invoiceId: "manual:a", netMinor: "81000", feeMinor: "0" }])], [["r1", -6943n], ["r2", -14057n]]);
});

test("счёт без IVA не трогает доход", () => {
  assert.deepEqual([...incomeShares([{ ...invoice, baseMinor: "121000" }], [{ operation: "r1", invoiceId: "manual:a", netMinor: "121000", feeMinor: "0" }])], []);
});
