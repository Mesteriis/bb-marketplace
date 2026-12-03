// Words and sums of «Налоги Испании» notes.
export const romanQuarter = ["I", "II", "III", "IV"] as const;

/** «−14,11 €», «2 817,85 €» from cents. */
export function euro(minor: string) {
  const negative = minor.startsWith("-");
  const digits = (negative ? minor.slice(1) : minor).padStart(3, "0");
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
  return `${negative ? "−" : ""}${whole},${digits.slice(-2)} €`;
}

/** Russian plural by the number: 1 поставщик, 2 поставщика, 5 поставщиков. */
export function plural(count: number, one: string, few: string, many: string) {
  const tens = count % 100;
  const units = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  return units === 1 ? one : units >= 2 && units <= 4 ? few : many;
}

/** «02.06.2026» from «2026-06-02». */
export const dayText = (date: string) => date.split("-").reverse().join(".");
