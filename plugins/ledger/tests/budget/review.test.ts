import assert from "node:assert/strict";
import { test } from "node:test";
import { cashKind } from "../../src/core/accounts/cash.ts";
import { annualTaxRows, mandatoryMonth, settleTaxes, type RecurringPayment, type TaxDue } from "../../src/core/budget/mandatory.ts";
import { budgetMonth, type BudgetOperation } from "../../src/core/budget/month.ts";
import { categoryList } from "../../src/core/personal/categories.ts";

const categories = categoryList([]);
const rent = (operations: RecurringPayment["operations"]): RecurringPayment => ({ id: "rent", title: "Аренда", region: "ES", currency: "EUR",
  period: "month", nextDate: "2027-01-01", expectedMinor: "120000", category: "housing", owner: null, operations });
const rows = (month: string, today: string, payment: RecurringPayment) =>
  mandatoryMonth({ month, today, categories, recurring: [payment], taxes: [], credits: [] }).ES;

test("ревью С1: ранняя оплата 28.11 закрывает срок 01.12 и не удваивает ноябрь", () => {
  const early = rent([{ account: "b", id: "p11", date: "2026-11-01", minor: "-120000" }, { account: "b", id: "p12", date: "2026-11-28", minor: "-120000" }]);
  const november = rows("2026-11", "2026-12-10", early);
  assert.deepEqual(november.rows.map(row => [row.date, row.status, row.minor, row.note]), [["2026-11-01", "paid", "120000", null]]);
  assert.equal(november.totalMinor, "120000");
  const december = rows("2026-12", "2026-12-10", early);
  assert.deepEqual(december.rows.map(row => [row.date, row.status, row.minor, row.note]), [["2026-12-01", "paid", "120000", "Оплачено 28.11.2026."]]);
});

test("ревью С1: поздняя оплата 15.12 закрывает свой срок 01.12 и не появляется в январе", () => {
  const late = rent([{ account: "b", id: "p11", date: "2026-11-01", minor: "-120000" }, { account: "b", id: "p12", date: "2026-12-15", minor: "-120000" }]);
  assert.deepEqual(rows("2026-12", "2027-01-10", late).rows.map(row => [row.date, row.status, row.minor]), [["2026-12-01", "paid", "120000"]]);
  const january = rows("2027-01", "2027-01-10", late);
  assert.deepEqual(january.rows.map(row => [row.date, row.status, row.minor]), [["2027-01-01", "overdue", "120000"]]);
  assert.deepEqual([january.paidMinor, january.leftMinor], ["0", "120000"]);
});

test("ревью С2: 100 оплачена по платежу архива AEAT, 303 — по налоговому списанию в окне срока", () => {
  const vat: TaxDue = { key: "303:2027-04-20", label: "Модель 303 · I квартал", dueOn: "2027-04-20", minor: "21000", status: "expected", note: null,
    model: "303", year: 2027, quarter: 1 };
  const settled = settleTaxes([...annualTaxRows(2026, "100000"), vat], {
    archive: [{ model: "100", year: 2026, quarter: null, paidOn: "2027-06-25", minor: "60000" }],
    bank: [{ date: "2027-04-18", minor: "21500" }, { date: "2027-02-01", minor: "999" }],
  });
  assert.deepEqual(settled.map(row => [row.key, row.status, row.note]), [
    ["100:2026:1", "paid", "Оплачено по архиву AEAT."], ["100:2026:2", "expected", null],
    // One rule for every reader (review 1): the bank payment of 215 € is above the 210 € estimate — it closes it and says so.
    ["303:2027-04-20", "paid", "Оплачено списание «Pago de impuestos» 18.04.2027 — подтвердите в архиве AEAT. Списано на 5,00 € больше оценки — внесите результат подачи."]]);
});

const op = (date: string, minor: string, category: string | null, sphere = "personal"): BudgetOperation =>
  ({ account: "b", id: `${date}:${minor}`, date, minor, currency: "EUR", region: "ES", sphere, category });

test("ревью С3: свободно = поступления − обязательные без налогов − бюджет − вне плана − расходы autónomo − отложить на налоги", () => {
  const operations = [op("2026-11-05", "300000", "income-clients", "business"), op("2026-11-06", "-9000", "business-costs", "business"),
    op("2026-11-07", "-45000", "groceries"), op("2026-11-08", "-5000", "cafe")];
  const mandatory = mandatoryMonth({ month: "2026-11", today: "2026-11-15", categories, recurring: [rent([])], taxes: [
    { key: "130:2026-11-20", label: "Модель 130", dueOn: "2026-11-20", minor: "40000", status: "expected", note: null, model: "130", year: 2026, quarter: 3 }],
    credits: [] });
  const view = budgetMonth({ month: "2026-11", today: "2026-11-15", categories, operations, mandatory, mandatoryRefs: new Set(),
    limits: [{ region: "ES", currency: "EUR", category: "groceries", from: "2026-11", minor: "60000" }], taxReserve: { ES: "50000" } });
  assert.equal(view.ES.mandatory.totalMinor, "160000");
  assert.deepEqual(view.ES.freeLines, [
    { key: "income", label: "Поступления", minor: "300000" }, { key: "mandatory", label: "Обязательные без налогов", minor: "-120000" },
    { key: "budget", label: "Бюджет по лимитам", minor: "-60000" }, { key: "outside", label: "Вне плана", minor: "-5000" },
    { key: "autonomo", label: "Расходы autónomo", minor: "-9000" }, { key: "taxes", label: "Отложить на налоги", minor: "-50000" },
  ]);
  assert.equal(view.ES.freeMinor, "56000");
  // Russia without a tax reserve: its mandatory payments count whole, no tax line.
  assert.deepEqual(view.RU.freeLines.map(row => row.key), ["income", "mandatory", "budget", "outside", "autonomo"]);
});

test("ревью Н2: возврат покупки с «cajero» в описании — не наличные", () => {
  assert.equal(cashKind("Devolucion compra cajero automatico", "1500", null), null);
  assert.equal(cashKind("Compra en tienda junto al cajero", "-1500", null), null);
  assert.equal(cashKind("Ingreso en efectivo · Bbva oficina", "1500", null), "deposit");
});

test("ревью 2 Н-6: оплата 26.12 позже окна +20 закрывает свой просроченный срок 01.12, а не январский", () => {
  const late = rent([{ account: "b", id: "p11", date: "2026-11-01", minor: "-120000" }, { account: "b", id: "p12", date: "2026-12-26", minor: "-120000" }]);
  assert.deepEqual(rows("2026-12", "2027-01-10", late).rows.map(row => [row.date, row.status, row.note]), [["2026-12-01", "paid", "Оплачено 26.12.2026."]]);
  assert.deepEqual(rows("2027-01", "2027-01-10", late).rows.map(row => [row.date, row.status]), [["2027-01-01", "overdue"]]);
  // An early payment still closes the next deadline when the current one is paid.
  const early = rent([{ account: "b", id: "p11", date: "2026-11-01", minor: "-120000" }, { account: "b", id: "p12", date: "2026-11-28", minor: "-120000" }]);
  assert.deepEqual(rows("2026-12", "2026-12-10", early).rows.map(row => [row.date, row.status]), [["2026-12-01", "paid"]]);
});
