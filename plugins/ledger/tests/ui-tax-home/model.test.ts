// «Налоги», the area's first page: a digest read from the cashflow — nothing of it is counted by the page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import type { CashflowView, Envelope } from "../../src/core/cashflow/contract.ts";
import { taxesEnvelope } from "../../src/core/cashflow/envelopes.ts";
import { TaxHome } from "../../src/ui/tax-home/index.ts";
import { taxHome } from "../../src/ui/tax-home/model.ts";
import { elements } from "../ui-kit/tree.ts";

const nb = " ";
const taxes = (lines: Envelope["lines"]): Envelope => ({ id: "taxes", title: "Налоги", currency: "EUR", minor: "287221", note: "Оценка, ждёт бухгалтера · срок 01.02.2027",
  lines, target: "tax", review: "needs_review", incoming: false });
const view = (patch: { target?: object; aside?: object | null; lines?: Envelope["lines"]; russia?: string | null } = {}) => ({
  today: "2026-12-03",
  spain: { region: "ES", title: "Испания", currency: "EUR", lines: [], totals: [], note: null, envelopes: [taxes(patch.lines ?? [
    { label: "Требует сверки: III квартал 2026, срок 20.10.2026", minor: "287221" },
    { label: "Начислено за IV квартал на сегодня, срок 01.02.2027", minor: "0" },
    { label: "IVA не считается: нет данных", minor: null }])] },
  russia: { region: "RU", title: "Россия", currency: "RUB", lines: [], totals: [], envelopes: [], note: patch.russia === undefined ? "Налогов нет: НДФЛ удерживает работодатель." : patch.russia },
  taxTarget: { year: 2026, dueMinor: "287221", paidMinor: "0", paidKnown: false, otherPaidMinor: "281785", ...patch.target },
  setAside: patch.aside === undefined ? { overdueMinor: "0", neededMinor: "287221", reservedMinor: "287221", monthlyMinor: "0", months: 1, dueOn: "2027-02-01", review: "needs_review" } : patch.aside,
}) as unknown as CashflowView;

test("three figures: what is set aside, what is to pay, what is paid — the cashflow's own, estimates said as estimates", () => {
  const { figures, tag } = taxHome(view());
  assert.equal(tag, "Оценка, ждёт бухгалтера");
  assert.deepEqual(figures, [
    { id: "reserved", label: "Зарезервировано", value: `2${nb}872,21${nb}€`, note: "На счетах autónomo, в пределах нужного к сроку" },
    { id: "due", label: "Прогноз к уплате", value: `2${nb}872,21${nb}€`, note: "Modelo 130 · до конца 2026 года" },
    { id: "paid", label: "Уплачено за год", value: "нет данных об уплате", note: `Другие налоговые платежи, не отнесены к 130: 2${nb}817,85${nb}€` },
  ]);
});

test("the figures without data say so; payments known are a sum; taxes that cannot be counted are «не считается», never «nothing to keep»", () => {
  const noBalance = taxHome(view({ aside: { overdueMinor: "0", neededMinor: "287221", reservedMinor: null, monthlyMinor: "287221", months: 0, dueOn: "2027-02-01", review: "needs_review" } }));
  assert.deepEqual([noBalance.figures[0].value, noBalance.figures[0].note], ["нет данных", "Нет остатка счетов autónomo: загрузите выписку"]);
  assert.equal(noBalance.coverage?.percent, null);
  const paid = taxHome(view({ target: { paidKnown: true, paidMinor: "920000", otherPaidMinor: "0", dueMinor: null }, aside: null }));
  // The cashflow gives no «Отложить в этом месяце» only when the advances cannot be counted (review of the page, finding 1).
  assert.deepEqual(paid.figures.map(row => [row.value, row.note]), [["не считается", "Авансы Modelo 130 не считаются: нет данных для расчёта"],
    ["не считается", "Modelo 130 · до конца 2026 года"], [`9${nb}200,00${nb}€`, "Авансы Modelo 130"]]);
  assert.equal(paid.coverage, null);
  // Every advance paid and nothing accrues: the cashflow says it with zeros, and the page with «Откладывать не нужно».
  const done = taxHome(view({ aside: { overdueMinor: "0", neededMinor: "0", reservedMinor: "0", monthlyMinor: "0", months: 0, dueOn: null, review: "needs_review" } }));
  assert.deepEqual([done.figures[0].value, done.coverage?.percent, done.coverage?.text], [`0,00${nb}€`, 100, "Откладывать не нужно: авансы 130 внесены"]);
});

test("the calendar is the lines of the envelope «Налоги»: a debt and a check keep their word and tone; IVA leads to its section", () => {
  const { calendar } = taxHome(view({ lines: [
    { label: "Не внесено: II квартал 2026, срок 20.07.2026", minor: "120000" },
    { label: "Требует сверки: III квартал 2026, срок 20.10.2026", minor: "287221" },
    { label: "К уплате: IV квартал 2026, срок 01.02.2027", minor: "50000" },
    { label: "IVA к уплате за IV квартал, срок 01.02.2027", minor: "21000" },
    { label: "IVA не считается: нет данных", minor: null }] }));
  assert.deepEqual(calendar, [
    { label: "Не внесено: II квартал 2026, срок 20.07.2026", value: `1${nb}200,00${nb}€`, tone: "error", target: "cashflow" },
    { label: "Требует сверки: III квартал 2026, срок 20.10.2026", value: `2${nb}872,21${nb}€`, tone: "warning", target: "cashflow" },
    { label: "К уплате: IV квартал 2026, срок 01.02.2027", value: `500,00${nb}€`, tone: "warning", target: "cashflow" },
    { label: "IVA к уплате за IV квартал, срок 01.02.2027", value: `210,00${nb}€`, tone: "neutral", target: "spainTax" },
    { label: "IVA не считается: нет данных", value: "нет данных", tone: "neutral", target: "spainTax" },
  ]);
});

test("the coverage: the per cent on the autónomo account, the sums behind it and what to set aside", () => {
  assert.deepEqual(taxHome(view()).coverage, { percent: 100, text: "Откладывать не нужно: к 01.02.2027 на счёте autónomo хватает", overdue: null,
    rows: [["Отложено", `2${nb}872,21${nb}€`], ["Нужно к сроку", `2${nb}872,21${nb}€`], ["Откладывать в месяц", `0,00${nb}€`]] });
  const late = taxHome(view({ aside: { overdueMinor: "120000", neededMinor: "280000", reservedMinor: "100000", monthlyMinor: "140000", months: 1, dueOn: "2027-02-01", review: "needs_review" } })).coverage;
  assert.deepEqual([late?.percent, late?.overdue, late?.rows], [25, `Просрочено, внести сразу: 1${nb}200,00${nb}€`,
    [["Отложено", `1${nb}000,00${nb}€`], ["Нужно к сроку", `2${nb}800,00${nb}€`], ["Просрочено", `1${nb}200,00${nb}€`], ["Откладывать в месяц", `1${nb}400,00${nb}€`]]]);
});

test("the page: the tag, three figures, the calendar with «Детали», the coverage as a progress bar, the ways to the sections", () => {
  const opened: string[] = [];
  const tree = elements(h(TaxHome, { data: { status: "ready", value: view() }, onOpen: section => opened.push(section) }));
  assert.deepEqual([tree[0].type, tree[0].props["aria-label"]], ["section", "Сводка налогов"]);
  assert.deepEqual(tree.filter(node => node.type === "h2").map(node => node.text), ["Календарь обязательств", "Покрытие резерва", "Отчётность и бухгалтерия"]);
  assert.deepEqual(tree.filter(node => node.props.className === "ledger-taxhome-value").map(node => node.text), [`2${nb}872,21${nb}€`, `2${nb}872,21${nb}€`, "нет данных об уплате"]);
  assert.equal(tree.some(node => node.props.className === "ledger-badge" && node.text === "Оценка, ждёт бухгалтера"), true);
  const bar = tree.find(node => node.props.role === "progressbar");
  assert.deepEqual([bar?.props["aria-label"], bar?.props["aria-valuenow"]], ["Покрытие резерва", 100]);
  assert.equal(tree.some(node => node.text === "Россия: Налогов нет: НДФЛ удерживает работодатель."), true);
  const buttons = tree.filter(node => node.type === "button");
  assert.deepEqual(buttons.map(node => node.props["aria-label"] ?? node.text), [
    "Детали: Требует сверки: III квартал 2026, срок 20.10.2026", "Детали: Начислено за IV квартал на сегодня, срок 01.02.2027", "Детали: IVA не считается: нет данных",
    "Открыть: Налоги Испании", "Открыть: IRPF", "Открыть: Налоговое планирование", "Открыть: Книги", "Открыть: Периоды", "Открыть: Квартальный пакет",
    "Открыть: Архив AEAT", "Открыть: Фискальный радар"]);
  for (const button of buttons) (button.props.onClick as () => void)();
  assert.deepEqual(opened, ["cashflow", "cashflow", "spainTax", "spainTax", "irpf", "tax", "books", "periods", "quarter", "archive", "radar"]);
});

test("the page loading, failed, and with advances that cannot be counted", () => {
  const page = (data: Parameters<typeof TaxHome>[0]["data"]) => elements(h(TaxHome, { data, onOpen: () => undefined }));
  assert.deepEqual(page({ status: "loading" }).filter(node => node.props.role === "status").map(node => node.text), ["Загрузка налогов…"]);
  assert.deepEqual(page({ status: "error", message: "Нет доступа" }).filter(node => node.props.role === "alert").map(node => node.text), ["Нет доступа"]);
  const uncounted = page({ status: "ready", value: view({ aside: null, lines: [{ label: "IVA не считается: нет данных", minor: null }] }) });
  assert.equal(uncounted.filter(node => node.props.role === "progressbar").length, 0);
  assert.equal(uncounted.some(node => node.text === "Покрытие не считается: авансы Modelo 130 не посчитаны."), true);
});

// The tone and the way of a row are read from the line's first words: this test builds the lines with the cashflow's own
// `taxesEnvelope`, so a reworded line there fails here instead of silently losing its tone.
test("the calendar reads the cashflow's own lines: every state of a quarter and the IVA line", () => {
  const quarter = (index: number, state: string, unpaidMinor: string) => ({ quarter: index, state, dueOn: `2026-0${index * 3 + 1 > 9 ? 9 : index * 3 + 1}-20`, unpaidMinor });
  const target = { year: 2026, advanceMinor: "500000", quarter: null, carryover: [{ year: 2025, quarter: 4, dueOn: "2026-01-30", unpaidMinor: "10000" }],
    quarters: [quarter(1, "overdue", "20000"), quarter(2, "review", "30000"), { ...quarter(3, "due", "40000"), dueOn: "2026-10-20" }, { quarter: 4, state: "accruing", dueOn: "2027-02-01", unpaidMinor: "50000" }] };
  const lines = taxesEnvelope(target as never, { minor: "21000", label: "IVA за IV квартал, срок 01.02.2027" }).lines;
  assert.deepEqual(taxHome(view({ lines })).calendar.map(row => [row.tone, row.target]), [
    ["error", "cashflow"], ["error", "cashflow"], ["warning", "cashflow"], ["warning", "cashflow"], ["neutral", "cashflow"], ["neutral", "spainTax"]]);
  assert.deepEqual(taxHome(view({ lines: taxesEnvelope({ ...target, carryover: [{ ...target.carryover[0], review: true }] } as never, null).lines })).calendar
    .map(row => row.tone).filter((_, index) => index === 0 || index === 5), ["warning", "neutral"]);
});
