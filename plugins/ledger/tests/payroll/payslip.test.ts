import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePayslip } from "../../src/core/payroll/payslip.ts";

// A synthetic 1C payslip: the person, organisation and every amount are invented.
const nb = " ";
export const octoberPayslip = [
  "РАСЧЕТНЫЙ ЛИСТОК ЗА ОКТЯБРЬ 2026",
  `Тестова Анна Сергеевна (0000) К выплате: 229${nb}500,00`,
  "Организация: Учебная организация Должность: Тестировщик",
  "Подразделение: Отдел проверки Оклад (тариф): 250 000",
  "Вид Период Рабочие Оплачено Сумма Вид Период Сумма",
  "Дни Часы",
  `Начислено: 320${nb}000,00 Удержано: 48${nb}000,00`,
  "Оплата по окладу окт. 2026 22 176 22,00 дн. 250 000,00 НДФЛ с превышения по",
  "ставке 15%",
  "окт. 2026 48 000,00",
  `Персональная надбавка окт. 2026 22,00 дн. 70 000,00 Выплачено: 272${nb}000,00`,
  "За первую половину месяца",
  "(Банк, вед. № 324 от",
  "20.10.26)",
  `окт. 2026 42${nb}500,00`,
  "Зарплата за месяц (Банк,",
  "вед. № 331 от 05.11.26)",
  "окт. 2026 59 500,00",
  "Долг предприятия на начало 0,00 Долг предприятия на конец 0,00",
  "Общий облагаемый доход: 3 524 068,26",
];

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
