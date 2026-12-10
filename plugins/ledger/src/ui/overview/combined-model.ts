// «Обзор», «Все»: Spain's euros and Russia's roubles as one sum in euros at the Bank of Russia rate — «в эквиваленте».
// The owner's decision of 10.12.2026; only this view adds the regions, and only on the screen: nothing is stored, taxes
// and books stay apart. The result has the shape of one region's money, so the summary shows it as it shows a region.
import type { Envelope, RegionCash } from "../../core/cashflow/contract.ts";
import { rubToEur } from "../../core/russia-tax/foreign.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { ForecastInput } from "./forecast-model.ts";

/** `value` roubles for `nominal` euros, set by the bank on `setOn`. */
export type EurRate = { setOn: string; value: string; nominal: number };

const noRate = "Нет курса ЦБ РФ.";
/** The envelopes of the summary, in the cashflow's order. */
const ids: readonly Envelope["id"][] = ["accounts", "taxes", "social", "subscriptions", "receivable", "free"];

/** Kopecks to euro cents, half a cent away from zero: a debt keeps its sign. */
function toEur(rub: bigint, rate: EurRate) {
  return rub < 0n ? -rubToEur(-rub, rate) : rubToEur(rub, rate);
}

/** Spain's sum plus Russia's at the rate; `null` — a side has no data or there is no rate. */
function add(spain: string | null, russia: string | null, rate: EurRate | null) {
  return spain === null || russia === null || !rate ? null : (BigInt(spain) + toEur(BigInt(russia), rate)).toString();
}

function both(spain: Envelope, russia: Envelope, rate: EurRate | null): Envelope {
  const minor = add(spain.minor, russia.minor, rate);
  return {
    ...spain, currency: "EUR", minor, lines: [],
    // A reserve without a rate names its reason where the summary lists what is missing.
    title: rate ? spain.title : `${spain.title} (нет курса ЦБ РФ)`,
    // The regions' own notes say what a sum leaves out (dollars apart, a stale balance, an account without a statement):
    // they stay, each under its region's name (review of A2).
    note: !rate ? noRate
      : spain.minor === null ? `Нет данных: Испания. Испания: ${spain.note}`
      : russia.minor === null ? `Нет данных: Россия. Россия: ${russia.note}`
      : `Испания ${amount(spain.minor, spain.currency)} + Россия ${amount(russia.minor, russia.currency)}, в эквиваленте. `
        + `Испания: ${spain.note} Россия: ${russia.note}`,
  };
}

/** The money of «Все»: an envelope both regions have is their sum, one only Spain has (taxes, invoices) is Spain's. */
export function combinedCash(spain: RegionCash, russia: RegionCash, rate: EurRate | null): RegionCash {
  const envelopes = ids.flatMap(id => {
    const es = spain.envelopes.find(row => row.id === id);
    const ru = russia.envelopes.find(row => row.id === id);
    if (es && ru) return both(es, ru, rate);
    if (es) return es;
    return ru ? both({ ...ru, minor: "0" }, ru, rate) : [];
  });
  // Invoices are counted in Spain: the combined money reads as Spain's for «Ожидается по счетам».
  return { region: "ES", title: "Все", currency: "EUR", lines: [...spain.lines, ...russia.lines], totals: [], envelopes, note: null };
}

/** The forecast of «Все»: the regions' month ends added, the roubles at today's rate; a month a side cannot count has no value. */
export function combinedForecast(spain: ForecastInput, russia: ForecastInput, rate: EurRate | null): ForecastInput {
  const gaps = [spain.incomeGap, russia.incomeGap].flatMap(month => month ?? []).sort();
  return {
    currency: "EUR", incomeGap: gaps[0] ?? null, opening: { minor: add(spain.opening.minor, russia.opening.minor, rate) },
    rows: spain.rows.map((row, index) => {
      const other = russia.rows[index];
      return { month: row.month, endMinor: other?.month === row.month ? add(row.endMinor, other.endMinor, rate) : null };
    }),
  };
}

/** One line under the switch: the rate and its day, or what to do without one. */
export function rateLine(rate: EurRate | null) {
  if (!rate) return "Курса ЦБ РФ нет: сводная сумма недоступна. Обновите «Официальные курсы» в настройках Ledger.";
  const value = rate.value.replace(".", ",");
  return `Рубли пересчитаны в евро по курсу ЦБ РФ на ${formatDay(rate.setOn)}: ${value} ₽ за ${rate.nominal} €. `
    + "Суммы в эквиваленте; налоги и книги считаются раздельно.";
}
