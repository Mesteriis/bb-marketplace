// «Россия и резидентство»: НДФЛ of a year from the payslips of the employment contracts against what was withheld, and
// ЭКОС for the Spanish return in euros by the Bank of Russia's rate. Read only; for reference.
import type { Actor } from "../../../core/registry/model.ts";
import { foreignWork, type RateQuote } from "../../../core/russia-tax/foreign.ts";
import { ndflYear, type NdflMonth } from "../../../core/russia-tax/ndfl.ts";
import type { RussiaYearView } from "../../../core/russia-tax/contract.ts";
import { residenceFor, residenceWarning, taxResidence, type TaxResidence } from "../../../core/spain-tax/residence.ts";

type TaxMonth = { month: string; contractId: string; document: string; accruedMinor: string | null; ndflMinor: string | null; taxableYtdMinor: string | null;
  paidOn: string | null };

export type RussiaTaxDeps = {
  today(): string;
  residence: { all(): TaxResidence[] };
  /** `contracts` — each employment contract with the month its first version starts (`null` — not known). */
  payroll: { taxMonths(actor: Actor, year: number): Promise<{ months: TaxMonth[]; startMonth: string | null;
    contracts?: { id: string; startMonth: string | null }[] }> };
  /** The Bank of Russia's EUR rate in force on a day; `null` — not available. */
  eurRate(date: string): Promise<RateQuote | null>;
  /** Saved residences, oldest first: the journal of «Учитывать в расчётах». */
  residenceJournal(): { at: string; detail: unknown }[];
};

const switchEntry = taxResidence.pick({ year: true, includeForeign: true, foreignCredit: true }).loose();
/** Each time «Учитывать в расчётах» of the year changed (the first saved word counts when it turned the switch on). */
function switchLog(journal: { at: string; detail: unknown }[], year: number) {
  const log: { at: string; includeForeign: boolean; foreignCredit: "art80" | "none" | null }[] = [];
  let last = "off";
  for (const { at, detail } of journal) {
    // The journal keeps the switch and its variant, not the personal part of the residence.
    const read = switchEntry.safeParse(detail).data;
    if (!read || read.year !== year) continue;
    // Counted only with a chosen variant; a turn is a change of «off» / «art80» / «none».
    const now = read.includeForeign && read.foreignCredit ? read.foreignCredit : "off";
    if (now === last) continue;
    last = now;
    log.push({ at, includeForeign: now !== "off", foreignCredit: now === "off" ? null : read.foreignCredit });
  }
  return log;
}

const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const rateNote = "Курс: официальный курс евро ЦБ РФ (XML_daily.asp) на дату последней выплаты зарплаты месяца по листку (без выплат — на последний день месяца); BCE и Banco de España курс рубля не публикуют с 2022 года — ждёт бухгалтера.";

export function createRussiaTax(deps: RussiaTaxDeps) {
  /**
   * Months of the year over the contracts: the sums of one month together, unread when the payslip of a contract in force
   * that month is missing or unread. A contract is in force from its first version's month (unknown — all year) through
   * its last payslip when another contract starts after that payslip (a change of employer, tax audit item 11); otherwise
   * on to the year's end. «Общий облагаемый доход» of a payslip is its employer's own to date: the month's taxable income
   * to date is the latest one of every contract so far.
   */
  async function months(actor: Actor, year: number) {
    const { months: rows, startMonth, contracts: known = [] } = await deps.payroll.taxMonths(actor, year);
    const starts = new Map(known.map(row => [row.id, row.startMonth]));
    const ids = [...new Set(rows.map(row => row.contractId))];
    const lastOf = new Map(ids.map(id => [id, rows.filter(row => row.contractId === id).map(row => row.month).sort().at(-1)!]));
    const followed = (id: string) => ids.some(other => other !== id && (starts.get(other) ?? null) !== null && starts.get(other)! > lastOf.get(id)!);
    const inForce = (id: string, month: string) => {
      const start = starts.get(id) ?? null;
      if (start !== null && month < start) return false;
      return !(followed(id) && month > lastOf.get(id)!);
    };
    const add = (a: string | null, b: string | null) => a === null || b === null ? null : (BigInt(a) + BigInt(b)).toString();
    const result: (NdflMonth & { paidOn: string | null; taxableYtdMinor: string | null })[] = [];
    for (const month of [...new Set(rows.map(row => row.month))].sort()) {
      const own = rows.filter(row => row.month === month);
      const sum = (pick: (row: TaxMonth) => string | null) => own.map(pick).reduce<string | null>((total, value) => add(total, value), "0");
      // Each contract's taxable income to date as of this month: its latest payslip so far.
      const ytd = ids.filter(id => rows.some(row => row.contractId === id && row.month <= month))
        .map(id => rows.filter(row => row.contractId === id && row.month <= month).sort((a, b) => a.month.localeCompare(b.month)).at(-1)!.taxableYtdMinor)
        .reduce<string | null>((total, value) => add(total, value), "0");
      // A contract in force without its payslip this month: the month's НДФЛ and taxable income to date are unknown (a
      // partial «Общий облагаемый доход» would make the base go negative) — unread; the accrued stays.
      const missing = ids.some(id => inForce(id, month) && !own.some(row => row.contractId === id));
      result.push({ month, accruedMinor: sum(row => row.accruedMinor), ndflMinor: missing ? null : sum(row => row.ndflMinor),
        taxableYtdMinor: missing ? null : ytd, document: own[0].document,
        paidOn: own.map(row => row.paidOn).filter((day): day is string => Boolean(day)).sort().at(-1) ?? null });
    }
    return { rows: result, startMonth };
  }

  async function spainPart(rows: Awaited<ReturnType<typeof months>>["rows"]) {
    const counted = rows.filter(row => row.accruedMinor !== null && row.ndflMinor !== null)
      .map(row => ({ month: row.month, rubMinor: row.accruedMinor!, ndflRubMinor: row.ndflMinor!, rateDate: row.paidOn ?? lastDay(row.month) }));
    const rates = new Map(await Promise.all([...new Set(counted.map(row => row.rateDate))].map(async date => [date, await deps.eurRate(date)] as const)));
    return foreignWork(counted, rates);
  }

  return {
    /** The days whose rate model 100 needs for the years given (small slice 10): what the step that fills the rates asks. */
    async rateDays(actor: Actor, years: readonly number[]) {
      const days: string[] = [];
      for (const year of years) {
        const { rows } = await months(actor, year);
        for (const row of rows) if (row.accruedMinor !== null && row.ndflMinor !== null) days.push(row.paidOn ?? lastDay(row.month));
      }
      return [...new Set(days)].sort();
    },
    async year(actor: Actor, year: number): Promise<RussiaYearView> {
      const residence = residenceFor(deps.residence.all(), year);
      const { rows, startMonth } = await months(actor, year);
      // ЭКОС: remote work under an employment contract with a Russian organisation (an assumption for the lawyers).
      const ndfl = ndflYear({ year, today: deps.today(), status: residence.ru.status, remote: true, months: rows, startMonth });
      const { country: _country, ...own } = residence;
      return { year, review: "needs_review", residence: { ...own, warning: residenceWarning(residence) }, ndfl,
        spain: { ...await spainPart(rows), rateNote }, switchLog: switchLog(deps.residenceJournal(), year) };
    },
    /** ЭКОС of the year in euros for model 100; `null` — no payslips (the owner's figures of the year stand). */
    async foreignWork(actor: Actor, year: number) {
      const { rows, startMonth } = await months(actor, year);
      if (!rows.length) return null;
      const spain = await spainPart(rows);
      // A month without a payslip (or unread) leaves the year incomplete, as НДФЛ says.
      const ndfl = ndflYear({ year, today: deps.today(), status: "nonresident", remote: true, months: rows, startMonth });
      return { incomeMinor: spain.eurMinor, taxMinor: spain.taxEurMinor, complete: spain.complete && ndfl.complete,
        source: "Расчётные листки трудового договора; курс евро ЦБ РФ на дату выплаты" };
    },
  };
}

export type RussiaTax = ReturnType<typeof createRussiaTax>;
