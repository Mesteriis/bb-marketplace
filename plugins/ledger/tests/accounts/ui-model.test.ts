import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceText, parseCurrencies, statementFormatOf } from "../../src/ui/accounts/model.ts";

const nb = " ";

test("формат выписки по файлу", () => {
  assert.equal(statementFormatOf("Movimientos.XLSX", ""), "bbva-xlsx");
  assert.equal(statementFormatOf("spravka.pdf", ""), "tbank-pdf");
  assert.equal(statementFormatOf("revolut.csv", "﻿Тип,Продукт,Дата начала\n"), "revolut-csv");
  assert.equal(statementFormatOf("bank.csv", "id,date,amount,currency,description\n"), "csv");
  assert.equal(statementFormatOf("bank.ofx", ""), null);
});

test("остаток и долг словами", () => {
  assert.equal(balanceText({ currency: "EUR", product: "", on: "2026-11-30", minor: "123456", debtMinor: null }),
    `1${nb}234,56${nb}€ · на 30.11.2026`);
  assert.equal(balanceText({ currency: "EUR", product: "Сбережения", on: "2026-11-30", minor: "50005", debtMinor: null }),
    `Сбережения: 500,05${nb}€ · на 30.11.2026`);
  assert.equal(balanceText({ currency: "RUB", product: "", on: "2026-11-20", minor: "-4500000", debtMinor: "4500000" }, "30000000"),
    `Долг 45${nb}000,00${nb}₽ из 300${nb}000,00${nb}₽ · на 20.11.2026`);
  assert.deepEqual(parseCurrencies("eur, USD;eur"), ["EUR", "USD"]);
});
