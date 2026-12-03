import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTbankStatement, statementOperations } from "../../src/core/payroll/statement.ts";
import { pdfLines } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { expectedOperations, personal, statementLines, statementPdf } from "./statement-fixture.ts";

test("справка: операции по строкам, перенос описания, подвал, прилипший к описанию, карта на следующей странице", () => {
  assert.deepEqual(parseTbankStatement(statementLines()), {
    operations: expectedOperations,
    totals: { incomingMinor: "14450000", outgoingMinor: "124950" },
  });
});

test("справка: тот же результат из синтетического PDF на двух страницах, с итогами в обеих формах", async () => {
  for (const layout of ["split", "inline"] as const) {
    const lines = await pdfLines(statementPdf(undefined, layout));
    assert.deepEqual(parseTbankStatement(lines).operations, expectedOperations, layout);
  }
});

test("справка: итоги в любом порядке — подписи и суммы отдельными строками или «сумма ₽ Подпись:» в одной строке", () => {
  const totals = { incomingMinor: "14450000", outgoingMinor: "124950" };
  for (const layout of ["amountsFirst", "inline"] as const) {
    assert.deepEqual(parseTbankStatement(statementLines(undefined, layout)), { operations: expectedOperations, totals }, layout);
  }
  assert.throws(() => parseTbankStatement(statementLines(["144 500,00 ₽", "1 249,49 ₽"], "inline")), {
    message: "Итоги справки не совпали с операциями: расходы 1 249,49 ₽ в справке, 1 249,50 ₽ в операциях.",
  });
});

test("справка: блок операции кончается там, где начинается следующая; карта — четыре цифры в конце описания", () => {
  const lines = ["29.11.2026", "21:34", "30.11.2026", "07:05", "-25.00 ₽ -25.00 ₽ Transfer 9629",
    "29.11.2026", "10:00", "29.11.2026", "10:01", "-10.00 ₽ -10.00 ₽ Payment in Synthetic", "MOSCOW RU",
    "28.11.2026", "09:00", "28.11.2026", "09:00", "+35.00 ₽ +35.00 ₽ Refund", "—",
    "35,00 ₽ Replenishment:", "35,00 ₽ Expenses:"];
  assert.deepEqual(parseTbankStatement(lines).operations, [
    { date: "2026-11-29", time: "21:34", processedOn: "2026-11-30", processedAt: "07:05", minor: "-2500", description: "Transfer", card: "9629" },
    { date: "2026-11-29", time: "10:00", processedOn: "2026-11-29", processedAt: "10:01", minor: "-1000",
      description: "Payment in Synthetic MOSCOW RU", card: null },
    { date: "2026-11-28", time: "09:00", processedOn: "2026-11-28", processedAt: "09:00", minor: "3500", description: "Refund", card: null },
  ]);
});

test("справка: итоги не совпали — отказ с причиной", () => {
  assert.throws(() => parseTbankStatement(statementLines(["144 500,01 ₽", "1 249,50 ₽"])), {
    message: "Итоги справки не совпали с операциями: поступления 144 500,01 ₽ в справке, 144 500,00 ₽ в операциях.",
  });
  assert.throws(() => parseTbankStatement(statementLines(["144 500,00 ₽", "1 000,00 ₽"])), {
    message: "Итоги справки не совпали с операциями: расходы 1 000,00 ₽ в справке, 1 249,50 ₽ в операциях.",
  });
  assert.throws(() => parseTbankStatement(statementLines().filter(line => line !== "Replenishment:")), {
    message: "В справке не найдены итоги «Replenishment» и «Expenses».",
  });
});

test("справка: неразрывные пробелы в суммах", () => {
  const lines = statementLines(["144 500,00 ₽", "1 249,50 ₽"])
    .map(line => line.replace("+59 500.00", "+59 500.00"));
  assert.equal(parseTbankStatement(lines).operations[1].minor, "5950000");
});

test("справка: стабильные идентификаторы операций и валюта счёта", () => {
  const operations = statementOperations("employment-account", parseTbankStatement(statementLines()));
  assert.deepEqual(operations.map(row => row.id), [
    "tbank:2026-11-29T22:37/2026-11-30T04:13/-4900/9629",
    "tbank:2026-11-05T12:40/2026-11-05T12:40/5950000/1234",
    "tbank:2026-10-21T10:00/2026-10-21T10:02/4250000/1234",
    "tbank:2026-10-06T09:15/2026-10-06T09:15/4250000/1234",
    "tbank:2026-10-01T08:00/2026-10-01T08:01/-120050/4321",
  ]);
  assert.deepEqual(operations[1], { account: "employment-account", id: "tbank:2026-11-05T12:40/2026-11-05T12:40/5950000/1234",
    date: "2026-11-05", minor: "5950000", currency: "RUB", description: "External bank transfer PAO \"Bank PSB\"" });
});

test("справка: одинаковые операции в одну минуту различаются порядковым номером", () => {
  const lines = statementLines(["144 549,00 ₽", "1 249,50 ₽"]);
  const at = lines.indexOf("29.11.2026");
  lines.splice(at, 0, "29.11.2026", "22:37", "30.11.2026", "04:13", "+49.00 ₽ +49.00 ₽ Refund", "—",
    "29.11.2026", "22:37", "30.11.2026", "04:13", "+49.00 ₽ +49.00 ₽ Refund", "—");
  assert.throws(() => parseTbankStatement(lines), /поступления/);
  const fixed = lines.map(line => line === "144 549,00 ₽" ? "144 598,00 ₽" : line);
  assert.deepEqual(statementOperations("a", parseTbankStatement(fixed)).slice(0, 2).map(row => row.id), [
    "tbank:2026-11-29T22:37/2026-11-30T04:13/4900/-",
    "tbank:2026-11-29T22:37/2026-11-30T04:13/4900/-#2",
  ]);
});

test("справка: в операциях нет данных шапки", () => {
  const text = JSON.stringify(statementOperations("employment-account", parseTbankStatement(statementLines())));
  for (const value of personal) assert.equal(text.includes(value), false, value);
});

const op = (lines: string[], totals: [string, string]) =>
  parseTbankStatement([...lines, `${totals[0]} Replenishment:`, `${totals[1]} Expenses:`]).operations
    .map(row => [row.minor, row.description, row.card]);

test("справка: строка продолжения из четырёх цифр перед настоящей строкой карты — часть описания", () => {
  assert.deepEqual(op(["01.11.2026", "10:00", "01.11.2026", "10:00", "+5.00 ₽ +5.00 ₽ Cashback for", "2026", "1234",
    "02.11.2026", "10:00", "02.11.2026", "10:00", "-1.00 ₽ -1.00 ₽ Fee", "—"], ["5,00 ₽", "1,00 ₽"]), [
    ["500", "Cashback for 2026", "1234"], ["-100", "Fee", null],
  ]);
});

test("справка: «—» в конце строки суммы — нет карты, не часть описания", () => {
  assert.deepEqual(op(["01.11.2026", "10:00", "01.11.2026", "10:00", "-3.00 ₽ -3.00 ₽ Service fee —",
    "02.11.2026", "11:00", "02.11.2026", "11:00", "-2.00 ₽ -2.00 ₽ Transfer 9629", "MOSCOW RU"], ["0,00 ₽", "5,00 ₽"]), [
    ["-300", "Service fee", null], ["-200", "Transfer MOSCOW RU", "9629"],
  ]);
});

test("справка: суммы и итоги без разделителя тысяч", () => {
  assert.deepEqual(op(["01.11.2026", "10:00", "01.11.2026", "10:00", "+1000.00 ₽ +1000.00 ₽ Salary", "—",
    "02.11.2026", "10:00", "02.11.2026", "10:00", "-12345.67 ₽ -12345.67 ₽ Rent", "—"], ["1000,00 ₽", "12345,67 ₽"]), [
    ["100000", "Salary", null], ["-1234567", "Rent", null],
  ]);
});

test("справка: заголовок таблицы, разбитый иначе, не приклеивается к описанию", () => {
  assert.deepEqual(op(["01.11.2026", "10:00", "01.11.2026", "10:00", "-7.00 ₽ -7.00 ₽ Transfer",
    "Date and time of the transaction", "Date of processing of the transaction", "Transaction amount and its currency",
    "Transaction amount in the card currency", "Transaction description", "Card number", "1234"], ["0,00 ₽", "7,00 ₽"]), [
    ["-700", "Transfer", "1234"],
  ]);
});
