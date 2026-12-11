// «Обзор» A2: the money of «Все» — Spain's euros plus Russia's roubles at the Bank of Russia rate. The expected sums
// are counted by hand at 100 ₽ for 1 € unless a case says otherwise.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Envelope, RegionCash } from "../../src/core/cashflow/contract.ts";
import { combinedCash, combinedForecast, rateLine, type EurRate } from "../../src/ui/overview/combined-model.ts";
import { summaryFigures } from "../../src/ui/overview/summary-model.ts";

const nb = "\u00a0";
const rate: EurRate = { setOn: "2026-12-09", value: "100.0000", nominal: 1 };
const envelope = (id: Envelope["id"], title: string, currency: string, minor: string | null, extra: Partial<Envelope> = {}): Envelope =>
  ({ id, title, currency, minor, note: `Откуда ${title}`, lines: [], target: null, review: null, incoming: false, ...extra });
const line = (account: string, title: string, currency: string, minor: string) => ({ account, title, currency, minor, on: "2026-12-09", stale: false, debt: false, origin: null });
const spain = (envelopes: Envelope[] = [
  envelope("accounts", "На счетах", "EUR", "2482400", { target: "accounts" }), envelope("taxes", "Налоги", "EUR", "1300000", { target: "tax" }),
  envelope("social", "Соцстрах", "EUR", "80000"), envelope("subscriptions", "Подписки", "EUR", "24400"),
  envelope("receivable", "Ожидаемые поступления по счетам", "EUR", "1160000", { incoming: true }), envelope("free", "Свободно", "EUR", "1078000"),
]): RegionCash => ({ region: "ES", title: "Испания", currency: "EUR", lines: [line("bbva", "BBVA", "EUR", "2482400")], totals: [], envelopes, note: null });
const russia = (envelopes: Envelope[] = [
  envelope("accounts", "На счетах", "RUB", "31840000", { target: "accounts" }), envelope("subscriptions", "Подписки", "RUB", "2990000"),
  envelope("credit", "Кредитка", "RUB", "-3000000"), envelope("free", "Свободно", "RUB", "28850000"),
]): RegionCash => ({ region: "RU", title: "Россия", currency: "RUB", lines: [line("tbank", "Т-Банк", "RUB", "31840000")], totals: [], envelopes, note: "Налогов нет." });
const minors = (cash: RegionCash) => Object.fromEntries(cash.envelopes.map(row => [row.id, row.minor]));

test("«Все»: евро Испании плюс рубли России по курсу; ожидаемые поступления и налоги — испанские", () => {
  const all = combinedCash(spain(), russia(), rate);
  assert.deepEqual([all.region, all.title, all.currency], ["ES", "Все", "EUR"]);
  // 24 824,00 € + 318 400,00 ₽ / 100 = 28 008,00 €; 244,00 € + 29 900,00 ₽ / 100 = 543,00 €; 10 780,00 € + 288 500,00 ₽ / 100 = 13 665,00 €.
  assert.deepEqual(minors(all), { accounts: "2800800", taxes: "1300000", social: "80000", subscriptions: "54300", receivable: "1160000", free: "1366500" });
  assert.equal(all.envelopes[0].note, `Испания 24${nb}824,00${nb}€ + Россия 318${nb}400,00${nb}₽, в эквиваленте. Испания: Откуда На счетах Россия: Откуда На счетах`);
  assert.deepEqual(all.envelopes.map(row => row.currency), Array(6).fill("EUR"));
  assert.deepEqual(all.lines.map(row => [row.account, row.currency]), [["bbva", "EUR"], ["tbank", "RUB"]]);
});

test("«Все» в четырёх цифрах: суммы в евро, состав без «прочего» из-за округления", () => {
  const figures = summaryFigures(combinedCash(spain(), russia(), rate));
  assert.deepEqual(figures.map(row => row.value), [`13${nb}665,00${nb}€`, `28${nb}008,00${nb}€`, `11${nb}600,00${nb}€`, `14${nb}343,00${nb}€`]);
  // Reserves: 13 000,00 + 800,00 + 543,00 = 14 343,00; 28 008,00 − 13 665,00 − 14 343,00 = 0: nothing is left for «прочее».
  assert.deepEqual(figures[0].parts.map(row => row.id), ["free", "reserves"]);
  assert.deepEqual(figures.map(row => row.target), [null, "accounts", "invoices", "tax"]);
});

test("пересчёт: полцента вверх, знак сохраняется, номинал учитывается", () => {
  const only = (minor: string, quote: EurRate) => minors(combinedCash(spain([envelope("accounts", "На счетах", "EUR", "0")]),
    russia([envelope("accounts", "На счетах", "RUB", minor)]), quote)).accounts;
  // 2,00 ₽ at 400 ₽ for 1 € is half a cent: one cent, and minus one cent for a debt.
  assert.equal(only("200", { ...rate, value: "400.0" }), "1");
  assert.equal(only("-200", { ...rate, value: "400.0" }), "-1");
  assert.equal(only("-3000000", rate), "-30000");
  // 912,3450 ₽ for 10 €: 91 234,50 ₽ are 1 000,00 €.
  assert.equal(only("9123450", { ...rate, value: "912.3450", nominal: 10 }), "100000");
});

test("сторона без данных: цифра — «нет данных», а не сумма другой стороны", () => {
  const noRussia = combinedCash(spain(), russia([envelope("accounts", "На счетах", "RUB", null), envelope("free", "Свободно", "RUB", null)]), rate);
  assert.deepEqual([minors(noRussia).accounts, minors(noRussia).free], [null, null]);
  assert.equal(noRussia.envelopes[0].note, "Нет данных: Россия. Россия: Откуда На счетах");
  const noSpain = combinedCash(spain([envelope("accounts", "На счетах", "EUR", null), envelope("free", "Свободно", "EUR", null)]), russia(), rate);
  assert.deepEqual([minors(noSpain).accounts, noSpain.envelopes[0].note], [null, "Нет данных: Испания. Испания: Откуда На счетах"]);
  assert.deepEqual(summaryFigures(noRussia).slice(0, 2).map(row => row.value), ["нет данных", "нет данных"]);
});

test("курса нет: всё, где есть рубли, — без суммы и говорит почему; испанское остаётся", () => {
  const all = combinedCash(spain(), russia(), null);
  assert.deepEqual(minors(all), { accounts: null, taxes: "1300000", social: "80000", subscriptions: null, receivable: "1160000", free: null });
  assert.deepEqual([all.envelopes[0].note, all.envelopes.find(row => row.id === "subscriptions")?.title], ["Нет курса ЦБ РФ.", "Подписки (нет курса ЦБ РФ)"]);
  const figures = summaryFigures(all);
  assert.deepEqual(figures.map(row => row.value), ["нет данных", "нет данных", `11${nb}600,00${nb}€`, "нет данных"]);
  assert.equal(figures[3].note, "нет данных: Подписки (нет курса ЦБ РФ)");
});

test("прогноз «Все»: концы месяцев складываются, пропуск на одной стороне остаётся пропуском", () => {
  const es = { currency: "EUR", incomeGap: null, opening: { minor: "850000" }, rows: [{ month: "2026-12", endMinor: "900000" }, { month: "2027-01", endMinor: "950000" }] };
  const ru = { currency: "RUB", incomeGap: "2027-01", opening: { minor: "6000000" }, rows: [{ month: "2026-12", endMinor: "7000000" }, { month: "2027-01", endMinor: null }] };
  assert.deepEqual(combinedForecast(es, ru, rate), { currency: "EUR", incomeGap: "2027-01", opening: { minor: "910000" },
    rows: [{ month: "2026-12", endMinor: "970000" }, { month: "2027-01", endMinor: null }] });
  assert.deepEqual(combinedForecast(es, ru, null), { currency: "EUR", incomeGap: "2027-01", opening: { minor: null },
    rows: [{ month: "2026-12", endMinor: null }, { month: "2027-01", endMinor: null }] });
});

test("строка о курсе: день установки и курс; без курса — что сделать", () => {
  assert.equal(rateLine({ setOn: "2026-12-09", value: "91.2345", nominal: 1 }),
    `Рубли пересчитаны в евро по курсу ЦБ РФ на 09.12.2026: 91,2345${nb}₽ за 1${nb}€. Суммы в эквиваленте; налоги и книги считаются раздельно.`);
  assert.equal(rateLine({ setOn: "2026-12-08", value: "912.3450", nominal: 10 }).includes(`912,3450${nb}₽ за 10${nb}€`), true);
  assert.equal(rateLine(null), "Курса ЦБ РФ нет: сводная сумма недоступна. Обновите «Официальные курсы» в настройках Ledger.");
});

// Review of A2: the regions' own notes say what a sum leaves out (dollars apart, a stale balance, an account without a
// statement, the card's debt). The combined note keeps them, each under its region's name.
test("«Все» не теряет предупреждения регионов о неполноте суммы", () => {
  const es = spain([envelope("accounts", "На счетах", "EUR", "1000000", { note: "Есть устаревшие остатки — даты у счетов. USD — отдельно, не пересчитано." })]);
  const ru = russia([envelope("accounts", "На счетах", "RUB", "6000000", { note: "Не по всем счетам есть выписка. Долг по кредитке — со знаком минус, уже вычтен." })]);
  assert.equal(combinedCash(es, ru, rate).envelopes[0].note, `Испания 10${nb}000,00${nb}€ + Россия 60${nb}000,00${nb}₽, в эквиваленте. `
    + "Испания: Есть устаревшие остатки — даты у счетов. USD — отдельно, не пересчитано. "
    + "Россия: Не по всем счетам есть выписка. Долг по кредитке — со знаком минус, уже вычтен.");
});
