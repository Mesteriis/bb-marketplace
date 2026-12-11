// The forecast's months from the data at hand: receipts (invoices to clients and the average income in Spain, the
// payslips in Russia), the mandatory payments and tax deadlines of F1 by month, the budget's limits or the average
// spending. Only the region's own currency counts; a receipt with no source is «нет данных», never 0.
import { flowOf, shiftMonth, type BudgetOperation } from "../budget/flows.ts";
import { limitsIn, type LimitVersion } from "../budget/limits.ts";
import { inRegionCurrency, type MandatoryRegion } from "../budget/mandatory.ts";
import type { Category } from "../personal/categories.ts";
import type { ForecastMonthInput, ForecastSource, ForecastTerm, Region } from "./forecast.ts";

export const forecastLength = 12;
/** This month and the eleven after it. */
export const forecastMonthList = (today: string) =>
  Array.from({ length: forecastLength }, (_, index) => shiftMonth(today.slice(0, 7), index));

/** An expected receipt in the region's currency: an invoice to a client waiting for payment. */
export type ExpectedReceipt = { date: string; minor: string; label: string };
export type PayslipFigure = { month: string; payableMinor: string };
/** Results of past quarters, oldest first: model 130 advances and 303 quotas (signed; ≤ 0 is not an amount to pay). */
export type PastTaxes = { m130: readonly string[]; m303: readonly string[] };

const romans = ["I", "II", "III", "IV"];
/** The average of the last up to four quarters with a result to pay, half a cent up; `null` — none. */
export function pastAverage(values: readonly string[]) {
  const paid = values.map(value => BigInt(value)).filter(value => value > 0n).slice(-4);
  if (!paid.length) return null;
  const sum = paid.reduce((total, value) => total + value, 0n);
  const count = BigInt(paid.length);
  return ((sum * 2n + count) / (2n * count)).toString();
}

/**
 * The quarter whose 130/303 deadline falls in `month` (20 April, July, October; 30 January for the IV quarter), when it
 * starts after the current quarter: such quarters have no estimate of their own yet.
 */
function futureQuarter(month: string, current: string) {
  const index = Number(month.slice(5, 7));
  if (![1, 4, 7, 10].includes(index)) return null;
  const year = index === 1 ? Number(month.slice(0, 4)) - 1 : Number(month.slice(0, 4));
  const quarter = index === 1 ? 4 : (index - 1) / 3;
  const startsOn = `${year}-${String((quarter - 1) * 3 + 1).padStart(2, "0")}`;
  const currentStart = `${current.slice(0, 4)}-${String(Math.floor((Number(current.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0")}`;
  return startsOn > currentStart ? { year, quarter } : null;
}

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
  /** Spain: the past quarters' 130 and 303 for the quarters ahead without an estimate. */
  pastTaxes?: PastTaxes;
  /** Expected credits of exchange deals not yet closed (small slice 18), in this region's currency, by the deal's month and
   * the account a statement will show them on: they stand for the month's exchange instead of the average. */
  exchangeExpected?: readonly { month: string; minor: string; account: string; on?: string }[];
  /** Credits that closed an expected credit of a deal of an earlier month (keys `JSON.stringify([account, id])`, second
   * recheck of small slice 18, item 1): the carried line counted them already, so they never lower this month's
   * «среднее − уже обменяно». */
  exchangeClosedLater?: ReadonlySet<string>;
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
  let spendSeen = false;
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
      if (now) {
        if (!input.exchangeClosedLater?.has(JSON.stringify([row.account, row.id]))) currentExchange += BigInt(row.minor);
      } else earlierExchange += BigInt(row.minor);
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
        spendSeen = true;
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
    // The region's currency only: a mandatory payment in another currency never enters this region's balance.
    const due = rows.filter(inRegionCurrency(region)).filter(row => row.minor !== null && (row.status === "expected" || row.status === "overdue" || row.status === "review"));
    const line = (row: (typeof rows)[number]) => ({ label: row.date ? `${row.title} · ${row.date.split("-").reverse().join(".")}` : row.title, minor: row.minor! });
    const mandatory = termOf(due.filter(row => row.kind === "recurring").map(line));
    const taxRows = due.filter(row => row.kind === "tax");
    const taxSources: ForecastSource[] = taxRows.map(row => ({ label: row.title, minor: row.minor! }));
    const taxesMissing: string[] = [];
    const ahead = region === "ES" && input.pastTaxes ? futureQuarter(month, current) : null;
    if (ahead && input.pastTaxes) {
      for (const model of ["130", "303"] as const) {
        // A deadline of the month with a figure of its own (the tax target's, «Налоги Испании») is never estimated over.
        if (rows.some(row => row.kind === "tax" && row.key.startsWith(`${model}:`))) continue;
        const label = `Модель ${model} · ${romans[ahead.quarter - 1]} квартал ${ahead.year}`;
        const average = pastAverage(model === "130" ? input.pastTaxes.m130 : input.pastTaxes.m303);
        if (average === null) taxesMissing.push(label);
        else taxSources.push({ label: `${label} — оценка по прошлым кварталам, ждёт бухгалтера`, minor: average });
      }
    }
    const taxes = termOf(taxSources);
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
        : `Среднее трат за ${rangeText(before)}`, minor: left.toString() }] : []), byAverage: true, missing: !spendSeen };
    }
    let exchange: ForecastMonthInput["exchange"] = null;
    const expected = (input.exchangeExpected ?? []).filter(row => row.month === month);
    // An expected credit of a deal of an earlier month not yet closed (review of small slice 18, item 3): it comes in the
    // current month, beside this month's own exchange line.
    const carried = now ? (input.exchangeExpected ?? []).filter(row => row.month < current)
      .map(row => ({ label: `Обмен: ожидается по выписке ${row.account}${row.on ? ` (сделка ${row.on.split("-").reverse().join(".")})` : ""}`, minor: row.minor })) : [];
    if (expected.length) {
      // A deal of the month with its part still to come: that part is the month's exchange (what already came is in the
      // balance), not «среднее − уже обменяно».
      exchange = { ...termOf(expected.map(row => ({ label: `Обмен: ожидается по выписке ${row.account}`, minor: row.minor }))), byAverage: false };
    } else if (averageExchange !== 0n) {
      const label = `Обмен валюты: среднее за ${rangeText(before)} (пришло − ушло)`;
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
    if (carried.length) {
      const sources = [...exchange?.sources ?? [], ...carried];
      exchange = { ...termOf(sources), byAverage: exchange?.byAverage ?? false };
    }
    return { month, income, mandatory, taxes, budget, exchange, taxesMissing };
  });
}
