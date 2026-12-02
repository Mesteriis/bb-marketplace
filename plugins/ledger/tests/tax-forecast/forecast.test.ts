import assert from "node:assert/strict";
import { test } from "node:test";

import { forecastTax } from "../../src/core/tax-forecast/index.ts";

const common = { basis: { kind: "confirmed" }, territory: "common" } as const;
const direct = {
  ...common, rule: "irpf-direct", method: "simplified", activity: "business", excludeSimplifiedAllowance: false,
  netBeforeAllowanceMinor: "4000000", withholdingYtdMinor: "10000",
  priorAdvanceBeforeReductionMinor: "300000", previousNetIncomeMinor: "1500000",
} as const;
const vat = {
  ...common, rule: "vat-general", cadence: "quarterly", date: "2026-03-31",
  entries: [
    { side: "output", recognizedOn: "2026-03-31", vatMinor: "21000" },
    { side: "deductible", recognizedOn: "2026-01-01", vatMinor: "5000" },
    { side: "output", recognizedOn: "2026-04-01", vatMinor: "9000" },
    { side: "output", recognizedOn: "2025-12-31", vatMinor: "6000" },
    { side: "output", recognizedOn: "2026-02-01", vatMinor: "-1000" },
  ],
} as const;
const cash = {
  ...common, rule: "vat-cash", cadence: "quarterly",
  entries: [{
    side: "output", occurredOn: "2025-11-15", grossMinor: "12100", vatMinor: "2100",
    payments: [
      { date: "2027-01-02", grossMinor: "6000" },
      { date: "2026-06-30", grossMinor: "6100" },
    ],
  }],
} as const;
const annual = {
  ...common, rule: "vat-annual", date: "2027-07-01", component: "advance",
  previousTurnoverMinor: "8500000", reference: { kind: "previous-filings", balanceMinor: "10002" },
} as const;

test("режим без подтверждения не даёт суммы, сценарий сохраняет свой идентификатор", () => {
  assert.deepEqual(forecastTax({ ...vat, basis: { kind: "unconfirmed" } }).issues, ["unconfirmed-basis"]);
  const scenario = forecastTax({ ...vat, basis: { kind: "scenario", id: "spring" } });
  assert.deepEqual(scenario.basis, { kind: "scenario", id: "spring" });
  assert.equal(scenario.estimate?.amountMinor, "15000");
});

test("общий IVA учитывает границы квартала, отрицательную коррекцию и опубликованный срок", () => {
  const result = forecastTax(vat);
  assert.deepEqual(result.estimate, { kind: "vat-balance", amountMinor: "15000" });
  assert.deepEqual(result.period, { year: 2026, from: "2026-01-01", through: "2026-03-31" });
  assert.equal(result.deadline?.dueOn, "2026-04-20");
  assert.equal(result.deadline?.debitBy, "2026-04-15");
  assert.equal(result.deadline?.status, "published");
  assert.ok(result.rule.sources.some(({ id }) => id === "LIVA"));
  assert.equal(result.rule.reviewSha, "655c84e35708b393b53fb8809a0d97e61c45312c");
});

test("месячное окно за январь 2026 учитывает перенос и дату domiciliación", () => {
  const result = forecastTax({ ...vat, cadence: "monthly", date: "2026-01-01" });
  assert.equal(result.deadline?.dueOn, "2026-03-02");
  assert.equal(result.deadline?.debitBy, "2026-02-25");
  assert.deepEqual(result.estimate, { kind: "vat-balance", amountMinor: "-5000" });
});

test("criterio de caja распределяет частичную оплату и признаёт остаток 31 декабря следующего года", () => {
  assert.equal(forecastTax({ ...cash, date: "2026-06-30" }).estimate?.amountMinor, "1059");
  const closing = forecastTax({ ...cash, date: "2026-12-31" });
  assert.equal(closing.estimate?.amountMinor, "1041");
  assert.equal(closing.deadline?.status, "statutory");
  assert.equal(closing.deadline?.dueOn, "2027-01-30");
  assert.equal(closing.deadline?.filingYear, 2027);
  assert.equal(forecastTax({ ...cash, date: "2027-01-01" }).estimate?.amountMinor, "0");
});

test("годовой IVA доступен с 2027 и принимает 85 000 EUR включительно", () => {
  assert.equal(forecastTax({ ...annual, date: "2026-12-31" }).applicability, "not-applicable");
  assert.equal(forecastTax({ ...annual, previousTurnoverMinor: "8500001" }).applicability, "not-applicable");
  assert.deepEqual(forecastTax(annual).estimate, { kind: "vat-advance", amountMinor: "2501" });
  assert.equal(forecastTax({ ...annual, reference: { kind: "start" } }).estimate?.amountMinor, "0");
  assert.equal(forecastTax({ ...annual, reference: { kind: "previous-filings", balanceMinor: "-50" } }).estimate?.amountMinor, "0");
});

for (const [date, dueOn] of [
  ["2027-04-01", "2027-04-20"],
  ["2027-07-01", "2027-07-20"],
  ["2027-10-31", "2027-10-20"],
] as const) {
  test(`аванс годового IVA со списанием ${dueOn} относится ко всему 2027 году`, () => {
    const result = forecastTax({ ...annual, date });
    assert.deepEqual(result.period, { year: 2027, from: "2027-01-01", through: "2027-12-31" });
    assert.deepEqual(result.estimate, { kind: "vat-advance", amountMinor: "2501" });
    assert.deepEqual(result.deadline, {
      status: "statutory", filingYear: 2027, opensOn: null, dueOn,
      debitBy: null, event: "automatic-charge",
    });
  });
}

test("годовой IVA учитывает операции за календарный год и вычитает внесённые авансы", () => {
  const result = forecastTax({
    ...annual, component: "balance", date: "2027-12-31", advancesMinor: "7503",
    entries: [
      { side: "output", recognizedOn: "2026-12-31", vatMinor: "9000" },
      { side: "output", recognizedOn: "2027-01-01", vatMinor: "7000" },
      { side: "output", recognizedOn: "2027-12-31", vatMinor: "5000" },
      { side: "deductible", recognizedOn: "2027-12-31", vatMinor: "2500" },
      { side: "output", recognizedOn: "2028-01-01", vatMinor: "8000" },
    ],
  });
  assert.deepEqual(result.estimate, { kind: "vat-balance", amountMinor: "1997" });
  assert.deepEqual(result.period, { year: 2027, from: "2027-01-01", through: "2027-12-31" });
  assert.deepEqual(result.deadline, {
    status: "statutory", filingYear: 2028, opensOn: "2028-01-01", dueOn: "2028-01-30",
    debitBy: null, event: "filing",
  });
  assert.equal(result.form, null);
});

test("IRPF Q3 и Q4 2026 применяют разные лимиты расходов", () => {
  assert.equal(forecastTax({ ...direct, date: "2026-09-30" }).estimate?.amountMinor, "450000");
  const q4 = forecastTax({ ...direct, date: "2026-12-31" });
  assert.equal(q4.estimate?.amountMinor, "430000");
  assert.equal(q4.deadline?.dueOn, "2027-01-30");
  assert.equal(q4.deadline?.debitBy, "2027-01-25");
});

test("IRPF 2027 применяет строгие пороги оборота для освобождения и ставки", () => {
  const input = {
    ...direct, date: "2027-03-31", priorAdvanceBeforeReductionMinor: "0",
    comparison: { year: 2025, annualizedTurnoverMinor: "8499999", differentialMinor: "-500", advancesMinor: "500" },
  };
  assert.equal(forecastTax(input).applicability, "not-applicable");
  assert.equal(forecastTax({ ...input, comparison: { ...input.comparison, annualizedTurnoverMinor: "8500000" } }).estimate?.amountMinor, "712000");
  assert.equal(forecastTax({ ...input, comparison: { ...input.comparison, annualizedTurnoverMinor: "25000000" } }).estimate?.amountMinor, "750000");
});

test("профессиональное исключение учитывает границу 70 процентов", () => {
  const input = { ...direct, activity: "professional", date: "2026-03-31", priorAdvanceBeforeReductionMinor: "0" } as const;
  assert.equal(forecastTax({ ...input, withholdingShareBps: 7000 }).applicability, "not-applicable");
  assert.equal(forecastTax({ ...input, withholdingShareBps: 6999 }).estimate?.amountMinor, "750000");
});

test("пробелы, неверные даты, неподдержанные режимы и территории не дают ложного нуля", () => {
  assert.deepEqual(forecastTax({ ...vat, entries: undefined }).issues, ["entries"]);
  assert.deepEqual(forecastTax({ ...vat, date: "2027-02-29" }).issues, ["invalid-date"]);
  assert.equal(forecastTax({ ...vat, date: "2028-01-01" }).applicability, "unsupported");
  assert.equal(forecastTax({ ...vat, territory: "foral" }).estimate, null);
  const simplified = forecastTax({ ...common, rule: "vat-simplified", date: "2026-03-31" });
  assert.equal(simplified.applicability, "unsupported");
  assert.equal(simplified.form, "303");
  const group = forecastTax({ ...common, rule: "vat-group", date: "2026-03-31", groupRole: "parent" });
  assert.deepEqual(group.forms, ["322", "353"]);
  assert.equal(group.estimate, null);
  assert.equal(forecastTax({ ...cash, date: "2026-01-01", entries: [{ ...cash.entries[0], payments: undefined }] }).estimate, null);
  assert.equal(forecastTax({ ...cash, date: "2026-01-01", entries: [{ ...cash.entries[0], grossMinor: "12" }] }).estimate, null);
});

test("неизвестный вид подтверждения не запускает расчёт", () => {
  const request = { ...vat, basis: { kind: "inferred" } } as unknown as typeof vat;
  const result = forecastTax(request);
  assert.equal(result.estimate, null);
  assert.deepEqual(result.issues, ["invalid-basis"]);
});

test("изменение возвращённых источников не влияет на следующий прогноз", () => {
  const result = forecastTax(vat);
  result.rule.sources[0].url = "changed";
  assert.equal(forecastTax(vat).rule.sources[0].url, "https://www.boe.es/buscar/act.php?id=BOE-A-1992-28740");
});

test("отрицательная чистая прибыль и явный ноль остаются расчётным результатом", () => {
  const result = forecastTax({
    ...direct, date: "2027-01-01", method: "normal", netBeforeAllowanceMinor: "-500",
    comparison: { year: 2025, noActivity: true }, priorAdvanceBeforeReductionMinor: undefined,
  });
  assert.equal(result.applicability, "applicable");
  assert.equal(result.estimate?.amountMinor, "0");
});

test("платежи по входному IVA разносят округлённый цент без двойного вычета", () => {
  const input = {
    ...cash, date: "2026-03-31",
    entries: [{
      side: "deductible", occurredOn: "2026-01-01", grossMinor: "3", vatMinor: "1",
      payments: [
        { date: "2026-03-31", grossMinor: "1" },
        { date: "2026-06-30", grossMinor: "1" },
        { date: "2026-07-01", grossMinor: "1" },
      ],
    }],
  } as const;
  assert.equal(forecastTax(input).estimate?.amountMinor, "0");
  assert.equal(forecastTax({ ...input, date: "2026-04-01" }).estimate?.amountMinor, "-1");
  assert.equal(forecastTax({ ...input, date: "2026-07-01" }).estimate?.amountMinor, "0");
});

test("уменьшение малого дохода переносит неиспользованный остаток в следующий аванс", () => {
  const input = {
    ...direct, date: "2026-06-30", method: "normal", netBeforeAllowanceMinor: "110000",
    previousNetIncomeMinor: "900000", priorAdvanceBeforeReductionMinor: "0", withholdingYtdMinor: "0",
  } as const;
  assert.deepEqual(forecastTax(input).issues, ["unusedSmallIncomeReductionMinor"]);
  assert.equal(forecastTax({ ...input, unusedSmallIncomeReductionMinor: "10000" }).estimate?.amountMinor, "2000");
});
