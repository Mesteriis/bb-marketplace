import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcilePayroll, type PayrollMark } from "../../src/core/payroll/matching.ts";

const psb = "External bank transfer PAO \"Bank PSB\"";
const payslips = [
  { month: "2026-08", document: "aug", payments: null },
  { month: "2026-09", document: "sep", payments: [{ number: "120", date: "2026-09-20", minor: "4250000" }] },
  { month: "2026-10", document: "oct", payments: [
    { number: "330", date: "2026-10-20", minor: "4250000" },
    { number: "324", date: "2026-10-05", minor: "4250000" },
    { number: "331", date: "2026-11-05", minor: "5950000" },
  ] },
  { month: "2026-11", document: "nov", payments: [
    { number: "335", date: "2026-11-01", minor: "1000000" },
    { number: "336", date: "2026-11-02", minor: "700000" },
    { number: "340", date: "2026-11-20", minor: "4250000" },
  ] },
];
const operations = [
  { id: "x", date: "2026-10-03", minor: "4250000", description: psb },
  { id: "a", date: "2026-10-06", minor: "4250000", description: psb },
  { id: "b", date: "2026-10-21", minor: "4250000", description: psb },
  { id: "c", date: "2026-11-05", minor: "5950000", description: psb },
  { id: "w", date: "2026-11-22", minor: "700000", description: psb },
  { id: "late", date: "2026-11-25", minor: "1000000", description: "Transfer from Synthetic" },
  { id: "sim", date: "2026-12-01", minor: "4300000", description: ` ${psb.toUpperCase()} ` },
  { id: "spent", date: "2026-11-06", minor: "-4250000", description: psb },
];
const today = "2026-12-03";
const payment = (number: string, date: string, minor: string, operation: { id: string; date: string } | null,
  state: string, delayDays: number | null, manual = false) => ({ key: `${number}/${date}/${minor}`, number, date, minor, operation, state, delayDays, manual });

test("сопоставление: ближайшие по дате, не дважды; задержка 13 дней; окно 20 дней; ожидается; не получено; без листка", () => {
  assert.deepEqual(reconcilePayroll({ payslips, operations, marks: [], today }), {
    months: [
      { month: "2026-12", document: null, status: "missing", payments: [] },
      { month: "2026-11", document: "nov", status: "parsed", payments: [
        payment("335", "2026-11-01", "1000000", null, "missing", null),
        payment("336", "2026-11-02", "700000", { id: "w", date: "2026-11-22" }, "late", 20),
        payment("340", "2026-11-20", "4250000", null, "expected", null),
      ] },
      { month: "2026-10", document: "oct", status: "parsed", payments: [
        payment("324", "2026-10-05", "4250000", { id: "a", date: "2026-10-06" }, "received", 1),
        payment("330", "2026-10-20", "4250000", { id: "b", date: "2026-10-21" }, "received", 1),
        payment("331", "2026-11-05", "5950000", { id: "c", date: "2026-11-05" }, "received", 0),
      ] },
      { month: "2026-09", document: "sep", status: "parsed", payments: [
        payment("120", "2026-09-20", "4250000", { id: "x", date: "2026-10-03" }, "late", 13),
      ] },
      { month: "2026-08", document: "aug", status: "unrecognized", payments: [] },
    ],
    unmatched: [
      { id: "late", date: "2026-11-25", minor: "1000000", description: "Transfer from Synthetic", similar: false, mark: null },
      { id: "sim", date: "2026-12-01", minor: "4300000", description: ` ${psb.toUpperCase()} `, similar: true, mark: null },
    ],
    missingPayslips: ["2026-12"],
    received: [
      { month: "2026-10", minor: "12750000" },
      { month: "2026-11", minor: "6650000" },
    ],
  });
});

test("ручные отметки: зарплата за месяц, не зарплата; месяц с листком не считается пропущенным", () => {
  const marks: PayrollMark[] = [
    { operation: "sim", label: { kind: "salary", month: "2026-11" }, unlinked: [] },
    { operation: "late", label: { kind: "notSalary" }, unlinked: [] },
  ];
  const result = reconcilePayroll({ payslips, operations, marks, today });
  assert.deepEqual(result.unmatched.map(row => [row.id, row.similar, row.mark]), [
    ["late", false, { kind: "notSalary" }],
    ["sim", true, { kind: "salary", month: "2026-11" }],
  ]);
  assert.deepEqual(result.missingPayslips, []);
  assert.deepEqual(result.months.map(row => row.month), ["2026-11", "2026-10", "2026-09", "2026-08"]);
  assert.deepEqual(result.received, [
    { month: "2026-10", minor: "12750000" }, { month: "2026-11", minor: "6650000" }, { month: "2026-12", minor: "4300000" },
  ]);
});

test("зарплата за месяц без листка показывает этот месяц как «нет листка»", () => {
  const marks: PayrollMark[] = [{ operation: "sim", label: { kind: "salary", month: "2027-01" }, unlinked: [] }];
  assert.deepEqual(reconcilePayroll({ payslips, operations, marks, today }).missingPayslips, ["2027-01"]);
});

test("отвязка: операция больше не закрывает эту выплату, выплата берёт следующую подходящую", () => {
  const marks: PayrollMark[] = [{ operation: "a", label: null, unlinked: ["324/2026-10-05/4250000"] }];
  const result = reconcilePayroll({ payslips, operations, marks, today });
  assert.deepEqual(result.months.find(row => row.month === "2026-10")?.payments.slice(0, 2), [
    payment("324", "2026-10-05", "4250000", { id: "b", date: "2026-10-21" }, "late", 16),
    payment("330", "2026-10-20", "4250000", null, "missing", null),
  ]);
  assert.deepEqual(result.unmatched.find(row => row.id === "a"),
    { id: "a", date: "2026-10-06", minor: "4250000", description: psb, similar: true, mark: null });
});

test("ручная привязка: операция закрывает выбранную выплату вне автоматических правил", () => {
  const marks: PayrollMark[] = [
    { operation: "a", label: null, unlinked: ["324/2026-10-05/4250000"] },
    { operation: "a", label: { kind: "link", payment: "330/2026-10-20/4250000" }, unlinked: [] },
    { operation: "late", label: { kind: "link", payment: "335/2026-11-01/1000000" }, unlinked: [] },
  ];
  const result = reconcilePayroll({ payslips, operations, marks, today });
  assert.deepEqual(result.months.find(row => row.month === "2026-10")?.payments.slice(0, 2), [
    payment("324", "2026-10-05", "4250000", { id: "b", date: "2026-10-21" }, "late", 16),
    payment("330", "2026-10-20", "4250000", { id: "a", date: "2026-10-06" }, "received", -14, true),
  ]);
  assert.deepEqual(result.months.find(row => row.month === "2026-11")?.payments[0],
    payment("335", "2026-11-01", "1000000", { id: "late", date: "2026-11-25" }, "late", 24, true));
  assert.equal(result.unmatched.some(row => row.id === "a" || row.id === "late"), false);
});

test("привязка к несуществующей выплате не действует: операция остаётся без листка, отметка видна", () => {
  const marks: PayrollMark[] = [{ operation: "sim", label: { kind: "link", payment: "999/2026-11-01/1" }, unlinked: [] }];
  const result = reconcilePayroll({ payslips, operations, marks, today });
  assert.deepEqual(result.unmatched.find(row => row.id === "sim")?.mark, { kind: "link", payment: "999/2026-11-01/1" });
});

test("окно сопоставления: с дня до даты ведомости по 20-й день после неё, обе границы", () => {
  const slips = [{ month: "2026-10", document: "oct", payments: [
    { number: "1", date: "2026-10-20", minor: "100" }, { number: "2", date: "2026-10-20", minor: "200" },
    { number: "3", date: "2026-10-20", minor: "300" }, { number: "4", date: "2026-10-20", minor: "400" },
  ] }];
  const ops = [
    { id: "day-before", date: "2026-10-19", minor: "100", description: "S" },
    { id: "two-days-before", date: "2026-10-18", minor: "200", description: "S" },
    { id: "day-20", date: "2026-11-09", minor: "300", description: "S" },
    { id: "day-21", date: "2026-11-10", minor: "400", description: "S" },
  ];
  const result = reconcilePayroll({ payslips: slips, operations: ops, marks: [], today: "2026-12-03" });
  assert.deepEqual(result.months.find(row => row.month === "2026-10")?.payments.map(row => [row.number, row.operation?.id ?? null, row.state, row.delayDays]), [
    ["1", "day-before", "received", -1], ["2", null, "missing", null], ["3", "day-20", "late", 20], ["4", null, "missing", null],
  ]);
});

test("устаревшая ручная привязка не выключает операцию из автосопоставления и видна как отметка", () => {
  const slips = [{ month: "2026-10", document: "oct", payments: [{ number: "9", date: "2026-11-05", minor: "5000" }] }];
  const ops = [
    { id: "c", date: "2026-11-09", minor: "5000", description: "S" },
    { id: "d", date: "2026-11-25", minor: "5000", description: "S" },
    { id: "e", date: "2026-11-26", minor: "7000", description: "T" },
  ];
  const marks: PayrollMark[] = [
    { operation: "c", label: { kind: "link", payment: "9/2026-11-04/5000" }, unlinked: [] },
    { operation: "e", label: { kind: "link", payment: "1/2026-01-01/7000" }, unlinked: [] },
  ];
  const result = reconcilePayroll({ payslips: slips, operations: ops, marks, today: "2026-12-03" });
  assert.deepEqual(result.months.find(row => row.month === "2026-10")?.payments.map(row => [row.operation?.id, row.state, row.delayDays, row.manual]),
    [["c", "late", 4, false]]);
  assert.deepEqual(result.unmatched.map(row => [row.id, row.mark]), [
    ["d", null], ["e", { kind: "link", payment: "1/2026-01-01/7000" }],
  ]);
});
