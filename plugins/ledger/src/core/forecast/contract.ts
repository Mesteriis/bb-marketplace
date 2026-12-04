// Wire contract of the 12-month forecast. Spain (EUR) and Russia (RUB) apart: no sum adds the two.
import { z } from "zod";

const signedMinor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const month = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/u, "Месяц — ГГГГ-ММ.");
const region = z.enum(["ES", "RU"]);
const source = z.strictObject({ label: z.string(), minor: signedMinor });

export const forecastScenario = z.strictObject({
  region,
  income: z.strictObject({ from: month, percent: z.int().min(-100).max(500).nullable(), minor: z.string().regex(/^(0|-?[1-9][0-9]{0,17})$/u).nullable() })
    .refine(row => (row.percent === null) !== (row.minor === null), "Изменение поступлений — процент или сумма.").nullable(),
  oneOff: z.strictObject({ month, minor: z.string().regex(/^[1-9][0-9]{0,17}$/u), label: z.string().trim().min(1).max(80) }).nullable(),
  goal: z.strictObject({ id: z.string().min(1).max(64), minor: unsignedMinor }).nullable(),
  /** An exchange a month, each in its own currency: rubles leaving Russia, euros coming to Spain; no rate. */
  exchange: z.strictObject({ RU: unsignedMinor.nullable(), ES: unsignedMinor.nullable() }).nullable().optional(),
});

export const forecastRow = z.strictObject({
  month, startMinor: signedMinor.nullable(), incomeMinor: unsignedMinor.nullable(), incomeMissing: z.boolean(),
  mandatoryMinor: unsignedMinor, taxesMinor: unsignedMinor, budgetMinor: unsignedMinor, budgetByAverage: z.boolean(), budgetMissing: z.boolean(), goalsMinor: unsignedMinor,
  oneOffMinor: unsignedMinor, exchangeMinor: signedMinor.nullable(), exchangeByAverage: z.boolean(), taxesMissing: z.string().array(),
  endMinor: signedMinor.nullable(), negative: z.boolean(), belowCushion: z.boolean(),
  sources: z.strictObject({ income: source.array(), mandatory: source.array(), taxes: source.array(), budget: source.array(), goals: source.array(),
    oneOff: source.array(), exchange: source.array() }),
});
export const regionForecast = z.strictObject({
  region, currency: z.string(), opening: z.strictObject({ minor: signedMinor.nullable(), lines: source.array() }), cushionMinor: unsignedMinor.nullable(),
  rows: forecastRow.array(), firstDip: z.strictObject({ month, endMinor: signedMinor }).nullable(),
  /** The first month without receipts data: from it on the balance is not counted. */
  incomeGap: month.nullable(),
});
export type RegionForecastView = z.output<typeof regionForecast>;
const regionPair = z.strictObject({ base: regionForecast, scenario: regionForecast.nullable() });

export const forecastView = z.strictObject({
  today: z.iso.date(), months: month.array(), ES: regionPair, RU: regionPair,
  /** Why a figure may be missing (tax deadlines not counted, …). */
  notes: z.string().array(),
  goals: z.strictObject({ id: z.string(), title: z.string(), region }).array(),
});
export type ForecastView = z.output<typeof forecastView>;

const cardRegion = z.strictObject({
  currency: z.string(),
  goal: z.strictObject({ title: z.string(), savedMinor: unsignedMinor.nullable(), targetMinor: unsignedMinor.nullable(), deadline: z.iso.date().nullable(),
    state: z.enum(["reached", "overdue", "behind", "on_track"]) }).nullable(),
  firstDip: z.strictObject({ month, endMinor: signedMinor }).nullable(),
});
export const forecastCard = z.strictObject({ taxes: z.boolean(), ES: cardRegion, RU: cardRegion });
export type ForecastCardView = z.output<typeof forecastCard>;

export const forecastRpcSchemas = {
  /** Read only: the base forecast and, with a scenario, the scenario beside it. Nothing is saved. */
  "forecast.view": { input: z.strictObject({ scenario: forecastScenario.optional() }), output: forecastView },
  /** «Обзор»: the nearest goal and the first dip by region; never rebuilds the taxes. */
  "forecast.card": { input: z.strictObject({}), output: forecastCard },
};
