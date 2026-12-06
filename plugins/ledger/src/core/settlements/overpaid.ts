// A client's overpayment of an invoice with Spanish IVA (small slice 3): the register keeps what came in beyond the
// invoice as the client's advance, income 130 / 100 counts the whole receipt and 303 charges no IVA on it. Which is
// right — an advance with its IVA or a refund — is the accountant's question: Ledger says it, the figures stay.

/** One receipt's part beyond the IVA invoices it paid (the register's advance of the same document). */
export type OverpaidReceipt = { contractId: string; invoiceIds: string[]; date: string; currency: string; minor: string };

const euro = (minor: bigint) => {
  const digits = minor.toString().padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)} €`;
};

/** Next to the income of model 130 and 100. */
export const overpaidIncomeNote = (minor: bigint) => `Переплата клиента ${euro(minor)} учтена как доход: аванс или возврат — вопрос бухгалтеру.`;

/** In the settlements check of a contract. */
export const overpaidContractNote = (contractId: string, minor: bigint) =>
  `Переплата клиента ${euro(minor)} (договор ${contractId}) учтена как доход: аванс или возврат — вопрос бухгалтеру.`;

/** In 303 of the quarter the overpayment came in. */
export const overpaidVatNote = (contractId: string, minor: bigint) =>
  `С переплаты клиента ${euro(minor)} (договор ${contractId}) IVA не начислен: она учтена как доход — аванс или возврат, вопрос бухгалтеру.`;

/** EUR overpayments summed by contract, in contract order. */
export function overpaidByContract(rows: readonly OverpaidReceipt[]) {
  const sums = new Map<string, bigint>();
  for (const row of rows) if (row.currency === "EUR") sums.set(row.contractId, (sums.get(row.contractId) ?? 0n) + BigInt(row.minor));
  return [...sums].sort(([a], [b]) => a.localeCompare(b));
}
