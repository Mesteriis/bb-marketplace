import assert from "node:assert/strict";
import { test } from "node:test";
import { closeSteps, type CloseFacts } from "../../src/ui/billing-archive/close-steps.ts";

const check = (id: string, completed: boolean, detail = "") => ({ id, title: id, detail, completed });
const allChecks = (open: string[] = []) => ({ status: "ready" as const, value: [
  check("time", !open.includes("time"), "Черновики и таймеры по расчётному договору"),
  check("meetings", !open.includes("meetings"), open.includes("meetings") ? "Встреч без решения: 2" : "Все встречи месяца разобраны"),
  { id: "expenses", title: "Проверить чек", detail: "", completed: !open.includes("expenses") },
  { id: "bank", title: "Объяснить банковское расхождение", detail: "", completed: !open.includes("bank") },
] });
const base: CloseFacts = { checks: allChecks(), rate: { status: "confirmed", detail: "ЦБ · 2026-11-30" }, calculation: "ready", closed: null, late: false };
const states = (facts: CloseFacts) => closeSteps(facts).map(step => [step.id, step.state]);

test("ведомый путь: пять шагов в порядке, текущий — первый незавершённый", () => {
  assert.deepEqual(closeSteps(base).map(step => step.label),
    ["Время собрано", "Встречи разобраны", "Курс подтверждён", "Расчёт", "Закрыт"]);
  assert.deepEqual(states(base), [["time", "done"], ["meetings", "done"], ["rate", "done"], ["calculation", "active"], ["closed", "waiting"]]);
  assert.deepEqual(states({ ...base, checks: allChecks(["time"]) }),
    [["time", "active"], ["meetings", "done"], ["rate", "done"], ["calculation", "waiting"], ["closed", "waiting"]]);
});

test("встречи без решения держат шаг «Встречи разобраны» и показывают число", () => {
  const steps = closeSteps({ ...base, checks: allChecks(["meetings"]) });
  assert.deepEqual(steps.map(step => [step.id, step.state]),
    [["time", "done"], ["meetings", "active"], ["rate", "done"], ["calculation", "waiting"], ["closed", "waiting"]]);
  assert.equal(steps[1].detail, "Встреч без решения: 2");
  assert.deepEqual(steps[1].action, { kind: "task", target: "meetings", label: "Разобрать встречи" });
  assert.equal(closeSteps(base)[1].detail, "Все встречи месяца разобраны");
  assert.equal(closeSteps(base)[1].action, undefined);
});

test("ручной курс: шаг «Курс» текущий только после времени и встреч", () => {
  const manual: CloseFacts = { ...base, rate: { status: "manual", lastWorkingDay: "2026-11-30" }, calculation: "waiting" };
  const steps = closeSteps(manual);
  assert.deepEqual(steps.map(step => [step.id, step.state]),
    [["time", "done"], ["meetings", "done"], ["rate", "active"], ["calculation", "waiting"], ["closed", "waiting"]]);
  assert.equal(steps[2].detail, "Официальный курс ЦБ на 30.11.2026 не получен автоматически: подтвердите его вручную.");
  assert.equal(closeSteps({ ...manual, rate: { status: "manual", lastWorkingDay: null } })[2].detail,
    "Производственный календарь месяца не подтверждён: укажите последний рабочий день и курс ЦБ вручную.");
  assert.deepEqual(states({ ...manual, checks: allChecks(["time"]) }),
    [["time", "active"], ["meetings", "done"], ["rate", "waiting"], ["calculation", "waiting"], ["closed", "waiting"]]);
});

test("курс в валюте договора не нужен; ошибка расчёта — препятствие", () => {
  assert.deepEqual(closeSteps({ ...base, rate: { status: "notNeeded" } })[2],
    { id: "rate", label: "Курс подтверждён", state: "done", detail: "Расчёт в валюте договора, курс не нужен." });
  assert.deepEqual(states({ ...base, rate: { status: "error", message: "Нет ставки" }, calculation: "error" }),
    [["time", "done"], ["meetings", "done"], ["rate", "blocked"], ["calculation", "waiting"], ["closed", "waiting"]]);
  assert.equal(closeSteps({ ...base, rate: { status: "error", message: "Нет ставки" }, calculation: "error" })[2].detail, "Нет ставки");
});

test("открытые чеки и банк блокируют расчёт и ведут к первой задаче", () => {
  const steps = closeSteps({ ...base, checks: allChecks(["expenses", "bank"]) });
  assert.deepEqual(steps[3], { id: "calculation", label: "Расчёт", state: "blocked",
    detail: "Сначала: Проверить чек, Объяснить банковское расхождение.",
    action: { kind: "task", target: "expenses", label: "Открыть «Проверить чек»" } });
});

test("закрытый месяц и поздние поправки", () => {
  const closed = closeSteps({ ...base, closed: 3 });
  assert.deepEqual(closed.map(step => step.state), ["done", "done", "done", "done", "done"]);
  assert.deepEqual(closed[4], { id: "closed", label: "Закрыт", state: "done", detail: "Месяц закрыт · версия 3",
    action: { kind: "invoices", label: "Перейти к счетам" } });
  const late = closeSteps({ ...base, closed: 3, late: true });
  assert.deepEqual(late.slice(3).map(step => [step.state, step.detail]), [
    ["active", "Есть поздние поправки: подтверждение создаст новую версию."],
    ["waiting", "Закрыта версия 3; поправки ждут подтверждения."],
  ]);
});

test("проверки загружаются или недоступны", () => {
  assert.deepEqual(states({ ...base, checks: { status: "loading" } }),
    [["time", "waiting"], ["meetings", "waiting"], ["rate", "done"], ["calculation", "waiting"], ["closed", "waiting"]]);
  const failed = closeSteps({ ...base, checks: { status: "error", message: "Сбой проверок" } });
  assert.deepEqual(failed.slice(0, 2).map(step => [step.state, step.detail]), [["blocked", "Сбой проверок"], ["blocked", "Сбой проверок"]]);
  assert.equal(failed[3].state, "blocked");
  const none = closeSteps({ ...base, checks: { status: "ready", value: [] } });
  assert.deepEqual(none.slice(0, 2).map(step => [step.state, step.detail]),
    [["blocked", "Проверка недоступна."], ["blocked", "Проверка недоступна."]]);
});

test("таблица расчёта: часы, ставка и суммы по проектам в ₽ и €", async () => {
  const { calculationTable } = await import("../../src/ui/billing-archive/close-table.ts");
  const rate = (id: string, minor: string, currency: string) => ({ id, minor, currency });
  const converted = {
    kind: "calculated", lines: [
      { projectId: "pa", rubMinor: "33950000", rates: [
        { rate: rate("r1", "200000", "RUB"), seconds: 169 * 3600 + 32 * 60 }, { rate: rate("r2", "250000", "RUB"), seconds: 1800 }] },
      { projectId: "pb", rubMinor: "100000", rates: [{ rate: rate("r3", "200000", "RUB"), seconds: 1800 }] },
    ],
    servicesRubMinor: "34050000", servicesEurMinor: "370000", compensationEurMinor: "1500", totalEurMinor: "371500",
  };
  // Thousands are grouped with a no-break space; the expectations are written with plain spaces.
  const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll("\u00a0", " "));
  const table = plain(calculationTable(converted as never, id => ({ pa: "Проект А", pb: "Проект Б" })[id] ?? id));
  assert.deepEqual(table.columns.map(column => column.label), ["Проект", "Часы", "Ставка", "Сумма, ₽", "Сумма, €"]);
  assert.deepEqual(table.rows, [
    { id: "pa", project: "Проект А", hours: "170 ч 2 мин", rate: "2 000,00 ₽/ч, 2 500,00 ₽/ч", RUB: "339 500,00", EUR: "" },
    { id: "pb", project: "Проект Б", hours: "30 мин", rate: "2 000,00 ₽/ч", RUB: "1 000,00", EUR: "" },
  ]);
  assert.deepEqual(table.totals, [
    { id: "services", project: "Итого за работы", RUB: "340 500,00", EUR: "3 700,00" },
    { id: "compensations", project: "Компенсации", RUB: "", EUR: "15,00" },
    { id: "total", project: "К оплате", RUB: "", EUR: "3 715,00" },
  ]);

  const direct = { kind: "calculated_direct", currency: "EUR", lines: [
    { projectId: "pa", minor: "5000", rates: [{ rate: rate("r1", "2500", "EUR"), seconds: 7200 }] }],
    servicesMinor: "5000", compensationMinor: "0", totalMinor: "5000" };
  const one = calculationTable(direct as never, () => "Проект А");
  assert.deepEqual(one.columns.map(column => column.label), ["Проект", "Часы", "Ставка", "Сумма, €"]);
  assert.deepEqual(one.rows, [{ id: "pa", project: "Проект А", hours: "2 ч", rate: "25,00 €/ч", EUR: "50,00" }]);
  assert.deepEqual(one.totals.map(row => [row.project, row.EUR]), [["Итого за работы", "50,00"], ["Компенсации", "0,00"], ["К оплате", "50,00"]]);
});

test("встречи без задачи: шаг выполнен, справка и ссылка на очередь", () => {
  const checks = { status: "ready" as const, value: [
    { id: "time", title: "Отправить время", detail: "", completed: true },
    { id: "meetings", title: "Учесть встречу", detail: "Все встречи месяца разобраны", completed: true, unassigned: 3 },
  ] };
  const step = closeSteps({ ...base, checks }).find(row => row.id === "meetings");
  assert.deepEqual(step, { id: "meetings", label: "Встречи разобраны", state: "done",
    detail: "Все встречи месяца разобраны · без задачи: 3, закрытию не мешают",
    action: { kind: "task", target: "meetings", label: "Открыть очередь" } });
});

test("ручной курс можно подтвердить и до времени и встреч: шаг не текущий, но действие есть", () => {
  const manual: CloseFacts = { ...base, checks: allChecks(["time"]), rate: { status: "manual", lastWorkingDay: "2026-11-30" }, calculation: "waiting" };
  const rate = closeSteps(manual)[2];
  assert.deepEqual([rate.state, rate.action], ["waiting", { kind: "rate", label: "Подтвердить курс" }]);
  // On the current rate step the form is already open: no separate action.
  assert.equal(closeSteps({ ...manual, checks: allChecks() })[2].action, undefined);
});
