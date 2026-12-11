// The owner's rate of an invoice in another currency at its devengo day (spec 2026-12-08-fx-income-design.md §3.1; the
// owner's decision of 08.12.2026). Art. 79.Once LIVA — Banco de España, tipo vendedor, vigente en el devengo — sets the
// rate of a taxable base; for a service no sujeta (box 120) it is applied by analogy, not as its own norm: the accountant
// has not confirmed it yet (question 77). The same rate gives the income by devengo (IRPF names no source of rate). The rate
// keeps its value, day and source, so an official rate offered later fills the same three fields. An invoice without it
// stays «нужна сумма в EUR». Since the owner's decision of 09.12.2026 (small slice 15, `auto-rate.ts`) Ledger puts the ECB's
// official rate in by itself, in the same fields, its source saying so; the owner's rate is never touched.
import { z } from "zod";

/**
 * How the rate reads (ECB rate slice): `eur_per_unit` — EUR for 1 unit of the invoice's currency, the owner's typed rate
 * (absent — the same, every rate stored before); `units_per_eur` — units for 1 EUR, the ECB's reference quote as published.
 * The quote is kept as it came — never turned into its inverse rounded to some places — and the sum in EUR is divided by it.
 */
export const rateDirection = z.enum(["eur_per_unit", "units_per_eur"]);
export type RateDirection = z.output<typeof rateDirection>;

export const fxRate = z.strictObject({
  rate: z.string().regex(/^(0|[1-9][0-9]{0,5})(\.[0-9]{1,8})?$/u).refine(value => Number(value) > 0, "Курс больше нуля."),
  on: z.iso.date(), source: z.string().trim().min(1).max(500),
  direction: rateDirection.optional(),
});
export type FxRate = z.output<typeof fxRate>;

/** A Ledger invoice's rate: its catalog id (`manual:…`) and the rate. */
export const saleRate = z.strictObject({ invoiceId: z.string().min(1).max(600), ...fxRate.shape });
export type SaleRate = z.output<typeof saleRate>;

const dayText = (date: string) => date.split("-").reverse().join(".");
/** «Курс 0,9050 EUR за 1 USD от 03.11.2026 (Banco de España, tipo vendedor).» — or «1,1172 USD за 1 EUR» for an ECB quote. */
export const rateNote = (fx: FxRate, currency: string) =>
  `Курс ${fx.rate.replace(".", ",")} ${fx.direction === "units_per_eur" ? `${currency} за 1 EUR` : `EUR за 1 ${currency}`} от ${dayText(fx.on)} (${fx.source}).`;

/**
 * The sum in EUR of a sum in the invoice's currency at its rate, half a cent away from zero: multiplied by «EUR for 1
 * unit» (as before), divided by «units for 1 EUR» — exactly, never by a rounded inverse.
 */
export function saleEuro(minor: string, fx: Pick<FxRate, "rate" | "direction">): string {
  const [whole, fraction = ""] = fx.rate.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const rate = BigInt(whole + fraction);
  const value = BigInt(minor);
  const sign = value < 0n ? -1n : 1n;
  const [numerator, denominator] = fx.direction === "units_per_eur" ? [value * scale, rate] : [value * rate, scale];
  return (((numerator * 2n) + sign * denominator) / (2n * denominator)).toString();
}
