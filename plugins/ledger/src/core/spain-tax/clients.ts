// IVA of a sale by the client's type in the registry, after the autonomo-invoicing rules (Ley 37/1992 art. 69, 25).
import { isEuCountry } from "./places.ts";

export type VatClient = {
  id: string; name: string; country?: string; taxId?: string;
  taxKind?: "es_business" | "es_individual" | "eu_business" | "eu_individual" | "non_eu_business";
  /** The card's address: its postal code only hints at the Canaries, Ceuta and Melilla (review of report C). */
  address?: string;
  /** The owner's explicit mark on a business client's card: outside the territory of IVA (tax audit of 10.12.2026, item 7). */
  territory?: Territory;
};
/** `domestic` — IVA 21 %; `eu_b2b` — intra-EU service, no IVA, 349 key S; `non_eu` — not subject (art. 69). */
export type ClientTreatment = { kind: "domestic" | "eu_b2b" | "non_eu" | "unknown"; warning: string | null };

const noVatNumber = "Клиент ЕС без номера НДС: IVA 21 % — сверьте с gestoría.";

/**
 * Spain outside the territory of IVA (art. 3.Uno with 3.Dos.1º a) and b) LIVA: Ceuta, Melilla, Canarias). A B2B service to a
 * business there is located there (art. 69.Uno.1º): not subject to Spanish IVA, box 120. Set by the owner on the card of a
 * business client only — a private person there is served in Spain with IVA (art. 69.Uno.2º).
 */
export const territories = ["canarias", "ceuta", "melilla"] as const;
export type Territory = (typeof territories)[number];
const where: Record<Territory, { at: string; like: string; code: string; local: string }> = {
  canarias: { at: "на Канарах", like: "на Канары", code: "35…/38…", local: "IGIC" },
  ceuta: { at: "в Сеуте", like: "на Сеуту", code: "51…", local: "IPSI" },
  melilla: { at: "в Мелилье", like: "на Мелилью", code: "52…", local: "IPSI" },
};
/** The line the issue's preview shows for a client marked outside the territory: the decision and its ground. */
export const territoryDecision = (territory: Territory) => `Без испанского IVA: получатель ${where[territory].at}, ст. 69.Uno.1º LIVA.`;

/**
 * A hint only, never a decision (review of report C): a Spanish business without the mark whose address carries a postal code
 * of the Canaries (35, 38), Ceuta (51) or Melilla (52) — the owner checks the card; IVA is charged as before.
 */
export function territoryHint(client: Pick<VatClient, "country" | "taxKind" | "address" | "territory">): string | null {
  if (client.country !== "ES" || client.taxKind !== "es_business" || client.territory || !client.address) return null;
  const code = /(?:^|\D)(35|38|51|52)\d{3}(?:\D|$)/u.exec(client.address)?.[1];
  if (code === undefined) return null;
  const territory: Territory = code === "51" ? "ceuta" : code === "52" ? "melilla" : "canarias";
  return `Адрес клиента похож ${where[territory].like} (индекс ${where[territory].code}): проверьте территорию в карточке клиента. `
    + "Пока она не задана, IVA начисляется как обычно.";
}

export function clientTreatment(client: VatClient): ClientTreatment {
  switch (client.taxKind) {
    case "es_business": {
      const territory = client.territory;
      return territory ? { kind: "non_eu", warning: `${territoryDecision(territory)} База в поле 120; ${where[territory].local} Ledger не считает.` }
        : { kind: "domestic", warning: null };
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
