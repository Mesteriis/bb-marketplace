// «Россия и резидентство»: НДФЛ of a year from the payslips of the employment contracts against what was withheld, and
// ЭКОС for the Spanish return in euros by the Bank of Russia's rate. Read only; for reference.
import type { Actor } from "../../../core/registry/model.ts";
import { foreignWork, type RateQuote } from "../../../core/russia-tax/foreign.ts";
import { ndflYear, type NdflMonth } from "../../../core/russia-tax/ndfl.ts";
import type { RussiaYearView } from "../../../core/russia-tax/contract.ts";
import { residenceFor, residenceWarning, taxResidence, type TaxResidence } from "../../../core/spain-tax/residence.ts";

type TaxMonth = { month: string; document: string; accruedMinor: string | null; ndflMinor: string | null; paidOn: string | null };

export type RussiaTaxDeps = {
  today(): string;
  residence: { all(): TaxResidence[] };
  payroll: { taxMonths(actor: Actor, year: number): Promise<TaxMonth[]> };
  /** The Bank of Russia's EUR rate in force on a day; `null` — not available. */
  eurRate(date: string): Promise<RateQuote | null>;
  /** Saved residences, oldest first: the journal of «Учитывать в расчётах». */
  residenceJournal(): { at: string; detail: unknown }[];
};

/** Each time «Учитывать в расчётах» of the year changed (the first saved word counts when it turned the switch on). */
function switchLog(journal: { at: string; detail: unknown }[], year: number) {
  const log: { at: string; includeForeign: boolean }[] = [];
  let last = false;
  for (const { at, detail } of journal) {
    const read = taxResidence.safeParse(detail).data;
    if (!read || read.year !== year || read.includeForeign === last) continue;
    last = read.includeForeign;
    log.push({ at, includeForeign: last });
  }
  return log;
}

const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const rateNote = "Курс: официальный курс евро ЦБ РФ (XML_daily.asp) на дату последней выплаты зарплаты месяца по листку (без выплат — на последний день месяца); BCE и Banco de España курс рубля не публикуют с 2022 года — ждёт PBA.";

export function createRussiaTax(deps: RussiaTaxDeps) {
  /** Months of the year over the contracts: the sums of one month together, unread when any payslip of it is. */
  async function months(actor: Actor, year: number) {
    const byMonth = new Map<string, NdflMonth & { paidOn: string | null }>();
    for (const row of await deps.payroll.taxMonths(actor, year)) {
      const known = byMonth.get(row.month);
      if (!known) {
        byMonth.set(row.month, { month: row.month, accruedMinor: row.accruedMinor, ndflMinor: row.ndflMinor, document: row.document, paidOn: row.paidOn });
        continue;
      }
      const add = (a: string | null, b: string | null) => a === null || b === null ? null : (BigInt(a) + BigInt(b)).toString();
      byMonth.set(row.month, { ...known, accruedMinor: add(known.accruedMinor, row.accruedMinor), ndflMinor: add(known.ndflMinor, row.ndflMinor),
        paidOn: [known.paidOn, row.paidOn].filter((day): day is string => Boolean(day)).sort().at(-1) ?? null });
    }
    return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
  }

  async function spainPart(rows: Awaited<ReturnType<typeof months>>) {
    const counted = rows.filter(row => row.accruedMinor !== null && row.ndflMinor !== null)
      .map(row => ({ month: row.month, rubMinor: row.accruedMinor!, ndflRubMinor: row.ndflMinor!, rateDate: row.paidOn ?? lastDay(row.month) }));
    const rates = new Map(await Promise.all([...new Set(counted.map(row => row.rateDate))].map(async date => [date, await deps.eurRate(date)] as const)));
    return foreignWork(counted, rates);
  }

  return {
    async year(actor: Actor, year: number): Promise<RussiaYearView> {
      const residence = residenceFor(deps.residence.all(), year);
      const rows = await months(actor, year);
      // ЭКОС: remote work under an employment contract with a Russian organisation (an assumption for the lawyers).
      const ndfl = ndflYear({ year, today: deps.today(), status: residence.ru.status, remote: true, months: rows });
      const { country: _country, ...own } = residence;
      return { year, review: "needs_review", residence: { ...own, warning: residenceWarning(residence) }, ndfl,
        spain: { ...await spainPart(rows), rateNote }, switchLog: switchLog(deps.residenceJournal(), year) };
    },
    /** ЭКОС of the year in euros for model 100; `null` — no payslips (the owner's figures of the year stand). */
    async foreignWork(actor: Actor, year: number) {
      const rows = await months(actor, year);
      if (!rows.length) return null;
      const spain = await spainPart(rows);
      return { incomeMinor: spain.eurMinor, taxMinor: spain.taxEurMinor, complete: spain.complete && rows.every(row => row.accruedMinor !== null),
        source: "Расчётные листки трудового договора; курс евро ЦБ РФ на дату выплаты" };
    },
  };
}

export type RussiaTax = ReturnType<typeof createRussiaTax>;
