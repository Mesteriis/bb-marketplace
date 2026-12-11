// ЭКОС income for the Spanish return: rubles by month and euros by the official rate of the Bank of Russia on the day of
// the month's salary payment (the rate of the payer's country: the ECB and the Banco de España publish no RUB rate since
// 2022 — waits for the accountant). Rubles and euros are kept apart and never added together.

export type RateQuote = { date: string; value: string; nominal: number; source: string };
export type ForeignMonth = { month: string; rubMinor: string; ndflRubMinor: string; rateDate: string };

/** Kopecks to euro cents at «value RUB for nominal EUR», half a cent up. */
export function rubToEur(rub: bigint, quote: { value: string; nominal: number }) {
  const [whole, fraction = ""] = quote.value.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const value = BigInt(whole + fraction);
  // cents = rub kopecks / 100 × nominal / (value / scale) × 100
  const numerator = rub * BigInt(quote.nominal) * scale;
  return (numerator * 2n + value) / (value * 2n);
}

export function foreignWork(months: readonly ForeignMonth[], rates: ReadonlyMap<string, RateQuote | null>) {
  const rows = months.map(row => {
    const rate = rates.get(row.rateDate) ?? null;
    return { month: row.month, rubMinor: row.rubMinor, ndflRubMinor: row.ndflRubMinor, rateDate: row.rateDate, rate,
      eurMinor: rate ? rubToEur(BigInt(row.rubMinor), rate).toString() : null,
      ndflEurMinor: rate ? rubToEur(BigInt(row.ndflRubMinor), rate).toString() : null };
  });
  const sum = (values: (string | null)[]) => values.reduce((total, value) => total + BigInt(value ?? "0"), 0n).toString();
  const missing = rows.filter(row => !row.rate);
  return {
    months: rows,
    rubMinor: sum(rows.map(row => row.rubMinor)), ndflRubMinor: sum(rows.map(row => row.ndflRubMinor)),
    eurMinor: sum(rows.map(row => row.eurMinor)), taxEurMinor: sum(rows.map(row => row.ndflEurMinor)),
    complete: rows.length > 0 && missing.length === 0,
    issues: missing.length ? [`Нет курса ЦБ РФ на дату выплаты: ${missing.map(row => `${row.month.slice(5)}.${row.month.slice(0, 4)}`).join(", ")} — сумма в евро неполная.`] : [],
  };
}
export type ForeignWorkView = ReturnType<typeof foreignWork>;
