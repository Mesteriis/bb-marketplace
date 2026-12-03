import assert from "node:assert/strict";
import { test } from "node:test";
import { change, conditionText, recentMonths, suggestedText } from "../../src/ui/personal/model.ts";

test("подстрока для правила: торговая часть концепта, без маски карты и цифр", () => {
  assert.equal(suggestedText("Pago con tarjeta · Café Síntesis · Tarjeta •• 1111"), "Café Síntesis");
  assert.equal(suggestedText("MERCADONA SINTESIS 0123456 12/11/2026"), "MERCADONA SINTESIS");
  assert.equal(suggestedText("Пятёрочка"), "Пятёрочка");
});

test("условие правила словами, сравнение с прошлым месяцем, последние месяцы", () => {
  assert.equal(conditionText({ id: "r", match: { kind: "contains", text: "MERCADONA" }, sign: "debit", currency: "EUR",
    minMinor: "1000", action: { category: "groceries" } }, id => id), "Содержит «MERCADONA» · списание · EUR · от 10,00 €");
  assert.equal(change("11000", "10000"), "+10 %");
  assert.equal(change("9000", "10000"), "−10 %");
  assert.equal(change("0", "0"), null);
  assert.equal(change("500", "0"), null);
  assert.deepEqual(recentMonths("2026-01-15", 3), ["2026-01", "2025-12", "2025-11"]);
});
