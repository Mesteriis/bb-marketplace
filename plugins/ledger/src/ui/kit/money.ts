/** `1 234,50 EUR`: whole part grouped the Russian way, minor units after a comma. */
export function money(minor: string, currency: string, places = 2) {
  const value = BigInt(minor);
  const scale = 10n ** BigInt(places);
  const absolute = value < 0n ? -value : value;
  const whole = (absolute / scale).toLocaleString("ru-RU");
  const fraction = places ? "," + (absolute % scale).toString().padStart(places, "0") : "";
  return `${value < 0n ? "−" : ""}${whole}${fraction} ${currency}`;
}
