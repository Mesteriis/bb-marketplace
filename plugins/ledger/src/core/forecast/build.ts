// The forecast's months from the data at hand: receipts (invoices to clients and the average income in Spain, the
// payslips in Russia), the mandatory payments and tax deadlines of F1 by month, the budget's limits or the average
// spending. Only the region's own currency counts; a receipt with no source is «нет данных», never 0.
import { flowOf, shiftMonth, type BudgetOperation } from "../budget/flows.ts";
import { limitsIn, type LimitVersion } from "../budget/limits.ts";
import type { MandatoryRegion } from "../budget/mandatory.ts";
import type { Category } from "../personal/categories.ts";
import type { ForecastMonthInput, ForecastSource, ForecastTerm, Region } from "./forecast.ts";

export const forecastLength = 12;
/** This month and the eleven after it. */
export const forecastMonthList = (today: string) =>
  Array.from({ length: forecastLength }, (_, index) => shiftMonth(today.slice(0, 7), index));

/** An expected receipt in the region's currency: an invoice to a client waiting for payment. */
export type ExpectedReceipt = { date: string; minor: string; label: string };
export type PayslipFigure = { month: string; payableMinor: string };

const monthText = (month: string) => `${month.slice(5, 7)}.${month.slice(0, 4)}`;
const rangeText = (months: readonly string[]) => `${monthText(months[0])}–${monthText(months[months.length - 1])}`;
const termOf = (sources: ForecastSource[]): ForecastTerm =>
  ({ minor: sources.reduce((sum, row) => sum + BigInt(row.minor), 0n).toString(), sources });
const positive = (value: bigint) => value > 0n ? value : 0n;

export function forecastMonths(input: {
  today: string; region: Region; operations: readonly BudgetOperation[]; categories: readonly Category[];
  mandatoryRefs: ReadonlySet<string>; waitingRefs?: ReadonlySet<string>; limits: readonly LimitVersion[];
  /** The F1 mandatory rows of each month for this region (recurring, tax, credit). */
  mandatory: ReadonlyMap<string, MandatoryRegion>;
  receipts: readonly ExpectedReceipt[]; payslips: readonly PayslipFigure[];
}): ForecastMonthInput[] {
  const { region } = input;
  const current = input.today.slice(0, 7);
  const before = [shiftMonth(current, -3), shiftMonth(current, -2), shiftMonth(current, -1)];
  const earlier = new Set(before);
  const types = new Map(input.categories.map(row => [row.id, row.type]));
  let earlierIncome = 0n;
  let incomeSeen = false;
  let currentIncome = 0n;
  const spend = new Map<string | null, bigint>();
  const currentSpend = new Map<string | null, bigint>();
  let earlierSpend = 0n;
  let currentTotal = 0n;
  let earlierExchange = 0n;
  let currentExchange = 0n;
  const currency = region === "ES" ? "EUR" : "RUB";
  for (const row of input.operations) {
    if (row.region !== region) continue;
    const period = row.date.slice(0, 7);
    const now = period === current;
    if (!now && !earlier.has(period)) continue;
    // «Обмен валюты»: own money leaving or coming, in the region's currency only (no rate, nothing converted).
    if (row.sphere === "exchange") {
      if (row.currency !== currency) continue;
      if (now) currentExchange += BigInt(row.minor);
      else earlierExchange += BigInt(row.minor);
      continue;
    }
    const flow = flowOf(row, types, input.mandatoryRefs, input.waitingRefs);
    if (!flow) continue;
    if (flow.side === "income") {
      if (now) currentIncome += flow.minor;
      else {
        earlierIncome += flow.minor;
        incomeSeen = true;
      }
    } else if (flow.side === "spend") {
      if (now) {
        currentSpend.set(flow.category, (currentSpend.get(flow.category) ?? 0n) + flow.minor);
        currentTotal += flow.minor;
      } else {
        spend.set(flow.category, (spend.get(flow.category) ?? 0n) + flow.minor);
        earlierSpend += flow.minor;
      }
    }
  }
  const averageSpend = positive(earlierSpend / 3n);
  const averageExchange = earlierExchange / 3n;

  // Receipts: the payslips in Russia, otherwise the average of three full months; invoices put in their own month.
  const slips = [...new Map(input.payslips.map(row => [row.month, row])).values()].sort((a, b) => a.month.localeCompare(b.month)).slice(-3);
  const average: ForecastSource | null = region === "RU" && slips.length
    ? { label: `Зарплата по листкам: среднее к выплате за ${rangeText(slips.map(row => row.month))}`,
      minor: (slips.reduce((sum, row) => sum + BigInt(row.payableMinor), 0n) / BigInt(slips.length)).toString() }
    : incomeSeen ? { label: `Среднее поступлений за ${rangeText(before)}`, minor: positive(earlierIncome / 3n).toString() } : null;
  const invoices = new Map<string, ForecastSource[]>();
  for (const receipt of input.receipts) {
    const month = receipt.date.slice(0, 7) < current ? current : receipt.date.slice(0, 7);
    invoices.set(month, [...invoices.get(month) ?? [], { label: receipt.label, minor: receipt.minor }]);
  }

  return forecastMonthList(input.today).map(month => {
    const now = month === current;
    const own = invoices.get(month);
    let income: ForecastTerm | null = own ? termOf(own) : null;
    if (!income && average) {
      const sources = [average];
      if (now && currentIncome > 0n) {
        const came = currentIncome < BigInt(average.minor) ? currentIncome : BigInt(average.minor);
        sources.push({ label: "Уже пришло в этом месяце", minor: (-came).toString() });
      }
      income = termOf(sources);
    }
    const rows = input.mandatory.get(month)?.rows ?? [];
    const due = rows.filter(row => row.minor !== null && (row.status === "expected" || row.status === "overdue"));
    const line = (row: (typeof rows)[number]) => ({ label: row.date ? `${row.title} · ${row.date.split("-").reverse().join(".")}` : row.title, minor: row.minor! });
    const mandatory = termOf(due.filter(row => row.kind === "recurring").map(line));
    const taxes = termOf(due.filter(row => row.kind === "tax").map(row => ({ label: row.title, minor: row.minor! })));
    const limits = limitsIn(input.limits, region, month);
    let budget: ForecastMonthInput["budget"];
    if (limits.size) {
      const sources = [...limits].sort(([a], [b]) => a.localeCompare(b)).map(([category, limit]) => {
        const name = input.categories.find(row => row.id === category)?.name ?? category;
        const fact = now ? currentSpend.get(category) ?? 0n : 0n;
        return { label: now && fact > 0n ? `${name}: лимит − потрачено` : name, minor: positive(BigInt(limit.minor) - fact).toString() };
      });
      budget = { ...termOf(sources), byAverage: false };
    } else {
      const left = now ? positive(averageSpend - currentTotal) : averageSpend;
      budget = { ...termOf(averageSpend ? [{ label: now && currentTotal > 0n ? `Среднее трат за ${rangeText(before)} − потрачено`
        : `Среднее трат за ${rangeText(before)}`, minor: left.toString() }] : []), byAverage: true };
    }
    let exchange: ForecastMonthInput["exchange"] = null;
    if (averageExchange !== 0n) {
      const label = `Обмен валюты: среднее за ${rangeText(before)} (ушло − пришло)`;
      let minor = averageExchange;
      const sources: ForecastSource[] = [{ label, minor: averageExchange.toString() }];
      if (now && currentExchange !== 0n) {
        // What already went this month is in the balance: only the rest of the average in the same direction.
        const rest = averageExchange - currentExchange;
        minor = (rest < 0n) === (averageExchange < 0n) ? rest : 0n;
        sources.push({ label: "Уже обменяно в этом месяце", minor: (minor - averageExchange).toString() });
      }
      if (minor !== 0n) exchange = { minor: minor.toString(), sources, byAverage: true };
    }
    return { month, income, mandatory, taxes, budget, exchange };
  });
}
