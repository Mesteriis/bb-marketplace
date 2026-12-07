// The books' own IVA amounts of a document (K2a, review 1) — counted here from what the document says, by the norm, not
// taken from 303: the regime of a sale by the client (LIVA art. 69, 84) and the rate the invoice charges; the regime of a
// purchase by the owner's word on the invoice or the supplier, the IVA stated, the share of business use (art. 95), the
// self-assessed quota of a reverse charge (art. 84.Uno.2º, 85). The calculations' functions are never called: the books
// are a second, independent count that the reconciliation compares with them.
import { isEuCountry } from "../spain-tax/places.ts";
import type { BookClient, PurchaseDocument, SaleDocument } from "./documents.ts";

export type SaleTreatment = "domestic" | "eu_b2b" | "non_eu" | "unknown_client";
export type PurchaseTreatment = "es_vat" | "missing_vat" | "eu_services" | "isp" | "eu_charged" | "no_invoice" | "unclassified";
export type Amounts = { treatment: string; baseMinor: string; rate: string | null; quotaMinor: string; deductibleMinor: string; boxes: string[];
  /** The IRPF part of a purchase: what stays a cost after 303 (HAC/773/2019 art. 3.1.f). */
  costMinor: string };

/** A rate of a base in cents, half a cent away from zero (a negative base gives a negative quota). */
export function percentOf(base: bigint, rate: number): bigint {
  if (base < 0n) return -percentOf(-base, rate);
  return (base * BigInt(Math.round(rate * 100)) + 5_000n) / 10_000n;
}

/** The place of a service to a client (LIVA art. 69): a business of another member state with its NIF-IVA — there (349,
 * key S); outside the EU — not subject here (art. 69.Uno.1º, 69.Dos for consumers outside the EU); otherwise Spain. */
export function saleTreatment(client: BookClient | null): SaleTreatment {
  if (!client) return "unknown_client";
  switch (client.taxKind) {
    case "es_business": case "es_individual": case "eu_individual": return "domestic";
    case "eu_business": return client.taxId ? "eu_b2b" : "domestic";
    case "non_eu_business": case "non_eu_individual": return "non_eu";
  }
  if (!client.country) return "unknown_client";
  if (client.country === "ES") return "domestic";
  if (!isEuCountry(client.country)) return "non_eu";
  return client.taxId ? "eu_b2b" : "domestic";
}

/** 303 casillas of the Spanish rates (base, quota): 4 % — 01/03, 10 % — 04/06, 21 % — 07/09 (AEAT, modelo 303, 2026). */
const rateBoxes: Record<string, string[]> = { "4": ["01", "03"], "10": ["04", "06"], "21": ["07", "09"] };

/** The IVA of a sale part: by its own regime or the client's; the quota the invoice fixes, otherwise its rate's. */
export function saleAmounts(sale: SaleDocument): Amounts {
  const treatment: SaleTreatment = sale.vat === "client" ? saleTreatment(sale.client) : sale.vat;
  const base = sale.baseMinor;
  const zero = { baseMinor: base, rate: null, quotaMinor: "0", deductibleMinor: "0", costMinor: "0" };
  switch (treatment) {
    case "domestic": {
      const rate = sale.rate ?? "21";
      const quota = sale.quotaMinor ?? percentOf(BigInt(base), Number(rate)).toString();
      return { ...zero, treatment, rate, quotaMinor: quota, boxes: [...rateBoxes[rate]] };
    }
    case "eu_b2b": return { ...zero, treatment, boxes: ["59"] };
    case "non_eu": return { ...zero, treatment, boxes: ["120"] };
    case "unknown_client": return { ...zero, treatment, boxes: [] };
  }
}

/** A part of an amount by whole percent of business use, half a cent away from zero. */
export const businessShare = (minor: bigint, percent: number | null) => percent === null ? minor : percentOf(minor, percent);

/** EUR of a foreign amount at a rate («1.0842» EUR per unit), half a cent up. */
export function inEuro(minor: string, rate: string) {
  const [whole, fraction = ""] = rate.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const value = BigInt(minor) * BigInt(whole + fraction);
  return ((value * 2n + (value < 0n ? -scale : scale)) / (2n * scale)).toString();
}

/** The document's amount in EUR; `null` — another currency without a rate. A debit is positive for a payment. */
export function purchaseEuro(purchase: PurchaseDocument): string | null {
  const own = purchase.kind === "debit" ? (purchase.minor.startsWith("-") ? purchase.minor.slice(1) : `-${purchase.minor}`) : purchase.minor;
  if (purchase.currency === "EUR") return own === "-0" ? "0" : own;
  if (!purchase.euro) return null;
  return "fxRate" in purchase.euro ? inEuro(own, purchase.euro.fxRate) : purchase.euro.debitMinor;
}

/**
 * The IVA of a purchase in EUR (`amount`) and what stays a cost for IRPF. The share of business use cuts the deductible
 * IVA (art. 95 LIVA) and the cost alike; a self-assessed quota is due whole (arts. 84.Uno.2º, 85), deducted by the share.
 */
export function purchaseAmounts(purchase: PurchaseDocument, amount: string): Amounts {
  const percent = purchase.vat?.businessPercent ?? null;
  const whole = BigInt(amount);
  const plain = (treatment: PurchaseTreatment): Amounts => ({ treatment, baseMinor: amount, rate: null, quotaMinor: "0", deductibleMinor: "0", boxes: [],
    costMinor: businessShare(whole, percent).toString() });
  switch (purchase.regime) {
    case "es_vat": {
      const vat = purchase.currency === "EUR" ? purchase.vat : null;
      if (!vat || vat.vatMinor === "0") return plain("missing_vat");
      // One rule of shares: each part of the invoice by the share, half a cent away from zero. The IVA of the business part
      // is deducted whole, so its cost for IRPF is exactly the base of that part — one figure in one entry.
      const base = businessShare(BigInt(vat.baseMinor), percent);
      const deductible = businessShare(BigInt(vat.vatMinor), percent);
      return { treatment: "es_vat", baseMinor: base.toString(), rate: vat.rate, quotaMinor: "0", deductibleMinor: deductible.toString(), boxes: ["28", "29"],
        costMinor: base.toString() };
    }
    case "eu_reverse":
    case "foreign_reverse": {
      const quota = percentOf(whole, 21);
      const deductible = businessShare(quota, percent);
      const eu = purchase.regime === "eu_reverse";
      return { treatment: eu ? "eu_services" : "isp", baseMinor: amount, rate: "21", quotaMinor: quota.toString(), deductibleMinor: deductible.toString(),
        boxes: eu ? ["10", "11", "36", "37"] : ["12", "13", "28", "29"],
        // The quota not deducted (the private part) is a cost only of that part, which is no cost: the business part of the base.
        costMinor: businessShare(whole, percent).toString() };
    }
    case "eu_charged": return plain("eu_charged");
    case "no_invoice": return plain("no_invoice");
    case null: return plain("unclassified");
  }
}
