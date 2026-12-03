// Where a counterparty is for Spanish IVA: Spain, another member state of the EU, or a third country.

/** The 27 member states by ISO 3166 code (Greece's VAT numbers start with EL). */
const euCountries: ReadonlySet<string> = new Set([
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL",
  "PL", "PT", "RO", "SE", "SI", "SK",
]);

export const isEuCountry = (country: string) => euCountries.has(country);

/** The prefix of a member state's VAT number (VIES). */
export const vatPrefix = (country: string) => country === "GR" ? "EL" : country;
