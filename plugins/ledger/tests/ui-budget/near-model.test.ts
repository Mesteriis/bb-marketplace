// The neighbours of a «Cash Flow» sub-page in the wide dashboard's right column: «Бюджет» and «Конверты» in a short
// form (docs/specs/2026-12-11-ui-wide-dashboard-design.md, S4). The sums are the screens' own, never counted again.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import type { Envelope, RegionCash } from "../../src/core/cashflow/contract.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import type { ForecastCardView } from "../../src/core/forecast/contract.ts";
import { nearBudget, nearEnvelopes, nearEnvelopesBoth, nearForecast } from "../../src/ui/budget/near-model.ts";

const nb = " ";
const month = (free: string, lines: readonly [string, string][]) => ({ month: "2026-12",
  ES: { currency: "EUR", freeMinor: free, freeLines: lines.map(([label, minor]) => ({ key: "income", label, minor })) },
  RU: { currency: "RUB", freeMinor: "-500000", freeLines: [] } }) as unknown as BudgetMonthView;

test("«Бюджет» beside: what is left free of the month and the lines it is made of, signs kept", () => {
  assert.deepEqual(nearBudget(month("794936", [["Доход", "1000000"], ["Обязательные", "-150000"], ["Бюджет", "-55064"]]), "ES"), {
    value: `7${nb}949,36${nb}€`, tone: "success", note: "Остаётся свободным · декабрь 2026",
    rows: [{ label: "Доход", value: `10${nb}000,00${nb}€` }, { label: "Обязательные", value: `−1${nb}500,00${nb}€` }, { label: "Бюджет", value: `−550,64${nb}€` }],
  });
});

test("«Бюджет» beside, a month that is short: «Не хватает» without a minus, in the region's currency", () => {
  assert.deepEqual(nearBudget(month("0", []), "RU"), { value: `5${nb}000,00${nb}₽`, tone: "error", note: "Не хватает · декабрь 2026", rows: [] });
});

const envelope = (id: Envelope["id"], title: string, minor: string | null): Envelope =>
  ({ id, title, currency: "EUR", minor, note: "", lines: [], target: null, review: null, incoming: false });
const cash = (envelopes: Envelope[]): RegionCash => ({ region: "ES", title: "Испания", currency: "EUR", lines: [], totals: [], note: null, envelopes });

test("«Конверты» beside: the free money and the three sums it comes from", () => {
  assert.deepEqual(nearEnvelopes(cash([envelope("accounts", "На счетах", "4186483"), envelope("taxes", "Налоги", "412000"),
    envelope("social", "Соцстрах", "198000"), envelope("subscriptions", "Подписки", "105831"), envelope("free", "Свободно", "3470652")])), {
    value: `34${nb}706,52${nb}€`, tone: "success", note: "Свободно · Испания",
    rows: [{ label: "На счетах", value: `41${nb}864,83${nb}€` }, { label: "Ожидается по счетам", value: `0,00${nb}€` },
      { label: "Резервы и обязательства", value: `7${nb}158,31${nb}€` }],
  });
});

test("«Конверты» beside without data: «нет данных», never a zero", () => {
  assert.deepEqual(nearEnvelopes(cash([envelope("accounts", "На счетах", null), envelope("free", "Свободно", null)])), {
    value: "нет данных", tone: "neutral", note: "Свободно · Испания",
    rows: [{ label: "На счетах", value: "нет данных" }, { label: "Ожидается по счетам", value: `0,00${nb}€` }, { label: "Резервы и обязательства", value: "нет данных" }],
  });
});

test("«Конверты» beside with a reserve that has no data: the sum is too large and says what is not subtracted, as «Обзор» does", () => {
  assert.deepEqual(nearEnvelopes(cash([envelope("accounts", "На счетах", "400000"), envelope("social", "Соцстрах", null),
    envelope("subscriptions", "Подписки", "150000"), envelope("free", "Свободно", "250000")])), {
    value: `2${nb}500,00${nb}€`, tone: "neutral", note: "Свободно · Испания · Не вычтено (нет данных): Соцстрах",
    rows: [{ label: "На счетах", value: `4${nb}000,00${nb}€` }, { label: "Ожидается по счетам", value: `0,00${nb}€` }, { label: "Резервы и обязательства", value: "нет данных" }],
  });
});

test("«Конверты» beside a page of both regions: Spain's free money first, Russia's in its own currency under it, never added", () => {
  const spain = cash([envelope("accounts", "На счетах", "4186483"), envelope("taxes", "Налоги", "412000"), envelope("social", "Соцстрах", "198000"),
    envelope("subscriptions", "Подписки", "105831"), envelope("free", "Свободно", "3470652")]);
  const russia: RegionCash = { region: "RU", title: "Россия", currency: "RUB", lines: [], totals: [], note: null,
    envelopes: [{ ...envelope("accounts", "На счетах", "-17562556"), currency: "RUB" }, { ...envelope("subscriptions", "Подписки", null), currency: "RUB" },
      { ...envelope("free", "Свободно", "-17617256"), currency: "RUB" }] };
  assert.deepEqual(nearEnvelopesBoth({ spain, russia } as unknown as CashflowView), {
    value: `34${nb}706,52${nb}€`, tone: "success", note: "Свободно · Испания",
    rows: [{ label: "На счетах", value: `41${nb}864,83${nb}€` }, { label: "Резервы и обязательства", value: `7${nb}158,31${nb}€` }],
    // Russia's sum stands apart, as a second sum in its own ink — not a line of Spain's (review of W2b).
    also: { note: "Свободно · Россия · Не вычтено (нет данных): Подписки", value: `−176${nb}172,56${nb}₽`, tone: "error" },
  });
});

const card = (es: ForecastCardView["ES"], ru: ForecastCardView["RU"]): ForecastCardView => ({ taxes: true, ES: es, RU: ru });
const goal = { title: "Машина", savedMinor: "150000", targetMinor: "600000", deadline: "2027-06-30", state: "on_track" as const };

test("«Прогноз» beside: Spain's first dip in the error ink, with the goal under it", () => {
  assert.deepEqual(nearForecast(card({ currency: "EUR", goal, firstDip: { month: "2027-02", endMinor: "-85000" } }, { currency: "RUB", goal: null, firstDip: null })), {
    value: `−850,00${nb}€`, tone: "error", note: "Провал с фев 2027 · Испания",
    rows: [{ label: "Цель «Машина»", value: `1${nb}500,00${nb}€ из 6${nb}000,00${nb}€` }],
  });
});

test("«Прогноз» beside without a dip: the goal is the sum; nothing says «провала нет» — the light read cannot know it", () => {
  assert.deepEqual(nearForecast(card({ currency: "EUR", goal, firstDip: null }, { currency: "RUB", goal: null, firstDip: null })), {
    value: `1${nb}500,00${nb}€ из 6${nb}000,00${nb}€`, tone: "neutral", note: "Цель «Машина» · Испания", rows: [],
  });
});

test("«Прогноз» beside with neither a dip nor a goal in Spain: a dash and the way to the forecast; Russia's dip is named", () => {
  assert.deepEqual(nearForecast(card({ currency: "EUR", goal: null, firstDip: null }, { currency: "RUB", goal: null, firstDip: { month: "2027-01", endMinor: "-4092048500" } })), {
    value: "—", tone: "neutral", note: "Здесь только первый провал и ближайшая цель: остальное — в прогнозе", rows: [],
    // A dip of Russia alone is a second sum in the error ink, not a quiet line (review of W2b).
    also: { note: "Провал с янв 2027 · Россия", value: `−40${nb}920${nb}485,00${nb}₽`, tone: "error" },
  });
});
