// The owner's rate of an invoice in another currency at its devengo day (spec 2026-12-08-fx-income-design.md §3.1; the
// owner's decision of 08.12.2026). Art. 79.Once LIVA — Banco de España, tipo vendedor, vigente en el devengo — sets the
// rate of a taxable base; for a service no sujeta (box 120) it is applied by analogy, not as its own norm: the accountant
// has not confirmed it yet (PBA 77). The same rate gives the income by devengo (IRPF names no source of rate). The rate
// keeps its value, day and source, so an official rate offered later fills the same three fields. None is ever put in
// silently: an invoice without it stays «нужна сумма в EUR».
import { z } from "zod";

export const fxRate = z.strictObject({
  rate: z.string().regex(/^(0|[1-9][0-9]{0,5})(\.[0-9]{1,8})?$/u).refine(value => Number(value) > 0, "Курс больше нуля."),
  on: z.iso.date(), source: z.string().trim().min(1).max(500),
});
export type FxRate = z.output<typeof fxRate>;

/** A Ledger invoice's rate: its catalog id (`manual:…`) and the rate. */
export const saleRate = z.strictObject({ invoiceId: z.string().min(1).max(600), ...fxRate.shape });
export type SaleRate = z.output<typeof saleRate>;

const dayText = (date: string) => date.split("-").reverse().join(".");
/** «Курс 0,9050 EUR за 1 USD от 03.11.2026 (Banco de España, tipo vendedor).» */
export const rateNote = (fx: FxRate, currency: string) =>
  `Курс ${fx.rate.replace(".", ",")} EUR за 1 ${currency} от ${dayText(fx.on)} (${fx.source}).`;
