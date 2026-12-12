// Spain's tax deadlines for the budget: the rows of the one distribution of tax payments over every obligation (models
// 130, 303, 100 of every period in view), counted once with «Обзор» — a month only picks its own. Also the month's «отложить
// на налоги» of the tax target. Every figure waits for the accountant.
import { dataVersion } from "../data-version.ts";
import type { TaxDue } from "../../../core/budget/mandatory.ts";
import { cashflowState, type CashflowState } from "../cashflow/rpc.ts";
import type { CashflowSourceDeps } from "../cashflow/source.ts";

export type BudgetTaxDeps = CashflowSourceDeps & {
  /** The cashflow «Обзор» counts already (same data version and day): the taxes are not counted a second time. */
  cashflow?(): Promise<CashflowState>;
};
export type BudgetTaxes = { rows: TaxDue[]; notes: string[]; reserve: { months: string[]; minor: string } | null;
  /** Past quarters, oldest first: 130 of the tax target (filed, else accrued) and 303 paid by the AEAT archive. */
  past?: { m130: string[]; m303: string[] } };

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const shift = (month: string, by: number) => {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
};

export function budgetTaxes(deps: BudgetTaxDeps) {
  const version = () => dataVersion(deps.db);
  const state = deps.cashflow ?? cashflowState(deps);
  let base: { stamp: string; value: Promise<BudgetTaxes> } | undefined;
  /** One stamp for the count and for «is it counted already»: the data version, the day and the rights it is taken by. */
  const stampNow = () => `${version()}:${deps.today()}:${deps.rights?.() ?? ""}`;

  async function read(month: string): Promise<BudgetTaxes> {
    const stamp = stampNow();
    if (base?.stamp !== stamp) base = { stamp, value: quarters() };
    const own = await base.value;
    return { rows: own.rows, notes: own.notes, reserve: own.reserve && own.reserve.months.includes(month) ? own.reserve : null, past: own.past };
  }

  /** Only what is counted already for this data version and day; `null` — nothing yet (the overview card does not wait). */
  function ready(month: string): Promise<BudgetTaxes> | null {
    return base?.stamp === stampNow() ? read(month) : null;
  }

  async function quarters(): Promise<BudgetTaxes> {
    let counted: CashflowState;
    try {
      counted = await state();
    } catch (error) {
      return { rows: [], notes: [`Налоговые сроки не посчитаны: ${message(error)}`], reserve: null, past: { m130: [], m303: [] } };
    }
    const { input, view, taxes } = counted;
    const target = view.taxTarget;
    const archive = input.archivePayments;
    // «Отложить на налоги»: what is overdue and this month's share now, the monthly share up to the deadline's month.
    const aside = view.setAside;
    const month = input.today.slice(0, 7);
    let reserve: BudgetTaxes["reserve"] = null;
    if (aside) {
      const until = aside.dueOn ? aside.dueOn.slice(0, 7) : month;
      const months: string[] = [];
      for (let at = month; at <= until && months.length < 24; at = shift(at, 1)) months.push(at);
      reserve = { months, minor: (BigInt(aside.monthlyMinor) + BigInt(aside.overdueMinor)).toString() };
    }
    // Past quarters for the forecast's quarters ahead, across the turn of the year: 130 of earlier years as the AEAT archive
    // paid them, then what the tax target says of its own year (filed, else accrued); 303 as the archive paid it.
    const paid130 = new Map<string, bigint>();
    for (const row of archive) {
      if (row.model !== "130" || row.quarter === null || row.year >= target.year) continue;
      const key = `${row.year}-${row.quarter}`;
      paid130.set(key, (paid130.get(key) ?? 0n) + BigInt(row.minor));
    }
    const m130 = [...[...paid130].sort(([a], [b]) => a.localeCompare(b)).map(([, minor]) => minor.toString()),
      ...target.quarters.filter(row => row.dueOn < input.today && row.state !== "before_start")
        .flatMap(row => { const value = row.filedMinor ?? row.accruedMinor; return value === null ? [] : [value]; })];
    const quotas = new Map<string, bigint>();
    for (const row of archive) {
      if (row.model !== "303" || row.quarter === null) continue;
      const key = `${row.year}-${row.quarter}`;
      quotas.set(key, (quotas.get(key) ?? 0n) + BigInt(row.minor));
    }
    const m303 = [...quotas].sort(([a], [b]) => a.localeCompare(b)).map(([, minor]) => minor.toString());
    return { rows: taxes.dues, notes: taxes.notes, reserve, past: { m130, m303 } };
  }

  return Object.assign(read, { ready });
}
