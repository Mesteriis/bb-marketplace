// Old tails of the tax audit, item 7 (review B, item 11: «литерал с „Общим облагаемым доходом“ в листках обоих
// работодателей»). A change of employer: January — employer A, February — employer B, each payslip states its own
// «Общий облагаемый доход» (1 000 000 ₽ — each employer counts from its first month). НК РФ ст. 210 п. 3, ст. 224 п. 1: the
// year's base is all the income of the year — 2 000 000 ₽, 13 % = 260 000 ₽, withheld 130 000 + 130 000 = 260 000 ₽.
// Ledger adds the latest taxable income to date of each contract (adapters/bb/russia-tax/service.ts). Synthetic, RPC.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RussiaYearView } from "../../src/core/russia-tax/contract.ts";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { stand } from "../tax-audit-b/ndfl-employer-change.test.ts";

const nb = " ";
const names = ["ЯНВАРЬ", "ФЕВРАЛЬ"];
const short = ["янв.", "февр."];
const payslip = (month: number) => [`РАСЧЕТНЫЙ ЛИСТОК ЗА ${names[month - 1]} 2026`, `Начислено: 1${nb}000${nb}000,00 Удержано: 130${nb}000,00`,
  `Оплата по окладу ${short[month - 1]} 2026 1 000 000,00 НДФЛ ${short[month - 1]} 2026 130${nb}000,00`,
  `К выплате: 870${nb}000,00 Выплачено: 870${nb}000,00`, `Зарплата за месяц (Банк, вед. № ${month} от 05.0${month + 1}.26) ${short[month - 1]} 2026 870 000,00`,
  "Общий облагаемый доход: 1 000 000,00"];

test("хвост 7 (п. 11): «Общий облагаемый доход» 1 000 000 ₽ в листках А (январь) и Б (февраль) — база года 2 000 000 ₽, исчислено 260 000 ₽, удержано 260 000 ₽, разницы нет", async t => {
  const { call } = await stand(t, { a: "2026-01-01", b: "2026-02-01" });
  for (const [key, month] of [["a", 1], ["b", 2]] as const) {
    await call("registry.employment.upload", { clientId: `employer-${key}`, contractId: `job-${key}`, id: `slip-${key}-${month}`, type: "payslip", year: 2026,
      month, name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf(payslip(month))).toString("base64") });
  }
  const view = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([view.ndfl.baseMinor, view.ndfl.taxMinor, view.ndfl.withheldMinor, view.ndfl.differenceMinor, view.ndfl.result, view.ndfl.complete],
    ["200000000", "26000000", "26000000", "0", "нет разницы", true]);
  assert.deepEqual(view.ndfl.months.map(row => [row.month, row.baseFrom, row.baseMinor]), [["2026-01", "taxable", "100000000"], ["2026-02", "taxable", "100000000"]]);
  assert.equal(view.ndfl.issues.some(issue => issue.startsWith("Нужна сверка")), false);
});
