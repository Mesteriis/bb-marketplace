// Spain's taxes counted once per data version and day for every reader: every obligation in view (model 130 of the
// target year and the five before, 303 of today's quarter and the twenty before, 100 from the activity's start but at most
// five years back), every tax payment (the AEAT archive, the bank's «Pago de impuestos», the owner's word) and their one
// distribution. «Обзор», the budget of any month and the forecast take rows from this result; none counts its own.
import { annualObligation, taxDues, type TaxDue, type TaxObligationView } from "../../../core/budget/mandatory.ts";
import { advanceObligations, distributeTaxes, romanQuarter, targetYear, yearTaxTarget } from "../../../core/cashflow/tax.ts";
import type { CashflowInput } from "../../../core/cashflow/view.ts";
import { openVatLine, type OpenVat } from "../../../core/spain-tax/open-vat.ts";
import { euro } from "../../../core/spain-tax/text.ts";
import { filingDeadline, periodFor } from "../../../core/tax-forecast/calendar.ts";
import type { TaxLink, TaxSettlement } from "../../../core/taxes/settlement.ts";

export type TaxStateDeps = {
  /** Model 303 of today's quarter and the earlier ones with something to pay. */
  vatQuarters?(input: CashflowInput): OpenVat[];
  /** Model 100 of a year: to pay (positive) or back; `null` — not counted. */
  annual?(year: number, known: { input: CashflowInput; target: ReturnType<typeof yearTaxTarget> }): Promise<string | null>;
  /** Model 100 of a year paid whole or split 60/40 (the owner's word, art. 62.2 RIRPF); `null` — not set. */
  annualPayment?(year: number): "whole" | "split" | null;
  /** The owner's word on obligations that «требуют сверки». */
  taxLinks?(): readonly TaxLink[];
};
export type TaxState = {
  settlement: TaxSettlement; obligations: TaxObligationView[];
  /** The budget's tax rows, every month's: a reader picks its own. */
  dues: TaxDue[];
  /** «Налоги» on «Обзор»: model 303 as settled; `null` — nothing of it to show. */
  vatLine: { minor: string | null; label: string } | null;
  notes: string[];
};

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function taxState(input: CashflowInput, deps: TaxStateDeps): Promise<TaxState> {
  const notes: string[] = [];
  const target = targetYear(input.today);
  const plain = { today: input.today, operations: input.operations, subscriptions: new Map(input.subscriptions.map(row => [row.id, row])),
    archivePayments: input.archivePayments, archiveDeclarations: input.archiveDeclarations, regime: input.regime, deductions: input.deductions,
    advanceRates: input.advanceRates,
    // The owner's facts of the year count the 130 the same way as the target does (criterion of imputation, casillas 06, 13).
    ...input.incomeRecognition ? { incomeRecognition: input.incomeRecognition } : {}, ...input.advanceFacts ? { advanceFacts: input.advanceFacts } : {},
    ...input.books ? { books: input.books } : {}, ...input.filedIncome ? { filedIncome: input.filedIncome } : {} };
  const obligations: TaxObligationView[] = advanceObligations(plain).map(row => ({ ...row, note: null,
    labels: [`Модель 130 · ${romanQuarter[row.quarter! - 1]} квартал${row.year === target ? "" : ` ${row.year}`}`] }));
  const open = deps.vatQuarters?.(input) ?? [];
  for (const row of open) {
    if (!row.minor || row.minor === "0" || row.noteOnly) {
      // No line to pay, yet documents a provisional list holds may come to this quarter (review 6): said in the notes.
      if (row.held) notes.push(`IVA 303 · ${romanQuarter[row.quarter - 1]} квартал ${row.year}: ${row.held} — строки к уплате нет; после записи подачи она может появиться.`);
      continue;
    }
    // A rectificativa of a filed quarter (review 6): its own obligation, apart from the quarter's 303, due as its line says.
    if (row.rectificativa) {
      obligations.push({ key: `303r:${row.year}:${row.quarter}:${row.rectificativa.n}`, model: "303", year: row.year,
        quarter: row.quarter, filed: row.filed, note: null, labels: [row.label.replace(/^IVA 303/u, "Модель 303")],
        instalments: [{ opensOn: row.rectificativa.opensOn, dueOn: row.dueOn, minor: row.minor }] });
      continue;
    }
    const opensOn = filingDeadline(periodFor(row.year, row.quarter * 3, "quarterly"), "quarterly").opensOn ?? row.dueOn;
    obligations.push({ key: `303:${row.year}:${row.quarter}`, model: "303", year: row.year, quarter: row.quarter, filed: row.filed, note: row.label,
      // What the quarter's line says of a provisional list (review 4–5) goes with it to the budget, the cash flow and the forecast.
      labels: [`Модель 303 · ${romanQuarter[row.quarter - 1]} квартал${row.current ? "" : ` ${row.year}`}`
        + (row.unconfirmed ? " · в архиве есть декларация, подача не записана — подтвердите состав" : "") + (row.held ? ` · ${row.held}` : "")],
      instalments: [{ opensOn, dueOn: row.dueOn, minor: row.minor }] });
  }
  if (deps.annual) {
    const known = { input, target: yearTaxTarget(plain) };
    const today = Number(input.today.slice(0, 4));
    // Model 100 of every year since the activity (at most the five before today): an unpaid return does not leave by age.
    const start = input.regime.startsOn ? Number(input.regime.startsOn.slice(0, 4)) : today - 2;
    for (let year = Math.max(start, today - 5); year <= today; year++) {
      try {
        const own = annualObligation(year, await deps.annual(year, known), deps.annualPayment?.(year) ?? null);
        if (own) obligations.push(own);
      } catch (error) {
        notes.push(`Модель 100 за ${year} не посчитана: ${message(error)}`);
      }
    }
  }
  // The 130 of the years in view come with the distribution itself: the rest are the obligations above.
  const settlement = distributeTaxes(plain, { obligations: obligations.filter(row => row.model !== "130"), links: deps.taxLinks?.() ?? [] });
  // «Налоги» on «Обзор»: what is left of each 303 not paid; today's quarter alone is exactly its own line, as before.
  const vatLine = deps.vatQuarters ? openVatLine(open.map(row => {
    const own = settlement.obligations.find(item => item.key === (row.rectificativa
      ? `303r:${row.year}:${row.quarter}:${row.rectificativa.n}` : `303:${row.year}:${row.quarter}`));
    return own ? { ...row, minor: own.leftMinor, status: own.status } : row;
  })) : null;
  // What an archive payment left over all the obligations of its period (review 7): said, never lost.
  for (const item of settlement.overpaid) {
    const payment = input.archivePayments.find(row => row.id === item.payment);
    if (!payment) continue;
    const period = payment.quarter === null ? String(payment.year) : `${romanQuarter[payment.quarter - 1]} квартал ${payment.year}`;
    // Often Ledger's estimate falls short (the filed result not entered), not an overpayment (review 8 of the K1 audit, 1).
    notes.push(`Платёж AEAT от ${payment.paidOn.split("-").reverse().join(".")} (${payment.model}, ${period}) на ${euro(item.minor)} больше, чем Ledger насчитал `
      + "по обязательствам периода: возможно, оценка Ledger занижена — внесите результат подачи; если это переплата — уточните у бухгалтера.");
  }
  return { settlement, obligations, dues: taxDues(obligations, settlement), vatLine, notes };
}
