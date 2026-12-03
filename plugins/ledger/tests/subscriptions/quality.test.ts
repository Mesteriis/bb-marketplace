// Detection quality on synthetic shapes of the owner's real cases (review of 4052689d on a copy of the live base).
import assert from "node:assert/strict";
import { test } from "node:test";
import { detect, type Charge } from "../../src/core/subscriptions/detect.ts";
import { forecast } from "../../src/core/subscriptions/forecast.ts";
import { resolveSubscriptions } from "../../src/core/subscriptions/resolve.ts";

let sequence = 0;
function charge(date: string, minor: string, description: string, extra: Partial<Charge> = {}): Charge {
  sequence++;
  return { account: "acct-es", id: `q-${String(sequence).padStart(5, "0")}`, date, minor, currency: "EUR", description,
    region: "ES", sphere: "personal", category: null, ...extra };
}
const months12 = ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09",
  "2026-10", "2026-11"];
const jitter = [0, 1, -1, 2, -2, 0, 1, -1, 2, 0, -2, 1];
const day = (month: string, nominal: number, shift: number) => {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1, nominal + shift)).toISOString().slice(0, 10);
};

test("один получатель — пять подписок разных сумм и дней, рост цены в одной, разовые покупки не мешают", () => {
  const apple = "APPLE.COM/BILL · Pago con tarjeta · •• 1111";
  const rows = [
    ...months12.map((month, index) => charge(day(month, 13, jitter[index]), "-399", apple)),
    ...months12.map((month, index) => charge(day(month, 14, jitter[(index + 3) % 12]), "-899", apple)),
    ...months12.map((month, index) => charge(day(month, 20, jitter[(index + 5) % 12]), "-299", apple)),
    ...months12.map((month, index) => charge(day(month, 23, jitter[(index + 7) % 12]), index < 7 ? "-3399" : "-3899", apple)),
    ...months12.map((month, index) => charge(day(month, 28, jitter[(index + 9) % 12]), "-1099", apple)),
    // One-off purchases of other amounts.
    charge("2026-01-05", "-99", apple), charge("2026-03-17", "-1499", apple), charge("2026-05-02", "-4999", apple),
    charge("2026-06-09", "-199", apple), charge("2026-08-26", "-699", apple), charge("2026-10-11", "-2199", apple),
  ];
  const found = detect(rows, "2026-12-03");
  assert.deepEqual(found.map(row => [row.expectedMinor, row.period, row.priceRise]), [
    ["299", "month", false], ["399", "month", false], ["899", "month", false], ["1099", "month", false], ["3899", "month", true],
  ]);
  assert.deepEqual(found.map(row => row.operations.length), [12, 12, 12, 12, 12]);
});

test("сумма плавает от курса (±10 %), день — первое/последнее число месяца; второй тариф в том же месяце", () => {
  const fireflies = "FIREFLIES.AI · Pago con tarjeta · •• 1111";
  const ends = ["2025-12-31", "2026-02-01", "2026-02-28", "2026-03-31", "2026-05-01", "2026-05-31", "2026-07-01", "2026-07-31",
    "2026-08-31", "2026-10-01", "2026-10-31", "2026-11-30"];
  const sums = ["-1690", "-1720", "-1610", "-1890", "-1655", "-1802", "-1745", "-1601", "-1888", "-1712", "-1660", "-1790"];
  const rows = [
    ...ends.map((date, index) => charge(date, sums[index], fireflies)),
    ...months12.map((month, index) => charge(day(month, 9, jitter[index]), ["-450", "-463", "-441"][index % 3], fireflies)),
  ];
  const found = detect(rows, "2026-12-03");
  assert.deepEqual(found.map(row => [row.period, row.operations.length, row.lastMinor]), [["month", 12, "441"], ["month", 12, "1790"]]);
  assert.deepEqual(found.map(row => row.nextDate), ["2026-12-10", "2026-12-30"]);
});

test("продукты, кафе, транспорт, наличные и «Табак» с одинаковой суммой — не предлагаются; погашение карты — не подписка", () => {
  const rows = [
    ...months12.map((month, index) => charge(day(month, 6, jitter[index]), "-600", "Bazar jin 2", { category: "groceries" })),
    ...months12.map((month, index) => charge(day(month, 11, jitter[index]), "-1250", "C.ametller Origen sintetic", { category: "cafe" })),
    ...months12.map((month, index) => charge(day(month, 2, jitter[index]), "-5400", "Abono transporte sintetic", { category: "transport" })),
    ...months12.map((month, index) => charge(day(month, 3, jitter[index]), "-500", "Estanco sintetic 7", { category: "own-tobacco" })),
    ...months12.map((month, index) => charge(day(month, 25, 0), "-45000", `Adeudo mensual de tarjeta ${index}`)),
    ...months12.map((month, index) => charge(day(month, 26, 0), "-1500000", "Погашение кредитной карты", { currency: "RUB", region: "RU" })),
  ];
  assert.deepEqual(detect(rows, "2026-12-03", { excludedCategories: new Set(["own-tobacco"]) }).map(row => row.title), []);
  // The owner may still add one himself: a manual template takes those charges.
  const manual = resolveSubscriptions(rows, [{ id: "5f0c1d6e-0000-4000-8000-000000000010", kind: "manual", title: "Абонемент",
    match: { kind: "contains", text: "abono transporte" }, minor: "5400", currency: "EUR", region: "ES", period: "month",
    nextDate: "2026-12-02", sphere: "personal", category: "transport" }], "2026-12-03", { excludedCategories: new Set(["own-tobacco"]) });
  assert.deepEqual(manual.map(row => [row.title, row.operations.length]), [["Абонемент", 12]]);
});

test("ежедневная привычная трата одной суммы — не подписка", () => {
  const rows: Charge[] = [];
  for (let index = 0; index < 120; index++) rows.push(charge(day("2026-08", 1, index), "-250", "Forn Sintetic"));
  assert.deepEqual(detect(rows, "2026-12-03"), []);
});

test("нет списаний дольше трёх периодов — «вероятно отменена», вне прогноза", () => {
  const rows = ["2024-03-07", "2024-04-07", "2024-05-07", "2024-06-07"].map(date => charge(date, "-999", "Synthetic Old Stream"));
  const subscriptions = resolveSubscriptions(rows, [], "2026-12-03");
  assert.deepEqual(subscriptions.map(row => [row.title, row.state]), [["Synthetic Old Stream", "likely_cancelled"]]);
  assert.deepEqual(forecast(subscriptions, "2026-12-03", "12m").payments, []);
  const recent = resolveSubscriptions(["2026-07-07", "2026-08-07", "2026-09-07"].map(date => charge(date, "-999", "Synthetic Fresh")),
    [], "2026-11-20");
  assert.deepEqual(recent.map(row => row.state), ["maybe_cancelled"]);
});
