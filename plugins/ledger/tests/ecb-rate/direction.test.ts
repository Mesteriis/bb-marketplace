// The ECB rate: a quote as published — units of the currency for 1 EUR — and the sum in EUR is the sum divided by it,
// half a cent up; the owner's typed rate «EUR for 1 unit» keeps multiplying, byte for byte as before. Literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rateNote, saleEuro } from "../../src/core/spain-tax/sale-rate.ts";

test("3 600,00 USD по котировке ЕЦБ 1,1172 USD за 1 EUR → 3 222,34 €", () => {
  assert.equal(saleEuro("360000", { rate: "1.1172", direction: "units_per_eur" }), "322234");
});

test("31 277,93 USD: деление на 1,1172 даёт 27 996,72 € (27 996,715…), умножение на обратный 0,89509488 дало бы 27 996,71 — берётся деление", () => {
  assert.equal(saleEuro("3127793", { rate: "1.1172", direction: "units_per_eur" }), "2799672");
  assert.equal(saleEuro("3127793", { rate: "0.89509488" }), "2799671");
});

test("Исправление (отрицательная сумма) по котировке — от нуля, как прежде", () => {
  assert.equal(saleEuro("-3127793", { rate: "1.1172", direction: "units_per_eur" }), "-2799672");
});

test("Ручной курс «EUR за 1 USD» без направления — как прежде: 3 600,00 × 0,9050 = 3 258,00", () => {
  assert.equal(saleEuro("360000", { rate: "0.9050" }), "325800");
  assert.equal(saleEuro("360000", { rate: "0.9050", direction: "eur_per_unit" }), "325800");
});

test("Заметка называет котировку как она опубликована", () => {
  assert.equal(rateNote({ rate: "1.1172", direction: "units_per_eur", on: "2026-10-30", source: "ЕЦБ, справочный курс" }, "USD"),
    "Курс 1,1172 USD за 1 EUR от 30.10.2026 (ЕЦБ, справочный курс).");
  assert.equal(rateNote({ rate: "0.9050", on: "2026-11-03", source: "Banco de España, tipo vendedor" }, "USD"),
    "Курс 0,9050 EUR за 1 USD от 03.11.2026 (Banco de España, tipo vendedor).");
});
