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
    ndflMinor: "4800000",
    taxableYtdMinor: "352406826",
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
    month: "2026-12", accruedMinor: "10000", withheldMinor: "1300", payableMinor: "8700", paidMinor: "8700", ndflMinor: null, taxableYtdMinor: null,
    payments: [{ number: "7", date: "2026-12-15", minor: "8700" }],
  });
});

test("листок: без заголовка месяца или без итогов не распознан", () => {
  assert.equal(parsePayslip(octoberPayslip.slice(1)), null);
  assert.equal(parsePayslip(octoberPayslip.filter(line => !line.startsWith("Начислено"))), null);
  assert.equal(parsePayslip(["Квитанция об оплате", "Сумма 100,00"]), null);
  assert.equal(parsePayslip([]), null);
});

test("листок: несколько строк НДФЛ (13 % и с превышения 15 %) складываются; прочие удержания — не НДФЛ", () => {
  const lines = ["РАСЧЕТНЫЙ ЛИСТОК ЗА НОЯБРЬ 2026", "Начислено: 300 000,00 Удержано: 46 000,00",
    "Оплата по окладу ноя. 2026 300 000,00 НДФЛ ноя. 2026 30 000,00", "НДФЛ с превышения по ставке 15% ноя. 2026 15 000,00",
    "Профсоюзный взнос ноя. 2026 1 000,00", "К выплате: 254 000,00 Выплачено: 254 000,00", "Общий облагаемый доход: 3 300 000,00"];
  const parsed = parsePayslip(lines)!;
  assert.deepEqual([parsed.ndflMinor, parsed.taxableYtdMinor, parsed.withheldMinor], ["4500000", "330000000", "4600000"]);
});

const novemberWith = (lines: string[]) => ["РАСЧЕТНЫЙ ЛИСТОК ЗА НОЯБРЬ 2026", "Начислено: 358 006,21 Удержано: 48 662,00",
  "Оплата по окладу нояб. 2026 358 006,21", ...lines, "К выплате: 309 344,21 Выплачено: 309 344,21"];

test("подписи НДФЛ 1С: «НДФЛ», «с превышения по ставке 15%», «свыше 2,4 млн» складываются; «Возврат НДФЛ» вычитается", () => {
  assert.equal(parsePayslip(novemberWith(["НДФЛ нояб. 2026 12 000,00", "НДФЛ с доходов свыше 2,4 млн руб. нояб. 2026 36 662,00"]))?.ndflMinor, "4866200");
  assert.equal(parsePayslip(novemberWith(["НДФЛ нояб. 2026 12 000,00", "НДФЛ с превышения по ставке 15% нояб. 2026 36 662,00"]))?.ndflMinor, "4866200");
  assert.equal(parsePayslip(novemberWith(["НДФЛ (13%) нояб. 2026 12 000,00", "НДФЛ (15%) нояб. 2026 36 662,00"]))?.ndflMinor, "4866200");
  assert.equal(parsePayslip(novemberWith(["НДФЛ нояб. 2026 48 662,00", "Возврат НДФЛ нояб. 2026 2 000,00"]))?.ndflMinor, "4666200");
  // A summary «Удержано НДФЛ: …» is not a withholding line and is not added twice.
  assert.equal(parsePayslip(novemberWith(["НДФЛ нояб. 2026 48 662,00", "Удержано НДФЛ: 48 662,00"]))?.ndflMinor, "4866200");
});

test("строка, похожая на НДФЛ, но без периода и суммы — НДФЛ месяца не прочитан (null), а не потерян молча", () => {
  const parsed = parsePayslip(novemberWith(["НДФЛ нояб. 2026 12 000,00", "НДФЛ с доходов свыше лимита (перерасчёт)"]));
  assert.deepEqual([parsed?.accruedMinor, parsed?.ndflMinor], ["35800621", null]);
});

test("«НДФЛ к возврату» вычитается; «Вычет по НДФЛ код …» — не удержание; строки НДФЛ больше «Удержано» — не прочитано", () => {
  assert.equal(parsePayslip(novemberWith(["НДФЛ нояб. 2026 48 662,00", "НДФЛ к возврату нояб. 2026 2 000,00"]))?.ndflMinor, "4666200");
  assert.equal(parsePayslip(novemberWith(["НДФЛ нояб. 2026 48 662,00", "Вычет по НДФЛ код 126 нояб. 2026 1 400,00"]))?.ndflMinor, "4866200");
  // 48 662 + 5 000 > «Удержано: 48 662,00»: some line is not what it seems — the month is unread, not over-counted.
  assert.equal(parsePayslip(novemberWith(["НДФЛ нояб. 2026 48 662,00", "НДФЛ (15%) нояб. 2026 5 000,00"]))?.ndflMinor, null);
});
