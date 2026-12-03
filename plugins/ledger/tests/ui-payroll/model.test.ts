import assert from "node:assert/strict";
import { test } from "node:test";
import { linkChoices, monthLabel, paymentState } from "../../src/ui/payroll/model.ts";

const nb = " ";
const payment = (state: "received" | "late" | "expected" | "missing", delayDays: number | null, manual = false) =>
  ({ key: "1/2026-10-05/4250000", number: "1", date: "2026-10-05", minor: "4250000", operation: null, state, delayDays, manual });

test("состояние выплаты по-русски с тоном", () => {
  assert.deepEqual(paymentState(payment("received", 1)), { text: "Получено", tone: "success" });
  assert.deepEqual(paymentState(payment("late", 13)), { text: "Получено с задержкой 13 дней", tone: "warning" });
  assert.deepEqual(paymentState(payment("late", 21)), { text: "Получено с задержкой 21 день", tone: "warning" });
  assert.deepEqual(paymentState(payment("late", 3)), { text: "Получено с задержкой 3 дня", tone: "warning" });
  assert.deepEqual(paymentState(payment("expected", null)), { text: "Ожидается", tone: undefined });
  assert.deepEqual(paymentState(payment("missing", null)), { text: "Не получено", tone: "error" });
  assert.deepEqual(paymentState(payment("received", -14, true)), { text: "Получено · вручную", tone: "success" });
});

test("заголовок месяца листка", () => {
  assert.equal(monthLabel({ month: "2026-10", status: "parsed" }), "Октябрь 2026");
  assert.equal(monthLabel({ month: "2026-09", status: "unrecognized" }), "Сентябрь 2026 · листок не распознан, в сверке не участвует");
  assert.equal(monthLabel({ month: "2026-12", status: "missing" }), "Декабрь 2026 · нет листка");
});

test("поступления для ручной привязки: сначала с той же суммой, затем ближайшие по дате", () => {
  const unmatched = [
    { id: "far", date: "2026-12-20", minor: "4250000", description: "A", similar: true, mark: null },
    { id: "other", date: "2026-10-06", minor: "100", description: "B", similar: false, mark: null },
    { id: "near", date: "2026-10-07", minor: "4250000", description: "C", similar: true, mark: null },
    { id: "not", date: "2026-10-05", minor: "4250000", description: "D", similar: false, mark: { kind: "notSalary" as const } },
  ];
  assert.deepEqual(linkChoices(unmatched, payment("missing", null), "RUB").map(row => [row.id, row.label]), [
    ["near", `07.10.2026 · 42${nb}500,00${nb}₽ · C`],
    ["far", `20.12.2026 · 42${nb}500,00${nb}₽ · A`],
    ["not", `05.10.2026 · 42${nb}500,00${nb}₽ · D`],
    ["other", `06.10.2026 · 1,00${nb}₽ · B`],
  ]);
});

test("отметка поступления: зарплата, не зарплата, устаревшая привязка, похожее", async () => {
  const { receiptMark } = await import("../../src/ui/payroll/model.ts");
  const row = { id: "a", date: "2026-10-06", minor: "1", description: "S", similar: false };
  assert.deepEqual(receiptMark({ ...row, mark: { kind: "salary", month: "2026-10" } }), { text: "Зарплата за октябрь 2026", tone: "success" });
  assert.deepEqual(receiptMark({ ...row, mark: { kind: "notSalary" } }), { text: "Не зарплата", tone: undefined });
  assert.deepEqual(receiptMark({ ...row, mark: { kind: "link", payment: "324/2026-10-20/4250000" } }),
    { text: "Привязка к выплате, которой больше нет (№ 324 от 20.10.2026)", tone: "warning" });
  assert.deepEqual(receiptMark({ ...row, similar: true, mark: null }), { text: "Похоже на зарплату", tone: "warning" });
  assert.equal(receiptMark({ ...row, mark: null }), null);
});

test("месяц экрана: выплаты листка этого месяца и поступления этого месяца; «Все месяцы» — всё", async () => {
  const { forMonth } = await import("../../src/ui/payroll/model.ts");
  const month = (id: string, status: "parsed" | "unrecognized" | "missing") => ({ month: id, document: id, status, payments: [] });
  const receipt = (id: string, date: string) => ({ id, date, minor: "1", description: "S", similar: false, mark: null });
  const view = {
    today: "2026-12-03", missingPayslips: ["2026-12"], received: [],
    months: [month("2026-12", "missing"), month("2026-11", "parsed"), month("2026-10", "parsed"), month("2026-10", "unrecognized")],
    unmatched: [receipt("a", "2026-10-31"), receipt("b", "2026-11-01"), receipt("c", "2026-11-30"), receipt("d", "2026-12-01")],
  };
  const shown = (value: ReturnType<typeof forMonth>) => [value.months.map(row => `${row.month}:${row.status}`), value.unmatched.map(row => row.id)];
  assert.deepEqual(shown(forMonth(view, "2026-11")), [["2026-11:parsed"], ["b", "c"]]);
  assert.deepEqual(shown(forMonth(view, "2026-10")), [["2026-10:parsed", "2026-10:unrecognized"], ["a"]]);
  assert.deepEqual(shown(forMonth(view, "2026-09")), [[], []]);
  assert.deepEqual(shown(forMonth(view, null)), [
    ["2026-12:missing", "2026-11:parsed", "2026-10:parsed", "2026-10:unrecognized"], ["a", "b", "c", "d"],
  ]);
});

test("отметка поступления: вторая привязка к существующей выплате — конфликт, а не «выплаты нет»", async () => {
  const { receiptMark } = await import("../../src/ui/payroll/model.ts");
  const row = { id: "a", date: "2026-10-06", minor: "1", description: "S", similar: false,
    mark: { kind: "link" as const, payment: "324/2026-10-20/4250000" } };
  assert.deepEqual(receiptMark(row, new Set(["324/2026-10-20/4250000"])),
    { text: "Конфликт привязок: выплату № 324 от 20.10.2026 уже закрывает другое поступление", tone: "warning" });
  assert.deepEqual(receiptMark(row, new Set()),
    { text: "Привязка к выплате, которой больше нет (№ 324 от 20.10.2026)", tone: "warning" });
});
