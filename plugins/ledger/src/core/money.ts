export function currencyPlaces(currency: string) {
  try {
    return new Intl.NumberFormat("ru-RU", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    // A code outside ISO 4217 (USDT in ZenMoney): two places, as ZenMoney's list counted it.
    return 2;
  }
}

/** A term of a money sum: minor units as a string (`null` — unknown, skipped) and its currency. */
export type MoneyTerm = { minor: string | null; currency: string };

/**
 * Σ of terms that must all be in `currency`. A term in another currency is a programming error — EUR and RUB are never
 * added together — so it throws instead of mixing; callers filter foreign terms out (and show them apart) first.
 */
export function sumInCurrency(terms: readonly MoneyTerm[], currency: string): bigint {
  let total = 0n;
  for (const term of terms) {
    if (term.currency !== currency) throw new Error(`Сумма в ${currency} получила слагаемое в ${term.currency}: валюты не складываются.`);
    if (term.minor !== null) total += BigInt(term.minor);
  }
  return total;
}

const signs: Record<string, string> = { EUR: "€", RUB: "₽", USD: "$", GBP: "£" };

/** «1 210,00 €», «−5,00 €», «1 234 JPY»: the sum with as many places as its currency has, grouped by spaces, with its sign. */
export function moneyText(minor: string, currency: string) {
  const places = currencyPlaces(currency);
  const negative = minor.startsWith("-");
  const digits = (negative ? minor.slice(1) : minor).padStart(places + 1, "0");
  const whole = (places ? digits.slice(0, -places) : digits).replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
  return `${negative ? "−" : ""}${whole}${places ? `,${digits.slice(-places)}` : ""} ${signs[currency] ?? currency}`;
}
