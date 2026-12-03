import assert from "node:assert/strict";
import { test } from "node:test";
import { amount } from "../../src/ui/kit/money.ts";
import { chartGroups, metrics, pendingRows, primaryRow } from "../../src/ui/overview/model.ts";
import type { OverviewSummary } from "../../src/core/workspace/overview.ts";

// Thousands and the currency sign are separated by a no-break space; the literals below spell it as " ".
const nb = " ";
const months = (rows: [string, string, string][]) => rows.map(([id, receivedMinor, spentMinor]) => ({ id, receivedMinor, spentMinor }));
const base: OverviewSummary = {
  currency: "EUR", contour: "autonomo",
  months: months([["2026-06", "0", "0"], ["2026-07", "0", "0"], ["2026-08", "0", "0"],
    ["2026-09", "520000", "160000"], ["2026-10", "735000", "248000"], ["2026-11", "640000", "185000"]]),
  otherExpenses: [], bank: [], close: null, meetings: 0, unassignedMeetings: 0, general: null, invoicesToIssue: [], problems: [], checks: [],
};

test("суммы с символом валюты и неразрывными пробелами", () => {
  assert.equal(amount("717500", "EUR"), `7${nb}175,00${nb}€`);
  assert.equal(amount("-5000", "RUB"), `−50,00${nb}₽`);
  assert.equal(amount("0", "EUR"), `0,00${nb}€`);
});

test("показатели месяца: тон по знаку разницы", () => {
  assert.deepEqual(metrics(base), [
    { id: "received", label: "Поступления", value: `6${nb}400,00${nb}€`, tone: "success" },
    { id: "spent", label: "Расходы", value: `1${nb}850,00${nb}€`, tone: "warning" },
    { id: "difference", label: "Разница", value: `4${nb}550,00${nb}€`, tone: "success" },
  ]);
  const loss = metrics({ ...base, months: months([["2026-11", "100000", "250000"]]) });
  assert.deepEqual(loss[2], { id: "difference", label: "Разница", value: `−1${nb}500,00${nb}€`, tone: "error" });
  const empty = metrics({ ...base, months: months([["2026-05", "0", "0"]]) });
  assert.deepEqual(empty.map(item => item.value), [`0,00${nb}€`, `0,00${nb}€`, `0,00${nb}€`]);
  // An expense in another currency is not added: the spent metric names it apart.
  const foreign = metrics({ ...base, otherExpenses: [{ currency: "RUB", minor: "990000" }] });
  assert.deepEqual(foreign[1], { id: "spent", label: "Расходы", value: `1${nb}850,00${nb}€`, tone: "warning",
    note: `и 9${nb}900,00${nb}₽ в другой валюте, не пересчитаны` });
});

test("месяцы графика: три последних всегда, ещё три — только на широком экране и только с данными", () => {
  // June to August are empty: the chart shows September to November only.
  assert.deepEqual(chartGroups(base).map(group => [group.id, group.label, group.wide]), [
    ["2026-09", "Сентябрь", false], ["2026-10", "Октябрь", false], ["2026-11", "Ноябрь", false],
  ]);
  const july = { ...base, months: base.months.map(row => row.id === "2026-07" ? { ...row, spentMinor: "10000" } : row) };
  assert.deepEqual(chartGroups(july).map(group => [group.id, group.label, group.wide]), [
    ["2026-06", "Июнь", true], ["2026-07", "Июль", true], ["2026-08", "Август", true],
    ["2026-09", "Сентябрь", false], ["2026-10", "Октябрь", false], ["2026-11", "Ноябрь", false],
  ]);
  // Bars carry whole units, rounded half up; the text table keeps the exact sums.
  assert.deepEqual(chartGroups(base).at(-1)?.values, [
    { series: "received", minor: "640000", label: `6${nb}400,00${nb}€`, short: `6${nb}400${nb}€` },
    { series: "spent", minor: "185000", label: `1${nb}850,00${nb}€`, short: `1${nb}850${nb}€` },
  ]);
  const odd = chartGroups({ ...base, months: months([["2026-11", "73550", "149"]]) }).at(-1)?.values.map(value => value.short);
  assert.deepEqual(odd, [`736${nb}€`, `1${nb}€`]);
  // Under one unit a non-zero bar reads «< 1 €», not «0 €».
  const small = chartGroups({ ...base, months: months([["2026-11", "40", "0"]]) }).at(-1)?.values.map(value => value.short);
  assert.deepEqual(small, [`<${nb}1${nb}€`, `0${nb}€`]);
});

test("ближайшие сверки: состав и порядок для заданного состояния, одна главная", () => {
  const rows = pendingRows({
    ...base,
    bank: [{ month: "2026-10", count: 1, minor: "735000" }, { month: "2026-11", count: 2, minor: "640000" }],
    close: { version: null, step: "meetings" }, meetings: 1, unassignedMeetings: 2,
    invoicesToIssue: [{ month: "2026-10", version: 2 }],
    checks: [{ id: "expenses", title: "Проверить чек" }],
  }, { account: "BBVA", month: "2026-11", unpaid: { unpaid: 1, partial: 1 },
    taxDates: ["2026-11-30", "2026-12-20", "2027-03-01"], today: "2026-12-02" });
  assert.deepEqual(rows.map(row => [row.title, row.detail, row.value ?? "", row.status ?? "", row.target]), [
    ["BBVA · EUR", "Выписка за ноябрь 2026", `6${nb}400,00${nb}€`, "Ожидает подтверждения · 2 операции", "bank"],
    ["BBVA · EUR", "Выписка за октябрь 2026", `7${nb}350,00${nb}€`, "Ожидает подтверждения · 1 операция", "bank"],
    ["Закрытие · ноябрь 2026", "Шаг «Встречи разобраны»", "", "", "close"],
    ["Встречи ждут действия", "Без решения: 1", "", "", "time"],
    ["Встречи без задачи", "Без задачи: 2 · закрытию не мешают", "", "", "time"],
    ["Проверить чек", "Проверка месяца · ноябрь 2026", "", "", "expenses"],
    ["Счёт к выставлению", "Расчёт за октябрь 2026 · версия 2", "", "", "invoices"],
    ["Счета к оплате", "Не оплачено: 1 · частично: 1", "", "", "bank"],
    ["Налоговый срок", "20.12.2026", "", "", "tax"],
  ]);
  // Each row carries the month it is about, so following it opens that month.
  assert.deepEqual(rows.map(row => row.month ?? null), ["2026-11", "2026-10", "2026-11", "2026-11", "2026-11", "2026-11", "2026-10", null, null]);
  assert.deepEqual(primaryRow(rows), { label: "К сверке", target: "bank", month: "2026-11" });
  const quiet = pendingRows({ ...base, close: { version: null, step: "time" } },
    { account: "BBVA", month: "2026-11", today: "2026-12-02" });
  assert.deepEqual(quiet.map(row => row.title), ["Закрытие · ноябрь 2026"]);
  assert.deepEqual(primaryRow(quiet), { label: "К закрытию месяца", target: "close", month: "2026-11" });
  assert.deepEqual(primaryRow(pendingRows(base, { account: "BBVA", month: "2026-11", today: "2026-12-02" })), null);
});

test("трудовой контур: без встреч, закрытия и счетов", () => {
  const rows = pendingRows({ ...base, contour: "employment", meetings: null, unassignedMeetings: null,
    bank: [{ month: "2026-11", count: 1, minor: "250000" }] },
  { account: "Зарплатный", month: "2026-11", today: "2026-12-02" });
  assert.deepEqual(rows.map(row => row.target), ["bank"]);
});

test("общие расходы: «в том числе общие» или отдельная строка «не распределены»", async () => {
  const { generalLine } = await import("../../src/ui/overview/model.ts");
  const included = metrics({ ...base, general: { minor: "65000", included: true } });
  assert.equal(included[1].note, `в том числе общие: 650,00${nb}€`);
  assert.equal(generalLine({ ...base, general: { minor: "65000", included: true } }), undefined);
  const apart = { ...base, general: { minor: "10100", included: false } };
  assert.equal(metrics(apart)[1].note, undefined);
  assert.equal(generalLine(apart), `Общие расходы предпринимателя: 101,00${nb}€, не распределены`);
  assert.equal(generalLine({ ...base, general: { minor: "0", included: false } }), undefined);
  assert.equal(generalLine(base), undefined);
  assert.equal(generalLine({ ...base, general: { minor: "10100", included: false, among: "businesses" } }),
    `Общие расходы: 101,00${nb}€, не распределены между предпринимателями`);
});

test("ближайшие сверки трудового договора: нет листка, не получено, с задержкой, без листка", () => {
  const summary: OverviewSummary = { ...base, currency: "RUB", contour: "employment", payroll: {
    missingPayslips: ["2026-10", "2026-12"], notReceived: { count: 2, minor: "1300000" },
    late: { count: 1, minor: "4250000", maxDays: 13 }, withoutPayslip: { count: 3, minor: "5300000" },
  } };
  assert.deepEqual(pendingRows(summary, { account: "employment-account", month: "2026-11", today: "2026-12-03" }), [
    { id: "payslip:2026-12", title: "Нет расчётного листка", detail: "За декабрь 2026", target: "bank", month: "2026-12" },
    { id: "payslip:2026-10", title: "Нет расчётного листка", detail: "За октябрь 2026", target: "bank", month: "2026-10" },
    { id: "payroll:missing", title: "Зарплата не получена", detail: "Выплат по листкам: 2", value: `13${nb}000,00${nb}₽`, target: "bank" },
    { id: "payroll:late", title: "Зарплата с задержкой", detail: "Выплат: 1 · до 13 дней", value: `42${nb}500,00${nb}₽`, target: "bank" },
    { id: "payroll:unmatched", title: "Поступления без листка", detail: "Ждут решения: 3", value: `53${nb}000,00${nb}₽`, target: "bank" },
  ]);
  const quiet = { ...summary, payroll: { missingPayslips: [], notReceived: { count: 0, minor: "0" },
    late: { count: 0, minor: "0", maxDays: 0 }, withoutPayslip: { count: 0, minor: "0" } } };
  assert.deepEqual(pendingRows(quiet, { account: "employment-account", month: "2026-11", today: "2026-12-03" }), []);
});

test("ближайшие сверки: «К компенсации» клиента по валютам раздельно ведёт на расходы с фильтром", () => {
  const rows = pendingRows({ ...base, compensation: { client: "Клиент К", due: [
    { currency: "EUR", minor: "120000" }, { currency: "RUB", minor: "500000" },
  ] } }, { account: "BBVA", month: "2026-11", today: "2026-12-02" });
  assert.deepEqual(rows.map(row => [row.title, row.detail, row.value ?? "", row.target]), [
    ["К компенсации", "Клиент К · траты ждут возмещения", `1${nb}200,00${nb}€ · 5${nb}000,00${nb}₽`, "compensation"],
  ]);
  assert.deepEqual(primaryRow(rows), { label: "К тратам к компенсации", target: "compensation", month: undefined });
  assert.deepEqual(pendingRows({ ...base, compensation: { client: "Клиент К", due: [] } },
    { account: "BBVA", month: "2026-11", today: "2026-12-02" }), []);
});

test("«К компенсации» на обзоре: знаки после запятой по валюте", () => {
  const rows = pendingRows({ ...base, compensation: { client: "Клиент К", due: [{ currency: "JPY", minor: "1200" }] } },
    { account: "BBVA", month: "2026-11", today: "2026-12-02" });
  assert.equal(rows[0].value, `1${nb}200${nb}JPY`);
});
