import type { OfficialQuote } from "../../../core/billing-fx/rates.ts";

const positiveDecimal = /^\d{1,15},\d{1,15}$/;
const currencyIdentity = {
  USD: { id: "R01235", numericCode: "840" },
  EUR: { id: "R01239", numericCode: "978" },
} as const;

const decimal = (value: string) => value.replace(",", ".");
function scaledDecimal(value: string): bigint {
  const [whole, fraction] = value.split(",");
  return BigInt(whole + fraction.padEnd(15, "0"));
}

export function parseDailyXml(xml: string, expectedDate: string):
  | { status: "invalid_snapshot" | "date_mismatch" }
  | { status: "official"; USD: OfficialQuote; EUR: OfficialQuote } {
  const invalid = { status: "invalid_snapshot" } as const;

  // Accept the flat XML_daily.asp document shape. Validate every row and consume
  // the entire document so partial responses and unexpected markup fail closed.
  const document = /^(?:<\?xml version="1\.0" encoding="windows-1251"\?>\s*)?<ValCurs\s+Date="(\d{2}\.\d{2}\.\d{4})"\s+name="[^"<>&]+"\s*>([\s\S]*)<\/ValCurs>$/.exec(xml.trim());
  if (!document) return invalid;
  const [, date, rows] = document;
  const row = /\s*<Valute ID="(R\d{5}[A-Z]?)">\s*(?:<NumCode>(\d{3})<\/NumCode>\s*)?<CharCode>([A-Z]{3})<\/CharCode>\s*<Nominal>([1-9]\d{0,8})<\/Nominal>\s*<Name>(?:[^<>&]|&(?:amp|lt|gt|apos|quot|#\d+|#x[0-9a-fA-F]+);)+<\/Name>\s*<Value>([^<]*)<\/Value>\s*(?:<VunitRate>([^<]*)<\/VunitRate>\s*)?<\/Valute>/y;
  const content = rows.trim();
  const ids = new Set<string>();
  const codes = new Set<string>();
  const quotes: Partial<Record<"USD" | "EUR", OfficialQuote>> = {};

  while (row.lastIndex < content.length) {
    const match = row.exec(content);
    if (!match) return invalid;
    const [, id, numericCode, currency, nominal, value, perUnit] = match;
    if (ids.has(id) || codes.has(currency) || !positiveDecimal.test(value) || !/[1-9]/.test(value)) return invalid;
    ids.add(id);
    codes.add(currency);
    if (currency === "RUB") return invalid;
    if (currency !== "USD" && currency !== "EUR") {
      if (numericCode === currencyIdentity.USD.numericCode || numericCode === currencyIdentity.EUR.numericCode) {
        return invalid;
      }
      continue;
    }
    const identity = currencyIdentity[currency];
    if (id !== identity.id || (numericCode !== undefined && numericCode !== identity.numericCode)) return invalid;
    // XML_daily.asp publishes a separate per-unit rate, which may have more
    // decimal places than Value. Compare the published values without rounding.
    if (perUnit !== undefined) {
      if (!positiveDecimal.test(perUnit)) return invalid;
      const unit = scaledDecimal(perUnit);
      if (unit === 0n || unit * BigInt(nominal) !== scaledDecimal(value)) return invalid;
    }
    quotes[currency] = { value: decimal(value), nominal: Number(nominal) };
  }

  if (!quotes.USD || !quotes.EUR) return invalid;
  if (date !== expectedDate) return { status: "date_mismatch" };
  return { status: "official", USD: quotes.USD, EUR: quotes.EUR };
}
