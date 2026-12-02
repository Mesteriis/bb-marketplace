export function currencyPlaces(currency: string) {
  return new Intl.NumberFormat("ru-RU", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}
