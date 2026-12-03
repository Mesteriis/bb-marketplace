// IVA of a sale by the client's type in the registry, after the autonomo-invoicing rules (Ley 37/1992 art. 69, 25).
import { isEuCountry } from "./places.ts";

export type VatClient = {
  id: string; name: string; country?: string; taxId?: string;
  taxKind?: "es_business" | "es_individual" | "eu_business" | "eu_individual" | "non_eu_business";
};
/** `domestic` — IVA 21 %; `eu_b2b` — intra-EU service, no IVA, 349 key S; `non_eu` — not subject (art. 69). */
export type ClientTreatment = { kind: "domestic" | "eu_b2b" | "non_eu" | "unknown"; warning: string | null };

const noVatNumber = "Клиент ЕС без номера НДС: IVA 21 % — сверьте с gestoría.";

export function clientTreatment(client: VatClient): ClientTreatment {
  switch (client.taxKind) {
    case "es_business":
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
