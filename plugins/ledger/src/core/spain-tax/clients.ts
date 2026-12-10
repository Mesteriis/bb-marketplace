// IVA of a sale by the client's type in the registry, after the autonomo-invoicing rules (Ley 37/1992 art. 69, 25).
import { isEuCountry } from "./places.ts";

export type VatClient = {
  id: string; name: string; country?: string; taxId?: string;
  taxKind?: "es_business" | "es_individual" | "eu_business" | "eu_individual" | "non_eu_business";
  /** The card's address: its postal code tells the Canaries, Ceuta and Melilla (tax audit of 10.12.2026, item 7). */
  address?: string;
};
/** `domestic` — IVA 21 %; `eu_b2b` — intra-EU service, no IVA, 349 key S; `non_eu` — not subject (art. 69). */
export type ClientTreatment = { kind: "domestic" | "eu_b2b" | "non_eu" | "unknown"; warning: string | null };

const noVatNumber = "Клиент ЕС без номера НДС: IVA 21 % — сверьте с gestoría.";

/**
 * A Spanish business outside the territory of IVA (art. 3.Uno, 3.Dos.1º a) and b) LIVA: Canarias, Ceuta, Melilla), by the
 * postal code of its address — 35 and 38 the Canaries, 51 Ceuta, 52 Melilla. A B2B service to it is located there (art.
 * 69.Uno.1º LIVA): not subject to Spanish IVA, box 120. A private person there is not: art. 69.Uno.2º keeps it in Spain.
 */
export function outsideVatTerritory(client: Pick<VatClient, "country" | "taxKind" | "address">) {
  if (client.country !== "ES" || client.taxKind !== "es_business" || !client.address) return null;
  const code = /(?:^|\D)(35|38|51|52)\d{3}(?:\D|$)/u.exec(client.address)?.[1];
  return code === undefined ? null : code === "51" ? "Ceuta" : code === "52" ? "Melilla" : "Canarias";
}

export function clientTreatment(client: VatClient): ClientTreatment {
  switch (client.taxKind) {
    case "es_business": {
      const territory = outsideVatTerritory(client);
      return territory ? { kind: "non_eu", warning: `${territory}: вне территории испанского IVA (ст. 3 и 69 LIVA) — IVA не начисляется, база в поле 120; `
        + `${territory === "Canarias" ? "IGIC" : "IPSI"} Ledger не считает.` } : { kind: "domestic", warning: null };
    }
    case "es_individual":
      return { kind: "domestic", warning: null };
    case "eu_business":
      return client.taxId ? { kind: "eu_b2b", warning: null } : { kind: "domestic", warning: noVatNumber };
    case "eu_individual":
      return { kind: "domestic", warning: "Частное лицо из ЕС: IVA 21 % — сверьте с gestoría." };
    case "non_eu_business":
      return { kind: "non_eu", warning: null };
  }
  const { country } = client;
  if (!country) return { kind: "unknown", warning: null };
  if (country === "ES") return { kind: "domestic", warning: null };
  if (!isEuCountry(country)) return { kind: "non_eu", warning: null };
  return client.taxId ? { kind: "eu_b2b", warning: null } : { kind: "domestic", warning: noVatNumber };
}
