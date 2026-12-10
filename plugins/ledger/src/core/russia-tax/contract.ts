// Wire contract of «Россия и резидентство»: НДФЛ of the year from the payslips (rubles) and ЭКОС for the Spanish return
// (rubles and euros apart, the rate and its source by month). For reference, waiting for the lawyers.
import { z } from "zod";
import { taxResidence } from "../spain-tax/residence.ts";

const minor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u);
const day = z.iso.date();

export const ndflView = z.strictObject({
  year: z.int(), currency: z.literal("RUB"), review: z.literal("needs_review"), status: z.enum(["resident", "nonresident"]), rule: z.string().nullable(),
  months: z.strictObject({ month, state: z.enum(["ok", "missing", "unrecognized"]), accruedMinor: minor.nullable(), ndflMinor: minor.nullable(),
    document: z.string().nullable(), baseMinor: minor.nullable(), baseFrom: z.enum(["taxable", "accrued"]).nullable(),
    expectedMinor: minor.nullable(), differenceMinor: minor.nullable() }).array(),
  baseMinor: minor, taxMinor: minor.nullable(), withheldMinor: minor, differenceMinor: minor.nullable(),
  result: z.enum(["доплата", "возврат", "нет разницы"]).nullable(),
  complete: z.boolean(), deductionsAvailable: z.boolean(), issues: z.string().array(), sources: z.string().array(),
});

const rate = z.strictObject({ date: z.string(), value: z.string(), nominal: z.int(), source: z.string() });
export const foreignWorkView = z.strictObject({
  months: z.strictObject({ month, rubMinor: minor, ndflRubMinor: minor, rateDate: day, rate: rate.nullable(), eurMinor: minor.nullable(),
    ndflEurMinor: minor.nullable() }).array(),
  rubMinor: minor, ndflRubMinor: minor, eurMinor: minor, taxEurMinor: minor, complete: z.boolean(), issues: z.string().array(),
});

export const russiaYearView = z.strictObject({
  year: z.int(), review: z.literal("needs_review"),
  residence: taxResidence.extend({ stored: z.boolean(), warning: z.string().nullable() }),
  ndfl: ndflView,
  /** ЭКОС for the Spanish return: rubles and euros never added together. */
  spain: foreignWorkView.extend({ rateNote: z.string() }),
  /** When «Учитывать в расчётах» of the year was turned on or off. */
  switchLog: z.strictObject({ at: z.string(), includeForeign: z.boolean(), foreignCredit: z.enum(["art80", "none"]).nullable() }).array(),
});
export type RussiaYearView = z.output<typeof russiaYearView>;

/** The stored Bank of Russia rates and the latest run of the step that fills them (small slice 10). */
export const cbrRatesView = z.strictObject({
  stored: z.int().min(0),
  last: z.strictObject({ startedAt: z.iso.datetime(), finishedAt: z.iso.datetime(), received: z.int().min(0), left: z.int().min(0),
    error: z.string().nullable() }).nullable(),
});
export type CbrRatesView = z.output<typeof cbrRatesView>;

/** The Bank of Russia's official euro rate kept as history (rates history slice): the span, the days of setting, the latest run. */
export const cbrHistoryView = z.strictObject({
  source: z.string(), loadedToday: z.boolean(), from: z.iso.date().nullable(), through: z.iso.date().nullable(), days: z.int().min(0),
  first: z.iso.date().nullable(), last: z.iso.date().nullable(),
  /** Runs without a rate set longer than the New Year holidays (review 1): asked again by the next run. */
  gaps: z.strictObject({ from: z.iso.date(), until: z.iso.date() }).array(),
  run: z.strictObject({ trigger: z.enum(["auto", "button"]), startedAt: z.iso.datetime(), finishedAt: z.iso.datetime(), received: z.int().min(0),
    left: z.int().min(0), error: z.string().nullable() }).nullable(),
});

export type CbrHistoryRatesView = z.output<typeof cbrHistoryView>;

/** The euro rate «Обзор» shows a sum «в эквиваленте» with: `value` roubles for `nominal` euros, set by the bank on `setOn`. */
export const eurRateToday = z.strictObject({
  today: z.iso.date(),
  rate: z.strictObject({ setOn: z.iso.date(), value: z.string().regex(/^[1-9]\d{0,5}\.\d{1,4}$/u), nominal: z.int().min(1).max(1_000_000) }).nullable(),
});
export type EurRateToday = z.output<typeof eurRateToday>;

export const russiaTaxRpcSchemas = {
  "russiaTax.year": { input: z.strictObject({ year: z.int().min(2000).max(2100) }), output: russiaYearView },
  "russiaTax.rates": { input: z.strictObject({}), output: cbrRatesView },
  /** The owner's «Обновить курсы ЦБ»: the same step as the start's and the schedule's, now. */
  "russiaTax.refreshRates": { input: z.strictObject({}), output: cbrRatesView },
  "russiaTax.cbrHistory": { input: z.strictObject({}), output: cbrHistoryView },
  /** The owner's «Обновить»: the history step now, even when the day is loaded. */
  "russiaTax.refreshCbrHistory": { input: z.strictObject({}), output: cbrHistoryView },
  /** Read only: the last rate set on today or before that the history holds; no network, nothing stored. */
  "russiaTax.eurRateToday": { input: z.strictObject({}), output: eurRateToday },
} as const;
