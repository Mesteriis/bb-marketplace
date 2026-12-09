// The exchange deal's core (small slice 18): the rate over every credit, the expected part's closing rule (window −1…+7
// days, one free operation of the same sum and currency; otherwise a question with the candidates), the month's totals
// with «ожидается». Expected values are the task's literals, written by hand. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dealRate, expectedClosing, expectedMonth } from "../../src/core/personal/exchange-deal.ts";

const expected = { account: "acct-b", minor: "83000", currency: "EUR", on: "2026-12-10" };
const op = (id: string, date: string, minor: string, account = "acct-b", currency = "EUR") => ({ account, id, date, minor, currency });

test("курс сделки: 150 000,00 RUB к 830,00 + 830,00 EUR — «90,36»; к одной половине — «180,72»", () => {
  assert.equal(dealRate(["-15000000"], ["83000", "83000"]), "90,36");
  assert.equal(dealRate(["-15000000"], ["83000"]), "180,72");
  assert.equal(dealRate(["-10000000", "-5000000"], ["83000", "83000"]), "90,36");
});

test("закрытие ожидаемого: та же сумма через 3 дня — закрыто; 829,50 — вопрос; две по 830,00 — вопрос; +8 — не закрывает", () => {
  const none = new Set<string>();
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-13", "83000")], none, null), { kind: "close", operation: op("s-1", "2026-12-13", "83000") });
  // Window edges: the day before the deal and seven days after it close; two days before and eight after do not.
  assert.equal(expectedClosing(expected, [op("s-1", "2026-12-09", "83000")], none, null).kind, "close");
  assert.equal(expectedClosing(expected, [op("s-1", "2026-12-17", "83000")], none, null).kind, "close");
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-08", "83000")], none, null), { kind: "wait" });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-18", "83000")], none, null), { kind: "wait" });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-13", "82950")], none, null),
    { kind: "question", reason: "different", candidates: [op("s-1", "2026-12-13", "82950")] });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-12", "83000"), op("s-2", "2026-12-14", "83000")], none, null),
    { kind: "question", reason: "several", candidates: [op("s-1", "2026-12-12", "83000"), op("s-2", "2026-12-14", "83000")] });
  // Another account, another currency, a debit, an operation another deal holds: not candidates.
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-13", "83000", "acct-a"), op("s-2", "2026-12-13", "83000", "acct-b", "USD"),
    op("s-3", "2026-12-13", "-83000"), op("s-4", "2026-12-13", "83000")], new Set(["acct-b\u0000s-4"]), null), { kind: "wait" });
  // Nothing in the window and the statement covers it (its last day after the deal's day + 7): the owner's question.
  assert.deepEqual(expectedClosing(expected, [], none, "2026-12-18"), { kind: "question", reason: "missing", candidates: [] });
  assert.deepEqual(expectedClosing(expected, [], none, "2026-12-17"), { kind: "wait" });
  assert.deepEqual(expectedClosing(expected, [op("s-1", "2026-12-18", "83000")], none, "2026-12-20"), { kind: "question", reason: "missing", candidates: [] });
});

test("месяц: ожидается по региону счёта, в его валюте; другой месяц и закрытое не считаются", () => {
  assert.deepEqual(expectedMonth("2026-12", [{ on: "2026-12-10", minor: "83000", currency: "EUR", region: "ES" },
    { on: "2026-11-30", minor: "10000", currency: "EUR", region: "ES" }, { on: "2026-12-10", minor: "500", currency: "USD", region: "ES" }]),
  { ES: "83000", RU: "0" });
});

test("прогноз: месяц со сделкой и ожиданием — строка обмена «ожидается по выписке <счёт>», а не «среднее − уже обменяно»", async () => {
  const { forecastMonths } = await import("../../src/core/forecast/build.ts");
  const { categoryList } = await import("../../src/core/personal/categories.ts");
  const op = (date: string, minor: string) => ({ account: "acct-a", id: `${date}:${minor}`, date, minor, currency: "EUR", region: "ES" as const,
    sphere: "exchange", category: null });
  // Three earlier months of 900 € each and 830 € already in December.
  const operations = [op("2026-09-10", "90000"), op("2026-10-10", "90000"), op("2026-11-10", "90000"), op("2026-12-11", "83000")];
  const input = { today: "2026-12-12", region: "ES" as const, operations, categories: categoryList([]), mandatoryRefs: new Set<string>(), limits: [],
    mandatory: new Map(), receipts: [], payslips: [] };
  const plain = forecastMonths(input);
  assert.deepEqual([plain[0].exchange?.minor, plain[0].exchange?.sources.map(row => row.label)],
    ["7000", ["Обмен валюты: среднее за 09.2026–11.2026 (пришло − ушло)", "Уже обменяно в этом месяце"]]);
  const expected = forecastMonths({ ...input, exchangeExpected: [{ month: "2026-12", minor: "83000", account: "Banco B Sintético" }] });
  assert.deepEqual(expected[0].exchange, { minor: "83000", byAverage: false,
    sources: [{ label: "Обмен: ожидается по выписке Banco B Sintético", minor: "83000" }] });
  // The next month keeps the average.
  assert.deepEqual([expected[1].exchange?.minor, expected[1].exchange?.byAverage], ["90000", true]);
});
