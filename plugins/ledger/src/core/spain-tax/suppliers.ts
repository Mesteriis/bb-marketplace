// Suppliers of the autónomo for IVA: one key per payee (as the subscriptions find it), the owner's word on where the
// supplier is, and starting hints that are only hints («проверьте»), never counted.
import { z } from "zod";
import { payeeBrand, payeeKey, titleOf } from "../subscriptions/detect.ts";
import { isEuCountry, vatPrefix } from "./places.ts";

export const supplierPlace = z.enum(["es", "eu", "non_eu", "unknown"]);
export type SupplierPlace = z.output<typeof supplierPlace>;
const country = z.string().regex(/^[A-Z]{2}$/u);

/** The owner's word: Spain; the EU with its country and VAT number when known; a third country; or «не знаю». */
export const supplierDecision = z.strictObject({
  key: z.string().trim().min(1).max(200), place: supplierPlace, country: country.nullable(),
  vatNumber: z.string().regex(/^[A-Z]{2}[A-Z0-9]{2,13}$/u).nullable(),
}).superRefine((value, context) => {
  const problem = (message: string, path: string) => context.addIssue({ code: "custom", message, path: [path] });
  if (value.place === "eu" && (!value.country || value.country === "ES" || !isEuCountry(value.country))) {
    problem("Для поставщика из ЕС укажите страну ЕС, кроме Испании.", "country");
  }
  if (value.place === "non_eu" && value.country && isEuCountry(value.country)) problem("Страна из ЕС — выберите «ЕС».", "country");
  if ((value.place === "es" || value.place === "unknown") && value.country) problem("Страна указывается для ЕС и третьих стран.", "country");
  if (value.vatNumber && (value.place !== "eu" || !value.country || !value.vatNumber.startsWith(vatPrefix(value.country)))) {
    problem("Номер НДС указывается для поставщика из ЕС и начинается с кода его страны.", "vatNumber");
  }
});
export type SupplierDecision = z.output<typeof supplierDecision>;

/** A pure text function remembered per description: statements repeat the same payees thousands of times. */
function remembered<T>(read: (text: string) => T) {
  const cache = new Map<string, T>();
  return (text: string) => {
    const known = cache.get(text);
    if (known !== undefined || cache.has(text)) return known as T;
    if (cache.size >= 50_000) cache.clear();
    const value = read(text);
    cache.set(text, value);
    return value;
  };
}

/** The supplier of a debit: the payee key of the subscriptions; `null` when the text names nobody. */
export const supplierKey = remembered(payeeKey);
/** The supplier's brand (its first name word): «OpenAI Ireland Limited» and «OPENAI *CHATGPT SUBSCR» are one supplier. */
export const supplierBrand = remembered(payeeBrand);
/** The name the owner reads in a statement line («Pago con tarjeta · MERCADONA · Tarjeta •• 1111» → «MERCADONA»). */
export const supplierTitle = remembered(titleOf);

export type SupplierHint = { place: Exclude<SupplierPlace, "unknown">; country: string | null; reason: string };

/** Country codes read as a country when they stand alone in a description. */
const otherCountries: ReadonlySet<string> = new Set(["US", "GB", "CH", "NO", "CA", "AU", "SG", "IL", "JP", "IN", "AE", "HK", "TR"]);
/** Where the company that usually bills these services is; a hint for the owner to check, never a fact. */
const knownServices: Record<string, string> = {
  github: "US", zoom: "US", notion: "US", figma: "US", cloudflare: "US", digitalocean: "US",
  anthropic: "IE", google: "IE", apple: "IE", microsoft: "IE", dropbox: "IE", adobe: "IE", linkedin: "IE",
  jetbrains: "CZ", amazon: "LU", aws: "LU", hetzner: "DE",
};

const placeOf = (code: string): SupplierHint["place"] => code === "ES" ? "es" : isEuCountry(code) ? "eu" : "non_eu";

export function supplierHint(description: string): SupplierHint | null {
  const words = description.split(/[\s·,]+/u).filter(Boolean);
  const code = [...words].reverse().find(word => /^[A-Z]{2}$/u.test(word) && (isEuCountry(word) || otherCountries.has(word)));
  if (code) return { place: placeOf(code), country: code === "ES" ? null : code, reason: `Код страны ${code} в описании — проверьте.` };
  const key = supplierKey(description);
  const service = key ? knownServices[key.split(" ")[0]] : undefined;
  if (service) {
    return { place: placeOf(service), country: service,
      reason: `Известный сервис: счёт обычно выставляет компания из ${service} — проверьте.` };
  }
  if (/(^|\s)S\.\s?[LA]\.(\s|$)/u.test(description)) {
    return { place: "es", country: null, reason: "Испанская форма компании (S.L./S.A.) — проверьте." };
  }
  return null;
}
