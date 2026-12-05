// Spain's tax deadlines for the budget: the year's model 130 quarters of the tax target (by deadline), the IVA estimate
// of the current quarter (303) and model 100 of the year before when it is to pay; 303 and 100 are paid by the AEAT archive
// or a «Pago de impuestos» in their window. Also the month's «отложить на налоги» of the tax target. Every figure waits
// for PBA. Counted once per data version and day: the tax target rebuilds the cashflow and IRPF input.
import { dataVersion } from "../data-version.ts";
import { annualTaxRows, carryoverTaxRows, quarterTaxRows, settleTaxes, type TaxDue } from "../../../core/budget/mandatory.ts";
import type { OpenVat } from "../../../core/spain-tax/open-vat.ts";
import { cashflowView, type CashflowInput } from "../../../core/cashflow/view.ts";
import { isAeatTaxPayment } from "../../../core/personal/tax-payment.ts";
import { filingDeadline, periodFor } from "../../../core/tax-forecast/calendar.ts";
import { cashflowInput, type CashflowSourceDeps } from "../cashflow/source.ts";
import type { CashflowState } from "../cashflow/rpc.ts";

export type BudgetTaxDeps = CashflowSourceDeps & {
  /** Model 100 of a year: to pay (positive) or back; `null` — not counted. */
  annual?(year: number, known?: KnownTarget): Promise<string | null>;
  /** Model 303 of today's quarter and the earlier ones not paid yet; without it only today's quarter (`vatLine`). */
  vatQuarters?(input: CashflowInput): OpenVat[];
  /** The cashflow «Обзор» counts already (same data version and day): the target is not built a second time. */
  cashflow?(): Promise<CashflowState>;
};
/** The cashflow input and the tax target already counted for this data version: model 100 of that year reuses them. */
export type KnownTarget = { input: CashflowInput; target: ReturnType<typeof cashflowView>["taxTarget"] };
export type BudgetTaxes = { rows: TaxDue[]; notes: string[]; reserve: { months: string[]; minor: string } | null;
  /** Past quarters, oldest first: 130 of the tax target (filed, else accrued) and 303 paid by the AEAT archive. */
  past?: { m130: string[]; m303: string[] } };
type Base = BudgetTaxes & { paid: Parameters<typeof settleTaxes>[1]; known?: KnownTarget };

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const shift = (month: string, by: number) => {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
};

export function budgetTaxes(deps: BudgetTaxDeps) {
  const version = () => dataVersion(deps.db);
  let base: { stamp: string; value: Promise<Base> } | undefined;
  const annual = new Map<number, Promise<{ rows: TaxDue[]; notes: string[] }>>();

  async function read(month: string): Promise<BudgetTaxes> {
    const stamp = `${version()}:${deps.today()}`;
    if (base?.stamp !== stamp) {
      base = { stamp, value: quarters() };
      annual.clear();
    }
    const own = await base.value;
    const [year, index] = month.split("-").map(Number);
    let rows = own.rows;
    let notes = own.notes;
    // Model 100 of the year before: in the months of its instalments, and in today's month after June, when an instalment
    // past its deadline may still be unpaid (it is carried there, overdue, until paid).
    const today = deps.today();
    const late = month === today.slice(0, 7) && index > 6;
    if ((index === 6 || index === 11 || late) && deps.annual) {
      if (!annual.has(year)) annual.set(year, yearRows(year - 1, own.known));
      const extra = await annual.get(year)!;
      rows = [...rows, ...extra.rows];
      notes = [...notes, ...extra.notes];
    }
    return { rows: settleTaxes(rows, own.paid), notes, reserve: own.reserve && own.reserve.months.includes(month) ? own.reserve : null, past: own.past };
  }

  /** Only what is counted already for this data version and day; `null` — nothing yet (the overview card does not wait). */
  function ready(month: string): Promise<BudgetTaxes> | null {
    return base?.stamp === `${version()}:${deps.today()}` ? read(month) : null;
  }

  async function yearRows(year: number, known?: KnownTarget) {
    try {
      return { rows: annualTaxRows(year, await deps.annual!(year, known)), notes: [] };
    } catch (error) {
      return { rows: [], notes: [`Модель 100 за ${year} не посчитана: ${message(error)}`] };
    }
  }

  async function quarters(): Promise<Base> {
    const rows: TaxDue[] = [];
    let input: CashflowInput;
    let vat: { minor: string | null; label: string } | null;
    let view: ReturnType<typeof cashflowView>;
    try {
      if (deps.cashflow) ({ input, vat, view } = await deps.cashflow());
      else {
        const raw = await cashflowInput(deps);
        input = deps.targetExtras ? { ...raw, ...await deps.targetExtras(raw) } : raw;
        vat = deps.vatLine?.(input) ?? null;
        view = cashflowView(input.vat || !deps.vatLine ? input : { ...input, vatLine: vat });
      }
    } catch (error) {
      return { rows, notes: [`Налоговые сроки не посчитаны: ${message(error)}`], reserve: null, paid: { archive: [], bank: [] }, past: { m130: [], m303: [] } };
    }
    const target = view.taxTarget;
    rows.push(...quarterTaxRows(target.year, target.quarters));
    // Quarters of last year's 130 still not paid after their deadline: a debt does not vanish with the turn of the year.
    rows.push(...carryoverTaxRows(target.carryover));
    const open = deps.vatQuarters?.(input);
    if (open) {
      for (const row of open) {
        if (!row.minor || row.minor === "0") continue;
        const name = `Модель 303 · ${["I", "II", "III", "IV"][row.quarter - 1]} квартал${row.current ? "" : ` ${row.year}`}`;
        rows.push({ key: `303:${row.dueOn}`, label: name, dueOn: row.dueOn, minor: row.minor, status: "expected", note: row.label, model: "303",
          year: row.year, quarter: row.quarter, ...row.filed ? { filed: true } : {} });
      }
    } else if (vat?.minor && vat.minor !== "0") {
      const today = input.today;
      const period = periodFor(Number(today.slice(0, 4)), Number(today.slice(5, 7)), "quarterly");
      const quarter = Math.ceil(Number(period.through.slice(5, 7)) / 3);
      const due = filingDeadline(period, "quarterly").dueOn;
      rows.push({ key: `303:${due}`, label: `Модель 303 · ${["I", "II", "III", "IV"][quarter - 1]} квартал`, dueOn: due, minor: vat.minor,
        status: "expected", note: vat.label, model: "303", year: Number(period.through.slice(0, 4)), quarter });
    }
    // Bank tax payments the 130 of the target already took are not offered to 303 and 100.
    const taken = new Set(target.sources.payments.rows.filter(row => row.kind !== "other").map(row => row.id));
    const bank = input.operations.filter(row => row.region === "ES" && row.currency === "EUR" && row.minor.startsWith("-")
      && row.sphere !== "excluded" && row.sphere !== "exchange" && isAeatTaxPayment(row.description) && !taken.has(row.id))
      .map(row => ({ date: row.date, minor: row.minor.slice(1) })).sort((a, b) => a.date.localeCompare(b.date));
    const archive = input.archivePayments.map(row => ({ model: row.model, year: row.year, quarter: row.quarter, paidOn: row.paidOn, minor: row.minor }));
    // «Отложить на налоги»: what is overdue and this month's share now, the monthly share up to the deadline's month.
    const aside = view.setAside;
    const month = input.today.slice(0, 7);
    let reserve: Base["reserve"] = null;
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
    return { rows, notes: [], reserve, paid: { archive, bank }, past: { m130, m303 }, known: { input, target } };
  }

  return Object.assign(read, { ready });
}
