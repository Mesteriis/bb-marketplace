import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceOrigin, balanceStatus, coverage, figure, overdueText, quarterText, setAsideText, taxMetrics } from "../../src/ui/cashflow/model.ts";

const nb = " ";
const box = { id: "free" as const, title: "Свободно", currency: "EUR", note: "", lines: [], target: null, review: null, incoming: false };

test("сумма конверта: «нет данных» вместо нуля, возмещение со знаком плюс, долг с минусом", () => {
  assert.equal(figure({ ...box, minor: null }), "нет данных");
  assert.equal(figure({ ...box, minor: "766100" }), `7${nb}661,00${nb}€`);
  assert.equal(figure({ ...box, id: "reimbursable", minor: "6000", incoming: true }), `+60,00${nb}€`);
  assert.equal(figure({ ...box, id: "credit", currency: "RUB", minor: "-3000000" }), `−30${nb}000,00${nb}₽`);
});

test("остаток счёта: дата актуальности, устаревший и без выписки", () => {
  const line = { account: "a", title: "BBVA", currency: "EUR", debt: false, origin: null };
  assert.equal(balanceStatus({ ...line, minor: null, on: null, stale: false }), "нет данных: загрузите выписку");
  assert.equal(balanceStatus({ ...line, minor: "1", on: "2026-11-20", stale: true }), "устарел: на 20.11.2026");
  assert.equal(balanceStatus({ ...line, minor: "1", on: "2026-12-02", stale: false }), "на 02.12.2026");
});

// The owner's word of 11.12.2026: under the date — where the balance comes from, as on «Банковские счета».
test("происхождение остатка: «выписка 02.12 + 17 операций», «по ZenMoney», «расходится с ZenMoney на 334,88 €»; без ZenMoney — только выписка", () => {
  const line = { account: "b", title: "B", currency: "EUR", debt: false, minor: "562496", on: "2026-12-11", stale: false };
  assert.equal(balanceStatus({ ...line, origin: { kind: "statement", statementOn: "2026-12-02", count: 17, diffMinor: "33488", bound: true } }), "на 11.12.2026");
  assert.equal(balanceOrigin({ ...line, origin: { kind: "statement", statementOn: "2026-12-02", count: 17, diffMinor: "33488", bound: true } }),
    `выписка 02.12 + 17 операций · расходится с ZenMoney на 334,88${nb}€`);
  assert.equal(balanceOrigin({ ...line, origin: { kind: "statement", statementOn: "2026-11-30", count: 1, diffMinor: "0", bound: true } }), "выписка 30.11 + 1 операция");
  assert.equal(balanceOrigin({ ...line, origin: { kind: "statement", statementOn: "2026-11-30", count: 0, diffMinor: "0", bound: true } }), "выписка 30.11");
  assert.equal(balanceOrigin({ ...line, currency: "USD", minor: "0", origin: { kind: "zenmoney", statementOn: null, count: 0, diffMinor: "0", bound: true } }), "по ZenMoney");
  assert.equal(balanceOrigin({ ...line, origin: { kind: "statement", statementOn: "2026-12-05", count: 0, diffMinor: null, bound: false } }), "выписка 05.12");
  assert.equal(balanceOrigin({ ...line, origin: null }), null);
});

test("покрытие и «отложить в этом месяце»; без счёта autónomo — «нет данных о счетах», не «хватает» и не 100 %", () => {
  const base = { overdueMinor: "0", neededMinor: "200000", reservedMinor: "50000" as string | null, monthlyMinor: "75000", months: 1,
    dueOn: "2027-01-30" as string | null, review: "needs_review" as const };
  assert.equal(coverage(base), 25);
  assert.equal(coverage({ ...base, neededMinor: "0", reservedMinor: "0" }), 100);
  assert.equal(coverage({ ...base, reservedMinor: null }), null);
  assert.equal(setAsideText(base), `Отложить в этом месяце: 750,00${nb}€ — и так же в следующем, до 30.01.2027`);
  assert.equal(setAsideText({ ...base, months: 3 }), `Отложить в этом месяце: 750,00${nb}€ — и так же ежемесячно до 30.01.2027 (ещё месяцев: 3)`);
  assert.equal(setAsideText({ ...base, months: 0, monthlyMinor: "150000" }), `Отложить до 30.01.2027: 1${nb}500,00${nb}€`);
  assert.equal(setAsideText({ ...base, reservedMinor: "200000", monthlyMinor: "0" }), "Откладывать не нужно: к 30.01.2027 на счёте autónomo хватает");
  assert.equal(setAsideText({ ...base, reservedMinor: null, monthlyMinor: "100000" }),
    `Нет данных о счетах autónomo: к 30.01.2027 нужно 2${nb}000,00${nb}€`);
  assert.equal(setAsideText({ ...base, neededMinor: "0", reservedMinor: null, monthlyMinor: "0" }), "Налогов к 30.01.2027 не начислено");
  assert.equal(setAsideText({ ...base, neededMinor: "0", reservedMinor: "0", monthlyMinor: "0", dueOn: null }), "Откладывать не нужно: авансы 130 внесены");
  // The overdue debt is a line of its own, to pay at once; the coverage counts it too.
  assert.equal(overdueText({ ...base, overdueMinor: "190000" }), `Просрочено, внести сразу: 1${nb}900,00${nb}€`);
  assert.equal(overdueText(base), null);
  assert.equal(coverage({ ...base, overdueMinor: "200000" }), 12);
});

test("налоговая цель: показатели, квартал и срок", () => {
  const target = { incomeMinor: "3500000", expensesMinor: "500000", netMinor: "3000000", advanceMinor: "600000", paidMinor: "400000",
    paidKnown: true, dueMinor: "200000" };
  assert.deepEqual(taxMetrics(target).map(row => [row.label, row.value]), [
    ["Чистый доход с начала года", `30${nb}000,00${nb}€`], ["Аванс 130 за год (20 %)", `6${nb}000,00${nb}€`],
    ["Внесено", `4${nb}000,00${nb}€`], ["К уплате до конца года", `2${nb}000,00${nb}€`],
  ]);
  assert.deepEqual(taxMetrics({ ...target, advanceMinor: null, dueMinor: null, paidKnown: false, paidMinor: "0" }).map(row => row.value).slice(1),
    ["не считается", "нет данных об уплате", "не считается"]);
  assert.equal(quarterText({ form: "130", quarter: 4, year: 2026, from: "2026-10-01", through: "2026-12-31", dueOn: "2027-01-30", certainty: "statutory" }),
    "IV квартал · Modelo 130 · срок 30.01.2027 (нормативный)");
});

test("кварталы 130: подано против оценки Ledger, «требует сверки» ждёт слова владельца", async () => {
  const { quarterRows } = await import("../../src/ui/cashflow/model.ts");
  const base = { from: "2026-07-01", through: "2026-09-30", opensOn: "2026-10-01", dueOn: "2026-10-20", paidMinor: "0", unpaidMinor: "0" };
  assert.deepEqual(quarterRows(2026, [
    { ...base, quarter: 3, estimateMinor: "287221", filedMinor: "281785", accruedMinor: "281785", paidMinor: "281785", state: "paid" as const },
    { ...base, quarter: 3, estimateMinor: "287221", filedMinor: null, accruedMinor: "287221", state: "review" as const },
    { ...base, quarter: 1, estimateMinor: null, filedMinor: null, accruedMinor: "0", state: "before_start" as const },
  ]), [
    { id: "3:paid", title: "III квартал 2026 · срок 20.10.2026", detail: `Уплачено · подано 2${nb}817,85${nb}€, оценка Ledger 2${nb}872,21${nb}€`,
      value: `2${nb}817,85${nb}€` },
    { id: "3:review", title: "III квартал 2026 · срок 20.10.2026",
      detail: "Требует сверки — выберите платёж в «Бюджете» или внесите декларацию в архив AEAT", value: `2${nb}872,21${nb}€` },
    { id: "1:before_start", title: "I квартал 2026 · срок 20.10.2026", detail: "До начала деятельности", value: "—" },
  ]);
});
