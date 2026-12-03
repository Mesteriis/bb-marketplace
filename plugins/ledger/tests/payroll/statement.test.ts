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

test("справка: тот же результат из синтетического PDF на двух страницах", async () => {
  const lines = await pdfLines(statementPdf());
  assert.deepEqual(parseTbankStatement(lines).operations, expectedOperations);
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
    "tbank:2026-11-29T22:37/2026-11-30T04:13/-4900/-",
    "tbank:2026-11-05T12:40/2026-11-05T12:40/5950000/1234",
    "tbank:2026-10-21T10:00/2026-10-21T10:02/4250000/1234",
    "tbank:2026-10-06T09:15/2026-10-06T09:15/4250000/1234",
    "tbank:2026-10-01T08:00/2026-10-01T08:01/-120050/-",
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
