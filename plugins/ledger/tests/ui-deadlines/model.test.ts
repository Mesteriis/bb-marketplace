// «Сроки» (docs/specs/2026-12-13-ui-deadlines-design.md): the next thirty days of taxes, subscriptions, the contracts'
// notices and the radar on one axis, by day; what is overdue first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deadlineDays, type DeadlineSources } from "../../src/ui/deadlines/model.ts";

const nb = " ";
const quarter = (quarter: number, dueOn: string, state: string, unpaidMinor: string | null) =>
  ({ quarter, dueOn, state, unpaidMinor }) as NonNullable<DeadlineSources["tax"]>["quarters"][number];
const sources: DeadlineSources = {
  today: "2026-12-13",
  tax: { year: 2026, quarters: [quarter(3, "2026-10-20", "paid", "0"), quarter(4, "2027-01-20", "accruing", "45000")], carryover: [{ year: 2025, quarter: 4, dueOn: "2026-01-30", unpaidMinor: "12000" }] },
  subscriptions: [
    { subscriptionId: "s1", title: "Synthetic Cloud", date: "2026-12-15", minor: "1999", currency: "EUR", state: "active" },
    { subscriptionId: "s2", title: "Синтетический сервис", date: "2026-12-20", minor: "29900", currency: "RUB", state: "maybe_cancelled" },
    { subscriptionId: "s3", title: "Far Away", date: "2027-01-20", minor: "500", currency: "EUR", state: "active" },
  ],
  contracts: [{ contractId: "k1", clientId: "c1", clientName: "Synthetic Client", reference: "SC-2026-01", label: "Уведомление о расторжении", lastSendDay: "2026-12-15" }],
  radar: [{ on: "2027-01-01", what: "effect", id: "r1", title: "Новый порог IVA" }, { on: "2027-03-01", what: "filing", id: "r2", title: "Далеко" }],
};

test("the days in order, overdue first; what is beyond thirty days is left out", () => {
  const days = deadlineDays(sources);
  assert.deepEqual(days.map(day => [day.day, day.title]), [
    ["past", "Срок прошёл"],
    ["2026-12-15", "вт, 15.12.2026 · через 2 дня"],
    ["2026-12-20", "вс, 20.12.2026 · через 7 дней"],
    ["2027-01-01", "пт, 01.01.2027 · через 19 дней"],
  ]);
});

test("each row: what, whose, how much in its own currency, where it is handled", () => {
  const [overdue, first, second, third] = deadlineDays(sources);
  assert.deepEqual(overdue.rows, [{ key: "tax:2025:4", kind: "tax", title: "Модель 130 · IV квартал 2025", detail: `срок 30.01.2026 · не внесено`, value: `120,00${nb}€`, tone: "error", target: "tax" }]);
  assert.deepEqual(first.rows, [
    { key: "contract:k1:2026-12-15", kind: "contract", title: "Уведомление о расторжении", detail: "Synthetic Client · SC-2026-01 · последний день отправки", value: "", tone: "warning", target: "contracts", contractId: "k1", clientId: "c1" },
    { key: "subscription:s1:2026-12-15", kind: "subscription", title: "Synthetic Cloud", detail: "списание подписки", value: `19,99${nb}€`, tone: "neutral", target: "subscriptions" },
  ]);
  assert.deepEqual(second.rows, [{ key: "subscription:s2:2026-12-20", kind: "subscription", title: "Синтетический сервис", detail: "списание подписки · под вопросом", value: `299,00${nb}₽`, tone: "neutral", target: "subscriptions" }]);
  assert.deepEqual(third.rows, [{ key: "radar:r1", kind: "radar", title: "Новый порог IVA", detail: "радар · вступает в силу", value: "", tone: "neutral", target: "radar" }]);
});

test("the quarter due within thirty days is a row of its day; a paid one is not", () => {
  const days = deadlineDays({ ...sources, today: "2027-01-02", tax: { ...sources.tax!, carryover: [] } });
  const tax = days.flatMap(day => day.rows).filter(row => row.kind === "tax");
  assert.deepEqual(tax, [{ key: "tax:2026:4", kind: "tax", title: "Модель 130 · IV квартал 2026", detail: "срок 20.01.2027 · оценка, ждёт бухгалтера", value: `450,00${nb}€`, tone: "warning", target: "tax" }]);
  assert.equal(days.find(day => day.rows.includes(tax[0]))?.title, "ср, 20.01.2027 · через 18 дней");
});

test("a quarter without a sum says so; today and tomorrow are said in words", () => {
  const days = deadlineDays({ ...sources, today: "2027-01-19", tax: { year: 2026, quarters: [quarter(4, "2027-01-20", "due", null)], carryover: [] }, subscriptions: [{ ...sources.subscriptions[2], date: "2027-01-19" }], contracts: [], radar: [] });
  assert.deepEqual(days.map(day => day.title), ["вт, 19.01.2027 · сегодня", "ср, 20.01.2027 · завтра"]);
  assert.equal(days[1].rows[0].value, "нет данных");
  assert.deepEqual(deadlineDays({ ...sources, tax: { year: 2026, quarters: [], carryover: [] }, subscriptions: [], contracts: [], radar: [] }), []);
});

test("a quarter the server cannot tell paid «требует сверки»: past its date it stands with the past dates, not as a debt", () => {
  const days = deadlineDays({ ...sources, subscriptions: [], contracts: [], radar: [],
    tax: { year: 2026, quarters: [quarter(3, "2026-10-20", "review", "30000")], carryover: [{ year: 2025, quarter: 4, dueOn: "2026-01-30", unpaidMinor: "12000", review: true }] } });
  assert.deepEqual(days.map(day => [day.day, day.title, day.rows.map(row => [row.title, row.detail, row.tone])]), [
    ["past", "Срок прошёл", [
      ["Модель 130 · IV квартал 2025", "срок 30.01.2026 · требует сверки", "warning"],
      ["Модель 130 · III квартал 2026", "срок 20.10.2026 · требует сверки", "warning"],
    ]],
  ]);
});

test("without the tax target the other sources are still listed", () => {
  const days = deadlineDays({ ...sources, tax: null });
  assert.deepEqual(days.map(day => day.day), ["2026-12-15", "2026-12-20", "2027-01-01"]);
});
