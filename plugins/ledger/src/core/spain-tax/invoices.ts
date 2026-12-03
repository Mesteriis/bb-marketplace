// The IVA regime of a supplier's invoice (a Ledger expense): the invoice, not the supplier's country, decides — one
// supplier may charge Spanish IVA one month and apply the reverse charge the next. The owner confirms the regime; until
// then a hint from the expense's own fields counts, marked «проверьте».
import { z } from "zod";
import { isEuCountry, vatPrefix } from "./places.ts";
import { supplierHint } from "./suppliers.ts";

/** 1 Spanish IVA in the invoice; 2 EU supplier, reverse charge; 3 EU supplier charged Spanish IVA without the buyer's
 * NIF-IVA (not deductible); 4 seller outside the EU, reverse charge (art. 84.Uno.2º LIVA); 5 no invoice with IVA. */
export const invoiceRegime = z.enum(["es_vat", "eu_reverse", "eu_charged", "non_eu_reverse", "no_invoice"]);
export type InvoiceRegime = z.output<typeof invoiceRegime>;

const id = z.string().min(1).max(256);
export const invoiceDecision = z.strictObject({
  projectId: id, expenseId: id, regime: invoiceRegime,
  /** The supplier's legal entity as the invoice names it. */
  supplierName: z.string().trim().min(1).max(255),
  country: z.string().regex(/^[A-Z]{2}$/u).nullable(),
  vatNumber: z.string().regex(/^[A-Z]{2}[A-Z0-9]{2,13}$/u).nullable(),
  /** The invoice number or the original it comes from. */
  reference: z.string().trim().min(1).max(255),
}).superRefine((value, context) => {
  const problem = (message: string, path: string) => context.addIssue({ code: "custom", message, path: [path] });
  const eu = value.regime === "eu_reverse" || value.regime === "eu_charged";
  if (eu && (!value.country || value.country === "ES" || !isEuCountry(value.country))) {
    problem("Для поставщика из ЕС укажите страну ЕС, кроме Испании.", "country");
  }
  if (value.regime === "non_eu_reverse" && value.country && isEuCountry(value.country)) {
    problem("Продавец вне ЕС не может быть из страны ЕС.", "country");
  }
  if (value.vatNumber && value.country && !value.vatNumber.startsWith(vatPrefix(value.country))) {
    problem("Номер НДС начинается с кода страны поставщика.", "vatNumber");
  }
});
export type InvoiceDecision = z.output<typeof invoiceDecision>;

export const invoiceId = (key: { projectId: string; expenseId: string }) => `${key.projectId}\u0000${key.expenseId}`;

export type InvoiceExpense = {
  projectId: string; expenseId: string; supplier: string; basis: string;
  vat: { baseMinor: string; rate: string; vatMinor: string } | null;
};
export type InvoiceHint = { regime: InvoiceRegime | null; country: string | null; reason: string };

const reverseCharge = /inversi[oó]n\s+del\s+sujeto\s+pasivo|reverse\s+charge|autoliquidaci[oó]n|инверси|обратн\S*\s+начислени/iu;

/** Another invoice of the same supplier the owner decided: its legal entity and country. */
export type KnownSupplier = { supplierName: string; country: string | null };

export function invoiceHint(expense: InvoiceExpense, known?: KnownSupplier): InvoiceHint {
  const vat = expense.vat;
  if (vat && vat.vatMinor !== "0") {
    return { regime: "es_vat", country: null,
      reason: `В расходе IVA ${vat.rate} % — проверьте: если поставщик из ЕС начислил IVA без вашего NIF-IVA, выберите «IVA начислен поставщиком ЕС».` };
  }
  if (vat?.rate === "0" || reverseCharge.test(expense.basis)) {
    if (known?.country && known.country !== "ES") {
      return { regime: isEuCountry(known.country) ? "eu_reverse" : "non_eu_reverse", country: known.country,
        reason: `IVA 0 % или inversión del sujeto pasivo в счёте, поставщик из ${known.country} (по счёту «${known.supplierName}») — проверьте.` };
    }
    const place = supplierHint(expense.supplier);
    if (!place || place.place === "es" || !place.country) {
      return { regime: null, country: null, reason: "Inversión del sujeto pasivo в счёте: укажите страну поставщика." };
    }
    return { regime: place.place === "eu" ? "eu_reverse" : "non_eu_reverse", country: place.country,
      reason: `IVA 0 % или inversión del sujeto pasivo в счёте, поставщик из ${place.country} — проверьте.` };
  }
  return { regime: "no_invoice", country: null, reason: "В расходе нет выделенного IVA — проверьте счёт." };
}
