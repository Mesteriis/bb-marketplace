// FX income: the rule as versions in time — a document takes the version in force on its own day; a later version leaves
// every earlier day as it was. Literals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fxIncomeRuleOn, fxIncomeRules } from "../../src/core/irpf/fx-income.ts";

test("Действующая версия: fx-income-1 с 01.01.2026; до неё — нет правила", () => {
  assert.deepEqual(fxIncomeRules.map(rule => [rule.id, rule.from, rule.source]),
    [["fx-income-1", "2026-01-01", "решение владельца 08.12.2026, ждёт бухгалтера (вопросы 76–78)"]]);
  assert.equal(fxIncomeRuleOn("2026-11-20")?.id, "fx-income-1");
  assert.equal(fxIncomeRuleOn("2025-12-31"), null);
});

test("Новая версия с 01.04.2027 не меняет дни до неё", () => {
  const rules = [...fxIncomeRules, { id: "fx-income-2", from: "2027-04-01", source: "ответ бухгалтера" }];
  assert.deepEqual(["2026-11-20", "2027-03-31", "2027-04-01"].map(day => fxIncomeRuleOn(day, rules)?.id), ["fx-income-1", "fx-income-1", "fx-income-2"]);
});
