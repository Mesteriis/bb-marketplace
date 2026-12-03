// Subscriptions, slice 2: manual constraints, a card change, «Возмещает», one payee in several spellings (synthetic).
import assert from "node:assert/strict";
import { test } from "node:test";
import { detect, type Charge } from "../../src/core/subscriptions/detect.ts";
import { forecast } from "../../src/core/subscriptions/forecast.ts";
import type { Decision } from "../../src/core/subscriptions/model.ts";
import { resolveSubscriptions } from "../../src/core/subscriptions/resolve.ts";

let sequence = 0;
function charge(date: string, minor: number, description: string, extra: Partial<Charge> = {}): Charge {
  sequence++;
  return { account: "acct-autonomo", id: `s2-${String(sequence).padStart(5, "0")}`, date, minor: `-${minor}`, currency: "EUR",
    description, region: "ES", sphere: "business", category: null, ...extra };
}
/** Day `day` of each month of 2026 from `from` (1–12) to `to`. */
const months = (day: number, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) =>
  `2026-${String(from + index).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
const manual = (id: string, title: string, day: number, nextDate: string): Decision => ({
  id, kind: "manual", title, match: { kind: "contains", text: "anthropic" }, minMinor: "15000", maxMinor: "22000",
  day: { day, tolerance: 3 }, minor: "19000", currency: "EUR", region: "ES", period: "month", nextDate, sphere: "business",
  category: "subscriptions",
});

test("1: четыре ручных Claude на один шаблон «anthropic» с разными днями не делят операции; спорное — к ближайшему дню", () => {
  const claude = "ANTHROPIC* CLAUDE MAX · Pago con tarjeta · •• 2222";
  const amounts = [16900, 18800, 20500, 17400, 19900, 18100, 20200, 17700, 19400, 18600, 20000, 17900];
  const rows = [
    ...months(3, 1, 12).map((date, index) => charge(date, amounts[index], claude)),
    charge("2026-11-13", 19100, claude), charge("2026-12-13", 18300, claude),
    // The 15th is two days from the 13th and one from the 16th: it belongs to the 16th.
    charge("2026-12-15", 20100, claude),
    charge("2026-11-19", 17600, claude), charge("2026-12-20", 18900, claude),
    // Not Claude's amount: stays outside the four.
    charge("2026-12-14", 2000, "ANTHROPIC* API CREDITS"),
  ];
  const decisions = [
    manual("5f0c1d6e-0000-4000-8000-00000000c003", "Claude 1", 3, "2027-01-03"),
    manual("5f0c1d6e-0000-4000-8000-00000000c013", "Claude 2", 13, "2027-01-13"),
    manual("5f0c1d6e-0000-4000-8000-00000000c016", "Claude 3", 16, "2027-01-16"),
    manual("5f0c1d6e-0000-4000-8000-00000000c019", "Claude 4", 19, "2027-01-19"),
  ];
  const result = resolveSubscriptions(rows, decisions, "2026-12-28");
  assert.deepEqual(result.map(row => [row.title, row.origin, row.operations.map(item => item.date.slice(5))]), [
    ["Claude 1", "manual", months(3, 1, 12).map(date => date.slice(5))],
    ["Claude 2", "manual", ["11-13", "12-13"]],
    ["Claude 3", "manual", ["12-15"]],
    ["Claude 4", "manual", ["11-19", "12-20"]],
  ]);
  // Every one of them is in the next 30 days, each on its own day.
  assert.deepEqual(forecast(result, "2026-12-28", "30d").payments.map(row => [row.title, row.date]), [
    ["Claude 1", "2027-01-03"], ["Claude 2", "2027-01-13"], ["Claude 3", "2027-01-15"], ["Claude 4", "2027-01-20"],
  ]);
});

test("2: подписка сменила карту (личная → autónomo) и текст — одна цепочка, без «отменена» + «новая»", () => {
  const rows = [
    ...months(15, 5, 10).map(date => charge(date, 22900, "OPENAI *CHATGPT SUBSCR", { account: "acct-personal", sphere: "personal" })),
    ...months(16, 11, 12).map(date => charge(date, 22900, "OpenAI Codex · Pago con tarjeta · •• 2222")),
    // The Pro plan of the same payee, two charges: not part of it.
    charge("2026-11-25", 51000, "OPENAI *CHATGPT PRO"), charge("2026-12-26", 51000, "OPENAI *CHATGPT PRO"),
  ];
  const codex = detect(rows, "2026-12-28").filter(row => row.expectedMinor === "22900");
  assert.deepEqual(codex.map(row => [row.operations.length, row.state, [...new Set(row.operations.map(item => item.account))]]),
    [[8, "active", ["acct-personal", "acct-autonomo"]]]);
});

test("4: «SPOTIFY P1234» и «Spotify Premium» — одна подписка; «Яндекс Плюс»/«YANDEX*PLUS»/«Яндекс» по кругу — месячная", () => {
  const spotify = [...months(20, 1, 6).map(date => charge(date, 1099, "SPOTIFY P1234ABCD", { sphere: "personal" })),
    ...months(20, 7, 11).map(date => charge(date, 1099, "Spotify Premium", { sphere: "personal" }))];
  assert.deepEqual(detect(spotify, "2026-12-01").map(row => [row.period, row.operations.length, row.state]), [["month", 11, "active"]]);
  const names = ["Яндекс Плюс", "YANDEX*PLUS", "Яндекс"];
  const yandex = months(10, 1, 11).map((date, index) => charge(date, 29900, names[index % 3], { currency: "RUB", region: "RU", sphere: "personal" }));
  assert.deepEqual(detect(yandex, "2026-12-01").map(row => [row.period, row.operations.length]), [["month", 11]]);
});

test("3: «Возмещает» — у подписки и в прогнозе (к возмещению), сфера autónomo", () => {
  const rows = months(16, 6, 12).map(date => charge(date, 22900, "OpenAI Codex", { sphere: "personal" }));
  const [found] = detect(rows, "2026-12-20");
  const decisions: Decision[] = [{ id: found.id, kind: "detected", anchor: found.operations.map(row => [row.account, row.id]),
    reimbursedBy: "client-itq" }];
  const [view] = resolveSubscriptions(rows, decisions, "2026-12-20");
  assert.deepEqual([view.reimbursedBy, view.sphere], ["client-itq", "business"]);
  const month = forecast([view], "2026-12-20", "30d");
  assert.deepEqual(month.payments.map(row => [row.date, row.minor, row.sphere, row.reimbursedBy]), [["2027-01-16", "22900", "business", "client-itq"]]);
  assert.deepEqual(month.totals, [{ region: "ES", currency: "EUR", sphere: "business", minor: "22900", count: 1, reimbursableMinor: "22900" }]);
});
