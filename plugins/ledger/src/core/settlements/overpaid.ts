// A client's overpayment of an invoice with Spanish IVA (small slice 3): the register keeps what came in beyond the
// invoice as the client's advance, income 130 / 100 counts the whole receipt and 303 charges no IVA on it. Which is
// right — an advance with its IVA or a refund — is the accountant's question: Ledger says it, the figures stay.

/** One receipt's part beyond the IVA invoices it paid (the register's advance of the same document). */
export type OverpaidReceipt = { contractId: string; invoiceIds: string[]; date: string; currency: string; minor: string };

const amount = (minor: bigint, currency = "EUR") => {
  const digits = minor.toString().padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)} ${currency === "EUR" ? "€" : currency}`;
};

/** Next to the income of model 130 and 100. */
export const overpaidIncomeNote = (minor: bigint) => `Переплата клиента ${amount(minor)} учтена как доход: аванс или возврат — вопрос бухгалтеру.`;

/** In the settlements check of a contract. */
export const overpaidContractNote = (contractId: string, minor: bigint, currency: string) =>
  `Переплата клиента ${amount(minor, currency)} (договор ${contractId}) учтена как доход: аванс или возврат — вопрос бухгалтеру.`;

/** In 303 of the quarter the overpayment came in. */
export const overpaidVatNote = (contractId: string, minor: bigint, currency: string) =>
  `С переплаты клиента ${amount(minor, currency)} (договор ${contractId}) IVA не начислен: она учтена как доход — аванс или возврат, вопрос бухгалтеру.`;

/** Overpayments summed by contract and currency — currencies never added up (small slice 4) — in contract, then currency order. */
export function overpaidByContract(rows: readonly OverpaidReceipt[]): [string, string, bigint][] {
  const sums = new Map<string, [string, string, bigint]>();
  for (const row of rows) {
    const key = `${row.contractId}\u0000${row.currency}`;
    const sum = sums.get(key) ?? [row.contractId, row.currency, 0n];
    sums.set(key, [sum[0], sum[1], sum[2] + BigInt(row.minor)]);
  }
  return [...sums.values()].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
}
