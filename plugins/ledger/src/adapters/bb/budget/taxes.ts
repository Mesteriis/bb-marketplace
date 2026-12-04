// Spain's tax deadlines for the budget: the year's model 130 quarters of the tax target (by deadline), the IVA estimate
// of the current quarter (303) and model 100 of the year before when it is to pay. Every figure waits for PBA.
import { annualTaxRows, quarterTaxRows, type TaxDue } from "../../../core/budget/mandatory.ts";
import { yearTaxTarget } from "../../../core/cashflow/tax.ts";
import type { CashflowInput } from "../../../core/cashflow/view.ts";
import { filingDeadline, periodFor } from "../../../core/tax-forecast/calendar.ts";
import { cashflowInput, type CashflowSourceDeps } from "../cashflow/source.ts";

export type BudgetTaxDeps = CashflowSourceDeps & {
  /** Model 100 of a year: to pay (positive) or back; `null` — not counted. */
  annual?(year: number): Promise<string | null>;
};

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function budgetTaxes(deps: BudgetTaxDeps) {
  return async (month: string): Promise<{ rows: TaxDue[]; notes: string[] }> => {
    const rows: TaxDue[] = [];
    const notes: string[] = [];
    let input: CashflowInput;
    try {
      const raw = await cashflowInput(deps);
      input = deps.targetExtras ? { ...raw, ...await deps.targetExtras(raw) } : raw;
    } catch (error) {
      return { rows, notes: [`Налоговые сроки не посчитаны: ${message(error)}`] };
    }
    const target = yearTaxTarget({ today: input.today, operations: input.operations, subscriptions: new Map(input.subscriptions.map(row => [row.id, row])),
      archivePayments: input.archivePayments, archiveDeclarations: input.archiveDeclarations, regime: input.regime, deductions: input.deductions,
      advanceRates: input.advanceRates });
    rows.push(...quarterTaxRows(target.quarters));
    const vat = deps.vatLine?.(input);
    if (vat?.minor && vat.minor !== "0") {
      const today = input.today;
      const period = periodFor(Number(today.slice(0, 4)), Number(today.slice(5, 7)), "quarterly");
      const quarter = Math.ceil(Number(period.through.slice(5, 7)) / 3);
      const due = filingDeadline(period, "quarterly").dueOn;
      rows.push({ key: `303:${due}`, label: `Модель 303 · ${["I", "II", "III", "IV"][quarter - 1]} квартал`, dueOn: due, minor: vat.minor,
        status: "expected", note: vat.label });
    }
    const [year, index] = month.split("-").map(Number);
    if ((index === 6 || index === 11) && deps.annual) {
      try {
        rows.push(...annualTaxRows(year - 1, await deps.annual(year - 1)));
      } catch (error) {
        notes.push(`Модель 100 за ${year - 1} не посчитана: ${message(error)}`);
      }
    }
    return { rows, notes };
  };
}
