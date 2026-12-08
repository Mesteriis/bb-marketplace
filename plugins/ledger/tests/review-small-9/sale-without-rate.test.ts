// Small slice 9, item 6: a SALE in another currency without its rate. The quarter used to say «Списания не в EUR без суммы
// в EUR: 1.» about an invoice to a client; a sale is named a sale, a debit stays a debit. Literals; synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fxStand } from "../fx-income/fixture.ts";

test("счёт 3 600,00 USD без курса: замечание квартала — «Продажи в валюте без суммы в EUR: 1.», а не «Списания…»", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  const quarter = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  // Was: ["Списания не в EUR без суммы в EUR: 1."].
  assert.deepEqual(quarter.issues.filter((issue: string) => issue.includes("без суммы в EUR")),
    ["Продажи в валюте без суммы в EUR: 1 — нужен курс в карточке счёта."]);
  // The quarter stays incomplete, as before.
  assert.equal(quarter.complete, false);
});
