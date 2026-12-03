import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceStatus, coverage, figure, quarterText, setAsideText, taxMetrics } from "../../src/ui/cashflow/model.ts";

const nb = " ";
const box = { id: "free" as const, title: "Свободно", currency: "EUR", note: "", lines: [], target: null, review: null, incoming: false };

test("сумма конверта: «нет данных» вместо нуля, возмещение со знаком плюс, долг с минусом", () => {
  assert.equal(figure({ ...box, minor: null }), "нет данных");
  assert.equal(figure({ ...box, minor: "766100" }), `7${nb}661,00${nb}€`);
  assert.equal(figure({ ...box, id: "reimbursable", minor: "6000", incoming: true }), `+60,00${nb}€`);
  assert.equal(figure({ ...box, id: "credit", currency: "RUB", minor: "-3000000" }), `−30${nb}000,00${nb}₽`);
});

test("остаток счёта: дата актуальности, устаревший и без выписки", () => {
  const line = { account: "a", title: "BBVA", currency: "EUR", debt: false };
  assert.equal(balanceStatus({ ...line, minor: null, on: null, stale: false }), "нет данных: загрузите выписку");
  assert.equal(balanceStatus({ ...line, minor: "1", on: "2026-11-20", stale: true }), "устарел: на 20.11.2026");
  assert.equal(balanceStatus({ ...line, minor: "1", on: "2026-12-02", stale: false }), "на 02.12.2026");
});

test("покрытие и «отложить в этом месяце»; без счёта autónomo — «нет данных о счетах», не «хватает» и не 100 %", () => {
  const base = { neededMinor: "200000", reservedMinor: "50000", monthlyMinor: "75000", months: 1, dueOn: "2027-01-30", review: "needs_review" as const };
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
