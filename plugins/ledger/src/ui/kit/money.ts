/** `1 234,50 EUR`: whole part grouped the Russian way, minor units after a comma. */
export function money(minor: string, currency: string, places = 2) {
  const value = BigInt(minor);
  const scale = 10n ** BigInt(places);
  const absolute = value < 0n ? -value : value;
  const whole = (absolute / scale).toLocaleString("ru-RU");
  const fraction = places ? "," + (absolute % scale).toString().padStart(places, "0") : "";
  return `${value < 0n ? "−" : ""}${whole}${fraction} ${currency}`;
}

const signs: Record<string, string> = { RUB: "₽", EUR: "€", USD: "$", GBP: "£" };

/** `7 175,00 €`: the sum with the currency's sign, every space a no-break one. */
export function amount(minor: string, currency: string, places = 2) {
  return `${money(minor, "", places).trimEnd()} ${signs[currency] ?? currency}`;
}
