import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePayslip } from "../../src/core/payroll/payslip.ts";
import { octoberPayslip } from "./payslip-fixture.ts";


test("листок: месяц, итоги и выплаты по ведомостям, включая перенос и неразрывные пробелы", () => {
  assert.deepEqual(parsePayslip(octoberPayslip), {
    month: "2026-10",
    accruedMinor: "32000000",
    withheldMinor: "4800000",
    payableMinor: "22950000",
    paidMinor: "27200000",
    payments: [
      { number: "324", date: "2026-10-20", minor: "4250000" },
      { number: "331", date: "2026-11-05", minor: "5950000" },
    ],
  });
});

test("листок: ведомость с номером и датой на одной строке и месяц с буквой Ё", () => {
  const lines = ["РАСЧЁТНЫЙ ЛИСТОК ЗА ДЕКАБРЬ 2026", "Начислено: 100,00 Удержано: 13,00", "К выплате: 87,00 Выплачено: 87,00",
    "Аванс (Банк, вед. № 7 от 15.12.26) дек. 2026 87,00"];
  assert.deepEqual(parsePayslip(lines), {
    month: "2026-12", accruedMinor: "10000", withheldMinor: "1300", payableMinor: "8700", paidMinor: "8700",
    payments: [{ number: "7", date: "2026-12-15", minor: "8700" }],
  });
});

test("листок: без заголовка месяца или без итогов не распознан", () => {
  assert.equal(parsePayslip(octoberPayslip.slice(1)), null);
  assert.equal(parsePayslip(octoberPayslip.filter(line => !line.startsWith("Начислено"))), null);
  assert.equal(parsePayslip(["Квитанция об оплате", "Сумма 100,00"]), null);
  assert.equal(parsePayslip([]), null);
});
