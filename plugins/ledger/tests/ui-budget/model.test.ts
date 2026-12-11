import assert from "node:assert/strict";
import { test } from "node:test";
import { freeFigure, leftText, mandatoryDetail, paceText, parseSum, share, sumInput } from "../../src/ui/budget/model.ts";

const nb = " ";
const groceries = { category: "groceries", limitMinor: "60000", limitFrom: "2026-11", factMinor: "45000", leftMinor: "15000",
  expectedToDateMinor: "30000", paceOverMinor: "15000", over: false };

test("текст бюджета: темп, остаток, перерасход, доля полосы", () => {
  assert.equal(paceText(groceries, "EUR", 15, 30), `К 15-му ожидалось 300,00${nb}€ · перерасход темпа 150,00${nb}€`);
  assert.equal(paceText({ ...groceries, paceOverMinor: "0" }, "EUR", 30, 30), `За месяц план 600,00${nb}€ · в темпе`);
  assert.equal(paceText(groceries, "EUR", 0, 30), "Месяц ещё не начался.");
  assert.equal(leftText(groceries, "EUR"), `Осталось 150,00${nb}€`);
  assert.equal(leftText({ ...groceries, leftMinor: "-5000" }, "EUR"), `Перерасход 50,00${nb}€`);
  assert.equal(share(groceries), 75);
  assert.equal(share({ factMinor: "90000", limitMinor: "60000" }), 100);
  assert.equal(share({ factMinor: "-2000", limitMinor: "60000" }), 0);
});

test("обязательные: дата, состояние, диапазон, пометка оценки", () => {
  const row = { key: "r", kind: "recurring" as const, title: "Аренда", date: "2026-12-28", minor: "120000", minMinor: "115000", maxMinor: "140000",
    currency: "EUR", status: "expected" as const, source: "category" as const, subscriptionId: "r", category: "rent", review: null, note: null };
  assert.equal(mandatoryDetail(row), `28.12 · ожидается · диапазон 1${nb}150,00–1${nb}400,00${nb}€`);
  assert.equal(mandatoryDetail({ ...row, minMinor: null, maxMinor: null, status: "overdue", review: "needs_review" }), "28.12 · просрочено · оценка, ждёт бухгалтера");
});

test("суммы владельца: запятая и точка, пробелы, знак валюты; ноль только для остатка", () => {
  assert.equal(parseSum("600"), "60000");
  assert.equal(parseSum("1 200,5 €"), "120050");
  assert.equal(parseSum("88.56"), "8856");
  assert.equal(parseSum("0"), null);
  assert.equal(parseSum("0", true), "0");
  assert.equal(parseSum("-5"), null);
  assert.equal(parseSum("12,345"), null);
  assert.equal(sumInput("48000"), "480");
  assert.equal(sumInput("8856"), "88,56");
  assert.deepEqual(freeFigure({ freeMinor: "-5000", currency: "EUR" }), { label: "Не хватает", value: `50,00${nb}€`, tone: "error" });
});
