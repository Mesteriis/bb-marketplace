import assert from "node:assert/strict";
import { test } from "node:test";
import type { Envelope, RegionCash } from "../../src/core/cashflow/contract.ts";
import { accountRows, goalLine, summaryFigures } from "../../src/ui/overview/summary-model.ts";

const nb = " ";
const envelope = (id: Envelope["id"], title: string, minor: string | null, extra: Partial<Envelope> = {}): Envelope =>
  ({ id, title, currency: "EUR", minor, note: `Откуда ${title}`, lines: [], target: null, review: null, incoming: false, ...extra });
const spain = (envelopes: Envelope[], lines: RegionCash["lines"] = []): RegionCash =>
  ({ region: "ES", title: "Испания", currency: "EUR", lines, totals: [], envelopes, note: null });
const full = [
  envelope("accounts", "На счетах", "2482400", { target: "accounts" }),
  envelope("taxes", "Налоги", "1300000", { target: "tax" }),
  envelope("social", "Соцстрах", "80000"),
  envelope("subscriptions", "Подписки", "24400", { target: "subscriptions" }),
  envelope("receivable", "Взаиморасчёты", "1160000", { target: "invoices", incoming: true }),
  envelope("free", "Свободно", "1078000"),
];

test("four figures of the summary in the prototype's order, each sum in the region's currency", () => {
  const figures = summaryFigures(spain(full));
  assert.deepEqual(figures.map(row => [row.id, row.label, row.value]), [
    ["free", "Свободно сейчас", `10${nb}780,00${nb}€`],
    ["accounts", "На счетах", `24${nb}824,00${nb}€`],
    ["expected", "Ожидается по счетам", `11${nb}600,00${nb}€`],
    ["reserves", "Резервы и обязательства", `14${nb}044,00${nb}€`],
  ]);
  assert.deepEqual(figures.map(row => row.tone), ["success", "neutral", "neutral", "neutral"]);
  assert.deepEqual(figures.map(row => row.target), [null, "accounts", "invoices", "tax"]);
  assert.equal(figures[3].note, "Налоги · Соцстрах · Подписки");
});

test("the first figure shows what the money on the accounts consists of", () => {
  assert.deepEqual(summaryFigures(spain(full))[0].parts, [{ id: "free", share: 0.4343 }, { id: "reserves", share: 0.5657 }]);
  // Money on the accounts the envelopes do not explain is its own part.
  const loose = full.map(row => row.id === "free" ? { ...row, minor: "578000" } : row);
  assert.deepEqual(summaryFigures(spain(loose))[0].parts, [{ id: "free", share: 0.2328 }, { id: "reserves", share: 0.5657 }, { id: "other", share: 0.2014 }]);
});

test("a reserve without data makes the sum of the reserves unknown, never a partial sum", () => {
  const figures = summaryFigures(spain(full.map(row => row.id === "taxes" ? { ...row, minor: null } : row)));
  assert.deepEqual([figures[3].value, figures[3].note], ["нет данных", "нет данных: Налоги"]);
  assert.deepEqual(figures[0].parts, []);
});

test("more is reserved than there is: the free sum keeps its minus and loses the success ink", () => {
  const figures = summaryFigures(spain(full.map(row => row.id === "free" ? { ...row, minor: "-5000" } : row)));
  assert.deepEqual([figures[0].value, figures[0].tone, figures[0].parts], [`−50,00${nb}€`, "error", []]);
});

test("a region without envelopes: four figures without data", () => {
  assert.deepEqual(summaryFigures(spain([])).map(row => [row.value, row.tone]), Array(4).fill(["нет данных", "neutral"]));
});

test("the accounts' rows: the balance, its day, a missing statement", () => {
  const rows = accountRows(spain([], [
    { account: "bbva", title: "BBVA · Бизнес", currency: "EUR", minor: "1544000", on: "2026-12-09", stale: false, debt: false },
    { account: "card", title: "Кредитка", currency: "EUR", minor: "-20000", on: "2026-11-01", stale: true, debt: true },
    { account: "new", title: "Новый счёт", currency: "EUR", minor: null, on: null, stale: false, debt: false },
  ]));
  assert.deepEqual(rows, [
    { id: "bbva", title: "BBVA · Бизнес", note: "на 09.12.2026", value: `15${nb}440,00${nb}€`, debt: false },
    { id: "card", title: "Кредитка", note: "устарел: на 01.11.2026", value: `−200,00${nb}€`, debt: true },
    { id: "new", title: "Новый счёт", note: "нет данных: загрузите выписку", value: "нет данных", debt: false },
  ]);
});

test("the goal: per cent saved, rounded down, and «saved of target»", () => {
  const goal = { title: "Первоначальный взнос", savedMinor: "400000", targetMinor: "5000000", deadline: null, state: "on_track" as const };
  assert.deepEqual(goalLine(goal, "EUR"), { title: "Первоначальный взнос", percent: 8, text: `4${nb}000,00${nb}€ из 50${nb}000,00${nb}€` });
  assert.deepEqual(goalLine({ ...goal, targetMinor: null }, "EUR"), { title: "Первоначальный взнос", percent: null, text: `4${nb}000,00${nb}€` });
  assert.deepEqual(goalLine({ ...goal, savedMinor: null }, "EUR"), { title: "Первоначальный взнос", percent: null, text: "нет данных" });
  assert.equal(goalLine(null, "EUR"), null);
  // Over the target the bar is full, not more.
  assert.equal(goalLine({ ...goal, savedMinor: "6000000" }, "EUR")?.percent, 100);
});
