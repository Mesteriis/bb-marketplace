// Test helper: the budget's tax rows from the one distribution (`settleTaxObligations` → `taxDues`), as every reader gets them.
import { annualObligation, taxDues, type TaxDue, type TaxObligationView } from "../../src/core/budget/mandatory.ts";
import { settleTaxObligations, type ArchiveTaxPayment, type BankTaxDebit, type TaxLink } from "../../src/core/taxes/settlement.ts";

let serial = 0;
/** A quarter's 303 or 130 with its filing window (the month after the quarter, to the deadline). */
export function quarterly(model: "303" | "130", year: number, quarter: number, dueOn: string, minor: string, filed = false, label?: string): TaxObligationView {
  const opensOn = `${dueOn.slice(0, 8)}01`;
  return { key: `${model}:${year}:${quarter}`, model, year, quarter, filed, note: null, labels: [label ?? `Модель ${model} · ${quarter}`],
    instalments: [{ opensOn, dueOn, minor }] };
}
export const annual = (year: number, minor: string) => annualObligation(year, minor, "split")!;
export const bank = (date: string, minor: string): BankTaxDebit => ({ account: "es", id: `b${++serial}`, date, minor });
export const archive = (model: string, year: number, quarter: number | null, paidOn: string, minor: string): ArchiveTaxPayment =>
  ({ id: `a${++serial}`, model, year, quarter, paidOn, minor, bank: null });
export function dues(obligations: TaxObligationView[], paid: { archive?: ArchiveTaxPayment[]; bank?: BankTaxDebit[]; links?: TaxLink[] } = {}): TaxDue[] {
  return taxDues(obligations, settleTaxObligations({ obligations, archive: paid.archive ?? [], bank: paid.bank ?? [], links: paid.links ?? [] }));
}
export const view = (rows: TaxDue[]) => rows.map(row => [row.key, row.minor, row.status]);
