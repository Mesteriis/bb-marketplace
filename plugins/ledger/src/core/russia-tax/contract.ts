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

export const russiaTaxRpcSchemas = {
  "russiaTax.year": { input: z.strictObject({ year: z.int().min(2000).max(2100) }), output: russiaYearView },
} as const;
