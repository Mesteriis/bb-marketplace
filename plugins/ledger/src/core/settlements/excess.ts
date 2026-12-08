// The client's money the register holds unallocated (small slice 6, after the repeat review of small slice 4): the
// contract's advance — received and not set off against an invoice — by a date and in its currency, never added across
// currencies. No telling an advance from an overpayment: one neutral note, the accountant decides. The text claims only
// what is true: the IVA question for a Spanish client, the income of 130 / 100 by cobros in EUR. The figures stay as they are.

/** A contract's unallocated money at a date (`minor` > 0); `domestic` — a Spanish client; `accrual` — the year counts income by devengo. */
export type ClientExcess = { contractId: string; currency: string; minor: string; domestic: boolean; accrual?: boolean;
  /** Another currency the client paid in EUR (fx income, slice 3): by cash its income was the bank's euros of the receipt. */
  converted?: true };

const romanQuarter = ["I", "II", "III", "IV"];
const amount = (minor: bigint) => {
  const digits = minor.toString().padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)}`;
};

/** «На конец IV квартала 2026» — the date a quarter's note is counted at. */
export const quarterEndLabel = (year: number, quarter: number) => `На конец ${romanQuarter[quarter - 1]} квартала ${year}`;
/** «На конец 2026 года» — model 100 of a year gone by. */
export const yearEndLabel = (year: number) => `На конец ${year} года`;
/** The current year: as it is today. */
export const todayLabel = "На сегодня";

/** The one note; `when` — the date it is counted at, absent — as the settlements screen says it, today. */
export function excessNote(row: ClientExcess, when?: string) {
  const head = `по договору ${row.contractId} остаются не распределёнными по счетам ${amount(BigInt(row.minor))} ${row.currency} клиента`;
  const said = [
    row.domestic ? "IVA с этой суммы не начислен" : null,
    // By devengo the income is the invoices: nothing is claimed of it. 130 / 100 count no currency but EUR.
    row.accrual ? null : row.currency === "EUR" ? "в доходе 130/100 она учтена" : row.converted ? "в доходе 130/100 она учтена в EUR по поступлению"
      : "в 130/100 она не учтена: оплаты не в EUR в расчёт не входят",
  ].filter(Boolean);
  const question = row.domestic ? "Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру." : "Аванс это или возврат клиенту — вопрос бухгалтеру.";
  const text = `${head}${said.length ? `: ${said.join(", ")}.` : "."} ${question}`;
  return when ? `${when} ${text}` : `П${text.slice(1)}`;
}

/**
 * Next to 130 / 100: the money of the year whose income holds it (any client — the income question is the same), EUR only
 * (130 counts no other currency); none by devengo — its income is the invoices, never a receipt.
 */
export function excessIncomeNotes(rows: readonly ClientExcess[] | undefined, when: string, criterion: string | null) {
  if (criterion === "accrual") return [];
  return (rows ?? []).filter(row => row.currency === "EUR" || row.converted).map(row => excessNote({ ...row, accrual: false }, when));
}
