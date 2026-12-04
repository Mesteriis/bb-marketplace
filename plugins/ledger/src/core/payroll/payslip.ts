// A 1C payslip («РАСЧЕТНЫЙ ЛИСТОК ЗА …») as text lines: the month, the totals and the bank payments by payroll sheet.
// Only these figures are returned; the person, organisation and position are not read.
import { rubleMinor } from "./money.ts";

export type PayslipPayment = { number: string; date: string; minor: string };
export type Payslip = {
  month: string;
  accruedMinor: string; withheldMinor: string; payableMinor: string; paidMinor: string;
  /** The НДФЛ lines of the withholdings added up; `null` — none in the payslip. */
  ndflMinor: string | null;
  /** «Общий облагаемый доход»: the taxable income of the year to date, as 1C states it; `null` — not stated. */
  taxableYtdMinor: string | null;
  payments: PayslipPayment[];
};

const months = ["ЯНВАРЬ", "ФЕВРАЛЬ", "МАРТ", "АПРЕЛЬ", "МАЙ", "ИЮНЬ", "ИЮЛЬ", "АВГУСТ", "СЕНТЯБРЬ", "ОКТЯБРЬ", "НОЯБРЬ", "ДЕКАБРЬ"];
const money = "(\\d{1,3}(?: \\d{3})*,\\d{2})";
const title = /РАСЧ[ЕЁ]ТНЫЙ ЛИСТОК ЗА ([А-ЯЁ]+) (\d{4})/iu;
const sheet = new RegExp(`\\(Банк, ?вед\\. ?№ ?(\\d+) от (\\d{2})\\.(\\d{2})\\.(\\d{2}|\\d{4})\\) ?(?:[а-яё]+\\.? \\d{4} )?${money}`, "giu");
const figure = (label: string) => new RegExp(`${label}: ?${money}`, "iu");
/** «НДФЛ … ноя. 2026 30 000,00»: a withholding line with its period and sum (rates like «15%» may stand between). */
const ndflLine = new RegExp(`НДФЛ[^,]*?[а-яё]+\\.? \\d{4} ${money}`, "giu");

export function parsePayslip(lines: readonly string[]): Payslip | null {
  // Lines are joined: a payroll sheet reference may break across lines anywhere.
  const text = lines.join(" ").replace(/[\s    ]+/gu, " ");
  const heading = title.exec(text);
  const number = heading ? months.indexOf(heading[1].toUpperCase()) + 1 : 0;
  if (!heading || !number) return null;
  const read = (label: string) => {
    const match = figure(label).exec(text);
    return match ? rubleMinor(match[1]) : null;
  };
  const accruedMinor = read("Начислено");
  const withheldMinor = read("Удержано");
  const payableMinor = read("К выплате");
  const paidMinor = read("Выплачено");
  if (accruedMinor === null || withheldMinor === null || payableMinor === null || paidMinor === null) return null;
  const payments: PayslipPayment[] = [];
  for (const match of text.matchAll(sheet)) {
    const year = match[4].length === 2 ? `20${match[4]}` : match[4];
    const minor = rubleMinor(match[5]);
    const date = `${year}-${match[3]}-${match[2]}`;
    const parsed = new Date(`${date}T00:00:00Z`);
    if (minor === null || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
    payments.push({ number: match[1], date, minor });
  }
  const ndfl = [...text.matchAll(ndflLine)].map(match => rubleMinor(match[1]));
  const ndflMinor = ndfl.length && ndfl.every(value => value !== null) ? ndfl.reduce((sum, value) => sum + BigInt(value!), 0n).toString() : null;
  return { month: `${heading[2]}-${String(number).padStart(2, "0")}`, accruedMinor, withheldMinor, payableMinor, paidMinor, ndflMinor,
    taxableYtdMinor: read("Общий облагаемый доход"), payments };
}
