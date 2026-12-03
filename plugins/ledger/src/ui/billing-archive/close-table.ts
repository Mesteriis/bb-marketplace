import { currencyPlaces } from "../../core/money.ts";
import type { z } from "zod";
import type { calculation } from "../../core/billing/contracts.ts";
import { money } from "../kit/money.ts";
import { hoursMinutes } from "../work/time-format.ts";

type Calculation = z.infer<typeof calculation>;
type Cells = { id: string; project: string } & Record<string, string>;

const symbols: Record<string, string> = { RUB: "₽", EUR: "€", USD: "$", GBP: "£" };
const symbol = (currency: string) => symbols[currency] ?? currency;
const amount = (minor: string, currency: string) => money(minor, "", currencyPlaces(currency)).trimEnd();

/**
 * The month's calculation by project: time, rate and the sum in the work currency and, for a converted
 * contract, in the invoice currency. Only figures the calculation itself holds are shown; nothing is recomputed.
 */
export function calculationTable(calc: Calculation, projectName: (id: string) => string) {
  const direct = calc.kind === "calculated_direct";
  const work = direct ? calc.currency : "RUB";
  const invoice = direct ? calc.currency : "EUR";
  const currencies = [...new Set([work, invoice])];
  const columns = [
    { key: "project", label: "Проект" },
    { key: "hours", label: "Часы", align: "end" as const },
    { key: "rate", label: "Ставка", align: "end" as const },
    ...currencies.map(currency => ({ key: currency, label: `Сумма, ${symbol(currency)}`, align: "end" as const })),
  ];
  const row = (id: string, project: string, sums: Record<string, string>, extra: Record<string, string> = {}): Cells =>
    ({ id, project, ...extra, ...Object.fromEntries(currencies.map(currency => [currency, sums[currency] ?? ""])) });
  const rows = calc.lines.map(line => row(line.projectId, projectName(line.projectId),
    { [work]: amount("minor" in line ? line.minor : line.rubMinor, work) }, {
      hours: hoursMinutes(line.rates.reduce((sum, item) => sum + item.seconds, 0)),
      rate: [...new Set(line.rates.map(({ rate }) => `${amount(rate.minor, rate.currency)} ${symbol(rate.currency)}/ч`))].join(", "),
    }));
  const totals = direct
    ? [
      row("services", "Итого за работы", { [work]: amount(calc.servicesMinor, work) }),
      row("compensations", "Компенсации", { [invoice]: amount(calc.compensationMinor, invoice) }),
      row("total", "К оплате", { [invoice]: amount(calc.totalMinor, invoice) }),
    ]
    : [
      row("services", "Итого за работы", { [work]: amount(calc.servicesRubMinor, work), [invoice]: amount(calc.servicesEurMinor, invoice) }),
      row("compensations", "Компенсации", { [invoice]: amount(calc.compensationEurMinor, invoice) }),
      row("total", "К оплате", { [invoice]: amount(calc.totalEurMinor, invoice) }),
    ];
  return { columns, rows, totals, currency: invoice };
}
