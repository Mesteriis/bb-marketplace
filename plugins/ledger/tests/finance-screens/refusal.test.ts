import assert from "node:assert/strict";
import { test } from "node:test";
import { LedgerClientError } from "../../src/adapters/bb/client/errors.ts";
import { billingRefusal } from "../../src/adapters/bb/finance-screens/refusal.ts";

function conflict(reason?: string) {
  return new LedgerClientError("conflict", undefined, reason);
}

test("billing conflicts show the server reason unless the calculation changed", () => {
  for (const reason of ["В договоре не выбрано правило пересчёта валюты.", "Условия договора не подтверждены.",
    "В договоре не настроены расчёты.", "Курс для расчёта отсутствует.", "Завершите открытые проверки месяца.",
    "Расход уже включён в другой расчёт."]) {
    const shown = billingRefusal(conflict(reason)) as LedgerClientError;
    assert.equal(shown.message, reason);
    assert.equal(shown.code, "conflict");
  }
  for (const reason of ["Данные изменились после предпросмотра.", "Появилась другая версия расчёта.",
    "Правило пересчёта валюты изменилось во время расчёта.", undefined]) {
    assert.equal((billingRefusal(conflict(reason)) as Error).message, "Данные Ledger изменились. Обновите их и повторите действие.");
  }
  const forbidden = new LedgerClientError("forbidden");
  assert.equal(billingRefusal(forbidden), forbidden);
  const plain = new Error("Сбой сети");
  assert.equal(billingRefusal(plain), plain);
});
