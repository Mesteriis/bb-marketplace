import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import type { Envelope, RegionCash } from "../../src/core/cashflow/contract.ts";
import type { RegionForecastView } from "../../src/core/forecast/contract.ts";
import { OverviewSummary, type OverviewSummaryProps } from "../../src/ui/overview/summary.ts";
import { elements } from "../ui-kit/tree.ts";

const nb = " ";
const envelope = (id: Envelope["id"], title: string, minor: string, target: Envelope["target"] = null): Envelope =>
  ({ id, title, currency: "EUR", minor, note: `Откуда ${title}`, lines: [], target, review: null, incoming: false });
const cash: RegionCash = { region: "ES", title: "Испания", currency: "EUR", totals: [], note: null,
  lines: [{ account: "bbva", title: "BBVA · Бизнес", currency: "EUR", minor: "1544000", on: "2026-12-09", stale: false, debt: false, origin: null }],
  envelopes: [envelope("accounts", "На счетах", "2482400", "accounts"), envelope("taxes", "Налоги", "1404400", "tax"),
    envelope("receivable", "Взаиморасчёты", "1160000", "invoices"), envelope("free", "Свободно", "1078000")] };
const forecast = { region: "ES", currency: "EUR", opening: { minor: "1078000", lines: [] }, cushionMinor: null, firstDip: null,
  rows: [{ month: "2026-12", endMinor: "2064400" }, { month: "2027-01", endMinor: "2424400" }, { month: "2027-02", endMinor: "2784400" }] } as unknown as RegionForecastView;
const goal = { title: "Первоначальный взнос", savedMinor: "400000", targetMinor: "5000000", deadline: null, state: "on_track" as const };
const ready = <T>(value: T) => ({ status: "ready" as const, value });
const base: OverviewSummaryProps = { region: "ES", onRegion: () => undefined, horizon: 3, onHorizon: () => undefined,
  cash: ready(cash), forecast: ready(forecast), goals: ready([{ goal, currency: "EUR" }]), navigate: () => undefined };
const texts = (props: OverviewSummaryProps, type: string) => elements(h(OverviewSummary, props)).filter(node => node.type === type).map(node => node.text);

test("the summary: the region switch, four figures, the forecast with its horizon, the accounts and the goal", () => {
  const all = elements(h(OverviewSummary, base));
  assert.deepEqual([all[0].type, all[0].props["aria-label"]], ["section", "Сводка денег"]);
  assert.deepEqual(all.filter(node => node.props.role === "radiogroup").map(node => node.props["aria-label"]), ["Регион", "Горизонт прогноза"]);
  assert.deepEqual(all.filter(node => node.props.role === "radio").map(node => [node.text, node.props["aria-checked"]]),
    [["Все", false], ["Испания", true], ["Россия", false], ["Месяц", false], ["Квартал", true], ["Год", false]]);
  assert.deepEqual(all.filter(node => node.props.className === "ledger-summary-value").map(node => node.text),
    [`10${nb}780,00${nb}€`, `24${nb}824,00${nb}€`, `11${nb}600,00${nb}€`, `14${nb}044,00${nb}€`]);
  assert.deepEqual(texts(base, "h2"), ["Прогноз остатка", "Счета и накопления"]);
  assert.deepEqual(all.filter(node => node.props.className === "ledger-summary-forecast-figure").map(node => node.text), [`27${nb}844,00${nb}€`]);
  assert.equal(all.filter(node => node.type === "svg").length, 1);
  assert.deepEqual(all.filter(node => node.props.className === "ledger-summary-account-title").map(node => node.text), ["BBVA · Бизнес"]);
  // The bank's mark is decoration: its first letter, hidden from a screen reader that already hears the title.
  assert.deepEqual(all.filter(node => node.props.className === "ledger-summary-account-badge").map(node => [node.text, node.props["aria-hidden"]]), [["B", true]]);
  const bar = all.find(node => node.props.role === "progressbar");
  assert.deepEqual([bar?.props["aria-label"], bar?.props["aria-valuenow"]], ["Первоначальный взнос", 8]);
});

test("a figure leads to its source; the choice of the region and of the horizon is reported", () => {
  const seen: string[] = [];
  const all = elements(h(OverviewSummary, { ...base, navigate: target => seen.push(target), onRegion: id => seen.push(id), onHorizon: value => seen.push(String(value)) }));
  const links = all.filter(node => node.type === "button" && node.props.className === "ledger-text-link");
  assert.deepEqual(links.map(node => node.text), ["К счетам", "К взаиморасчётам", "К налогам"]);
  for (const link of links) (link.props.onClick as () => void)();
  const radios = all.filter(node => node.props.role === "radio");
  (radios[0].props.onClick as () => void)();
  (radios[2].props.onClick as () => void)();
  (radios[5].props.onClick as () => void)();
  assert.deepEqual(seen, ["accounts", "invoices", "tax", "ALL", "RU", "12"]);
});

test("the money is still loading: one status line; the forecast does not wait for it", () => {
  const all = elements(h(OverviewSummary, { ...base, cash: { status: "loading" } }));
  assert.deepEqual(all.filter(node => node.props.role === "status").map(node => node.text), ["Загрузка сводки…"]);
  assert.equal(all.filter(node => node.props.className === "ledger-summary-value").length, 0);
  assert.equal(all.filter(node => node.type === "svg").length, 1);
});

test("a part that failed names itself in place; the rest is shown", () => {
  const all = elements(h(OverviewSummary, { ...base, forecast: { status: "error", message: "Прогноз недоступен" }, goals: ready([]) }));
  assert.deepEqual(all.filter(node => node.props.role === "alert").map(node => node.text), ["Прогноз недоступен"]);
  assert.equal(all.filter(node => node.props.className === "ledger-summary-value").length, 4);
  assert.equal(all.filter(node => node.props.role === "progressbar").length, 0);
});

// A2: «Все» — one sum in euros «в эквиваленте».
test("«Все»: the line about the rate under the switch, the forecast's caption says the rate, every region's goal", () => {
  const rateText = "Рубли пересчитаны в евро по курсу ЦБ РФ на 09.12.2026.";
  const all = elements(h(OverviewSummary, { ...base, region: "ALL", equivalent: ready(rateText), forecastNote: "рубли по курсу на сегодня",
    goals: ready([{ goal, currency: "EUR" }, { goal: { ...goal, title: "Подушка", savedMinor: "5000000", targetMinor: "10000000" }, currency: "RUB" }]) }));
  assert.deepEqual(all.filter(node => node.props.role === "radio" && node.props["aria-checked"]).map(node => node.text), ["Все", "Квартал"]);
  assert.deepEqual(all.filter(node => node.props.className === "ledger-summary-equivalent").map(node => node.text), [rateText]);
  assert.deepEqual(all.filter(node => node.props.className === "ledger-summary-forecast-caption").map(node => node.text),
    ["На конец периода: февраль 2027 · рубли по курсу на сегодня"]);
  assert.deepEqual(all.filter(node => node.props.role === "progressbar").map(node => [node.props["aria-label"], node.props["aria-valuenow"]]),
    [["Первоначальный взнос", 8], ["Подушка", 50]]);
  assert.equal(all.some(node => node.text === `50${nb}000,00${nb}₽ из 100${nb}000,00${nb}₽`), true);
});

test("a region alone has no line about the rate; a rate still loading or failed says so in place", () => {
  const alone = elements(h(OverviewSummary, base));
  assert.equal(alone.filter(node => node.props.className === "ledger-summary-equivalent").length, 0);
  const loading = elements(h(OverviewSummary, { ...base, region: "ALL", equivalent: { status: "loading" } }));
  assert.deepEqual(loading.filter(node => node.props.role === "status").map(node => node.text), ["Загрузка курса ЦБ РФ…"]);
  const failed = elements(h(OverviewSummary, { ...base, region: "ALL", equivalent: { status: "error", message: "Курс недоступен" } }));
  assert.deepEqual(failed.filter(node => node.props.role === "alert").map(node => node.text), ["Курс недоступен"]);
});

// Review of A2: without a rate the combined forecast has nothing to draw, and the reason is the rate, not the accounts.
test("an empty chart says the reason it is given", () => {
  const nothing = { currency: "EUR", incomeGap: null, opening: { minor: null }, rows: [{ month: "2026-12", endMinor: null }] };
  const said = (props: Partial<OverviewSummaryProps>) => elements(h(OverviewSummary, { ...base, forecast: ready(nothing), ...props }))
    .filter(node => node.props.className === "ledger-line-empty").map(node => node.text);
  assert.deepEqual(said({}), ["Прогнозу не от чего считать: нет остатка на счетах."]);
  assert.deepEqual(said({ region: "ALL", forecastEmpty: "Нет курса ЦБ РФ: сводный прогноз не считается." }), ["Нет курса ЦБ РФ: сводный прогноз не считается."]);
});

// Stage B: the prototype's two rows — the forecast with «Требует внимания», the invoices with the accounts.
test("with the cards of stage B the accounts move to the second row, beside the invoices", () => {
  const attention = h("section", { "aria-label": "Требует внимания" });
  const invoices = h("section", { "aria-label": "Счета и поступления" });
  const order = (props: Partial<OverviewSummaryProps>) => elements(h(OverviewSummary, { ...base, ...props }))
    .filter(node => node.type === "section").map(node => node.props["aria-label"]);
  assert.deepEqual(order({ attention, invoices }), ["Сводка денег", "Прогноз остатка", "Требует внимания", "Счета и поступления", "Счета и накопления"]);
  // Russia issues no invoices: the accounts stand alone in their row.
  assert.deepEqual(order({ attention }), ["Сводка денег", "Прогноз остатка", "Требует внимания", "Счета и накопления"]);
  const rows = elements(h(OverviewSummary, { ...base, attention })).filter(node => node.props.className === "ledger-summary-second");
  assert.deepEqual(rows.map(node => node.props["data-single"]), [true]);
  // Without them (a host that gives none) the accounts stay beside the forecast, as in A1.
  assert.deepEqual(order({}), ["Сводка денег", "Прогноз остатка", "Счета и накопления"]);
});

// The note about the rate belongs to a counted end of the period, not to the sentence that says nothing is counted.
test("the forecast's caption takes the note only when the period's end is counted", () => {
  const gap = { currency: "EUR", incomeGap: "2026-12", opening: { minor: "850000" }, rows: [{ month: "2026-12", endMinor: null }] };
  const captions = elements(h(OverviewSummary, { ...base, forecast: ready(gap), forecastNote: "рубли по курсу на сегодня" }))
    .filter(node => node.props.className === "ledger-summary-forecast-caption").map(node => node.text);
  assert.deepEqual(captions, ["Нет данных о поступлениях (декабрь 2026 и далее): остаток не считается."]);
});

// Stage C: the envelopes left «Обзор»; the first figure leads to them, as the prototype's «Состав суммы».
test("«Состав суммы» on the first figure opens the envelopes; without a place to open there is no such link", () => {
  let opened = 0;
  const links = (props: Partial<OverviewSummaryProps>) => elements(h(OverviewSummary, { ...base, ...props }))
    .filter(node => node.type === "button" && node.props.className === "ledger-text-link");
  const withIt = links({ onComposition: () => { opened++; } });
  assert.deepEqual(withIt.map(node => node.text), ["Состав суммы", "К счетам", "К взаиморасчётам", "К налогам"]);
  (withIt[0].props.onClick as () => void)();
  assert.equal(opened, 1);
  assert.deepEqual(links({}).map(node => node.text), ["К счетам", "К взаиморасчётам", "К налогам"]);
});

// Review of stage C: a session with the registry right but without the archive lands on «Обзор» — it must be told where its
// data is, not left at a notice.
test("without the archive right the summary says so and leads to the contract's month", async () => {
  const { SummaryUnavailable } = await import("../../src/ui/overview/unavailable.ts");
  let opened = 0;
  const tree = elements(h(SummaryUnavailable, { onMonth: () => { opened++; } }));
  assert.deepEqual(tree.filter(node => node.props.role === "status").map(node => node.text), ["Сводка денег доступна с правом на архив."]);
  const button = tree.find(node => node.type === "button");
  assert.equal(button?.text, "Открыть «Месяц договора»");
  (button?.props.onClick as () => void)();
  assert.equal(opened, 1);
  // Without a place to lead to (no registry right either) there is no button.
  assert.equal(elements(h(SummaryUnavailable, {})).filter(node => node.type === "button").length, 0);
});

test("a part that loads or fails stands in its part's place of the wide layout: the money in the figures' column, the rate under the switch", () => {
  const slots = (props: OverviewSummaryProps) => elements(h(OverviewSummary, props))
    .filter(node => node.props.role === "status" || node.props.role === "alert").map(node => [node.text, node.props.className]);
  assert.deepEqual(slots({ ...base, cash: { status: "loading" } }), [["Загрузка сводки…", "ledger-summary-muted ledger-summary-figures-state"]]);
  assert.deepEqual(slots({ ...base, cash: { status: "error", message: "Деньги недоступны" } }), [["Деньги недоступны", "ledger-summary-problem ledger-summary-figures-state"]]);
  assert.deepEqual(slots({ ...base, region: "ALL", equivalent: { status: "loading" } }), [["Загрузка курса ЦБ РФ…", "ledger-summary-muted ledger-summary-equivalent"]]);
  assert.deepEqual(slots({ ...base, region: "ALL", equivalent: { status: "error", message: "Курс недоступен" } }), [["Курс недоступен", "ledger-summary-problem ledger-summary-equivalent"]]);
});
