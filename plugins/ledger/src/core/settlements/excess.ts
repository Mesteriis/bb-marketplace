// The client's money beyond what a contract invoiced (small slice 4, the parent's rule): received less invoiced with its
// corrections and voids, in the contract's currency — never added across currencies. No telling an advance from an
// overpayment: one neutral note, the accountant decides. The figures stay as they are.

/** What a contract's client paid beyond its invoices at a date, in its currency (`minor` > 0). */
export type ClientExcess = { contractId: string; currency: string; minor: string };

const romanQuarter = ["I", "II", "III", "IV"];
const amount = (minor: bigint) => {
  const digits = minor.toString().padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)}`;
};

/** «На конец IV квартала 2026» — the date a quarter's note is counted at. */
export const quarterEndLabel = (year: number, quarter: number) => `На конец ${romanQuarter[quarter - 1]} квартала ${year}`;
/** Next to 130 / 100: the excess as it is today. */
export const todayLabel = "На сегодня";

/** The one note; `when` — the date it is counted at, absent — as the settlements screen says it, today. */
export function excessNote(row: ClientExcess, when?: string) {
  const text = `клиент заплатил на ${amount(BigInt(row.minor))} ${row.currency} больше выставленного по договору ${row.contractId}: IVA с этой `
    + "суммы не начислен, в доходе 130/100 она учтена. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру.";
  return when ? `${when} ${text}` : `К${text.slice(1)}`;
}

/**
 * The notes next to 130 / 100 today: EUR only (130 counts no other currency), none by devengo — its income is the
 * invoices, never a receipt.
 */
export function excessTodayNotes(rows: readonly ClientExcess[] | undefined, criterion: string | null) {
  if (criterion === "accrual") return [];
  return (rows ?? []).filter(row => row.currency === "EUR").map(row => excessNote(row, todayLabel));
}
