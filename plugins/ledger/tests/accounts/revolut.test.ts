import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRevolut } from "../../src/core/accounts/revolut.ts";

const header = "Тип,Продукт,Дата начала,Дата выполнения,Описание,Сумма,Комиссия,Валюта,State,Остаток средств";
const rows = [
  "Пополнение,Текущий,2026-08-01 09:00:00,2026-08-01 09:00:05,Пополнение с карты,100.00,0.00,EUR,ВЫПОЛНЕНО,100.00",
  'Платеж по карте,Текущий,2026-08-02 12:00:00,2026-08-03 08:00:00,"Кафе, Синтетика",-12.50,0.00,EUR,ВЫПОЛНЕНО,87.50',
  "Платеж по карте,Текущий,2026-08-02 13:00:00,,Отменённая покупка,-5.00,0.00,EUR,ОТМЕНЕНО,",
  "Платеж по карте,Текущий,2026-08-04 10:00:00,,Блокировка отеля,-50.00,0.00,EUR,TEMP_BLOCK,",
  "Обмен валюты,Текущий,2026-08-05 10:00:00,2026-08-05 10:00:00,Обмен на USD,-20.00,0.20,EUR,ВЫПОЛНЕНО,67.30",
  "Обмен валюты,Текущий,2026-08-05 10:00:00,2026-08-05 10:00:00,Обмен из EUR,21.50,0.00,USD,ВЫПОЛНЕНО,21.50",
  "Банкомат,Текущий,2026-08-06 10:00:00,2026-08-06 10:00:00,Банкомат 4111111111111111,-10.00,1.00,USD,ВЫПОЛНЕНО,10.50",
  "Вознаграждение,Сбережения,2026-08-07 00:00:00,2026-08-07 00:00:00,Проценты,0.05,0.00,EUR,ВЫПОЛНЕНО,500.05",
];
const csv = [header, ...rows].join("\n") + "\n";

test("Revolut: выполненные операции, комиссия отдельной операцией, остатки по продукту и валюте", () => {
  const statement = parseRevolut("revolut", csv);
  assert.deepEqual(statement.operations.map(row => [row.id, row.date, row.minor, row.currency, row.description]), [
    ["revolut:Текущий:EUR:2026-08-01T09:00:05:10000:0:10000", "2026-08-01", "10000", "EUR", "Пополнение: Пополнение с карты"],
    ["revolut:Текущий:EUR:2026-08-03T08:00:00:-1250:0:8750", "2026-08-03", "-1250", "EUR", "Платеж по карте: Кафе, Синтетика"],
    ["revolut:Текущий:EUR:2026-08-05T10:00:00:-2000:20:6730", "2026-08-05", "-2000", "EUR", "Обмен валюты: Обмен на USD"],
    ["revolut:Текущий:EUR:2026-08-05T10:00:00:-2000:20:6730:fee", "2026-08-05", "-20", "EUR", "Комиссия Revolut · Обмен валюты: Обмен на USD"],
    ["revolut:Текущий:USD:2026-08-05T10:00:00:2150:0:2150", "2026-08-05", "2150", "USD", "Обмен валюты: Обмен из EUR"],
    ["revolut:Текущий:USD:2026-08-06T10:00:00:-1000:100:1050", "2026-08-06", "-1000", "USD", "Банкомат: Банкомат •• 1111"],
    ["revolut:Текущий:USD:2026-08-06T10:00:00:-1000:100:1050:fee", "2026-08-06", "-100", "USD", "Комиссия Revolut · Банкомат: Банкомат •• 1111"],
    ["revolut:Сбережения:EUR:2026-08-07T00:00:00:5:0:50005", "2026-08-07", "5", "EUR", "[Сбережения] Вознаграждение: Проценты"],
  ]);
  assert.ok(statement.operations.every(row => row.account === "revolut"));
  assert.deepEqual(statement.balances, [
    { currency: "EUR", product: "Текущий", on: "2026-08-05", minor: "6730" },
    { currency: "USD", product: "Текущий", on: "2026-08-06", minor: "1050" },
    { currency: "EUR", product: "Сбережения", on: "2026-08-07", minor: "50005" },
  ]);
  assert.deepEqual(statement.skipped, { "ОТМЕНЕНО": 1, "TEMP_BLOCK": 1 });
});

test("Revolut: разрыв цепочки остатков отклоняет выписку", () => {
  const broken = [header, rows[0], rows[1].replace(",87.50", ",88.50")].join("\n");
  assert.throws(() => parseRevolut("revolut", broken), /Цепочка остатков Revolut не сходится: строка 3/u);
});

test("Revolut: выписка от новых к старым читается так же", () => {
  const forward = parseRevolut("revolut", csv);
  const backward = parseRevolut("revolut", [header, ...rows.slice().reverse()].join("\n"));
  assert.deepEqual(new Set(backward.operations.map(row => row.id)), new Set(forward.operations.map(row => row.id)));
  assert.deepEqual([...backward.balances].sort((a, b) => a.on.localeCompare(b.on)), [...forward.balances].sort((a, b) => a.on.localeCompare(b.on)));
});

test("Revolut: чужая шапка отклоняется", () => {
  assert.throws(() => parseRevolut("revolut", "id,date,amount,currency,description\n"), /шапка/u);
});
