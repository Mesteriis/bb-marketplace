// What the printed forms of an invoice (K1c) share: the parties and the regime a line prints under, with the Spanish
// mention why a line carries no Spanish IVA — «inversión del sujeto pasivo» (RD 1619/2012 art. 6.1.m,
// https://www.boe.es/buscar/act.php?id=BOE-A-2012-14696#a6) for an EU business; for a service located outside Spain (no
// letter of 6.1 names it; art. 2.1 and 2.3.b of the same decree bring non-located operations into invoicing) the
// place-of-supply rule, art. 69 Ley 37/1992 (https://www.boe.es/buscar/act.php?id=BOE-A-1992-28740#a69). The documents
// themselves: print-document.ts.

export type Party = { name: string; taxId: string | null; address: string | null; country: string | null };
/**
 * `treatment` — what a line «по клиенту» resolves to for this recipient (core/spain-tax/clients.ts); `unknown` is
 * never printed: the issue is refused before (invoices/prints.ts).
 */
export type FormParties = { issuer: Party; recipient: Party; treatment: "domestic" | "eu_b2b" | "non_eu" | "unknown";
  /** The payment block of an invoice to the client: IBAN, BIC, due date (absent on an invoice issued before). */
  payment?: { iban?: string; bic?: string; dueOn?: string; bank?: string };
  /** The name under form 2's signature line, fixed at issue (the card's signatory); absent — the issuer's name. */
  signer?: string };

/** Why a line carries no Spanish IVA, as the invoice must say (RD 1619/2012 art. 6.1.m; art. 69 Ley 37/1992). */
export const noVatReason = {
  eu_b2b: "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE",
  non_eu: "Operación no sujeta al IVA español: art. 69 Ley 37/1992 (lugar de realización del servicio)",
} as const;

/** The regime a line prints under: its own, or for «по клиенту» what it resolves to for the recipient. */
export function lineRegime(line: { vat: string; rate?: string | null }, treatment: FormParties["treatment"]) {
  if (line.rate) return "domestic" as const;
  const regime = line.vat === "client" ? treatment : line.vat;
  return regime === "eu_b2b" || regime === "non_eu" ? regime : "unknown" as const;
}
