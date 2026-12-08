// «Книги» wired (K2a, review 1): the documents of «Налоги Испании» (no sums), and — only to compare the books with — 303
// and 349 of each quarter, the year's IRPF collection of the target of model 130 and model 100 of «IRPF».
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { targetYear, yearTotals } from "../../../core/cashflow/tax.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { registerBooks } from "../books/rpc.ts";
import { createBooks } from "../books/service.ts";
import type { Taxpayer } from "../books/workbook.ts";
import { cashflowInput, type CashflowSourceDeps } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import type { Irpf } from "../irpf/service.ts";
import type { SpainTax } from "../spain-tax/service.ts";

/** The autónomo's business of the registry (the one behind the autónomo settlements): the books' header. */
export function autonomoTaxpayer(db: ImportDatabase): Taxpayer | null {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_registry_records'").get()) return null;
  const rows = db.prepare(`SELECT DISTINCT b.id, json_extract(b.body, '$.name') AS name, json_extract(b.body, '$.legalName') AS legal,
      json_extract(b.body, '$.taxId') AS tax_id
    FROM ledger_registry_records s
    JOIN ledger_registry_records c ON c.kind='client' AND c.id=json_extract(s.body, '$.clientId')
    JOIN ledger_registry_records b ON b.kind='business' AND b.id=json_extract(c.body, '$.businessId')
    WHERE s.kind='settlement' AND json_extract(s.body, '$.contour')='autonomo'`).all();
  if (rows.length !== 1 || !rows[0].tax_id) return null;
  return { taxId: String(rows[0].tax_id), name: String(rows[0].legal ?? rows[0].name ?? "") };
}

export function openBooksRpc(bb: BbPluginApi, deps: Omit<CashflowSourceDeps, "compensations"> & { spainTax: SpainTax; irpf: Irpf; actor: Actor },
  resolveActor: () => Actor) {
  /** The target's own collection of the year, to today or the year's end; `withBooks: false` — as before K2b. */
  async function totalsOf(year: number, withBooks: boolean, until?: string) {
    const read = await cashflowInput({ ...deps, compensations: () => [] });
    const end = until && until < `${year}-12-31` ? until : `${year}-12-31`;
    const cash = { ...read, today: read.today < end ? read.today : end };
    const { books, ...former } = await deps.irpf.targetExtras(cash);
    return yearTotals({ today: cash.today, operations: cash.operations,
      subscriptions: new Map(cash.subscriptions.map(row => [row.id, row])), archivePayments: cash.archivePayments,
      archiveDeclarations: cash.archiveDeclarations, regime: cash.regime, ...former, ...withBooks ? { books } : {} }, year);
  }
  const books = createBooks({ db: deps.db, irpfStore: deps.irpf.store, today: deps.today,
    context: () => deps.spainTax.bookContext(),
    quarter: (year, quarter) => deps.spainTax.quarter(year, quarter),
    formerQuarter: (year, quarter) => deps.spainTax.formerQuarter(year, quarter),
    yearTotals: (year, until) => totalsOf(year, true, until),
    // K2b, the transition: the calculation's former selection (without the books), compared with the books apart.
    formerYearTotals: (year, until) => totalsOf(year, false, until),
    async annual(year) {
      const view = await deps.irpf.annual(deps.actor, year);
      const today = deps.today();
      return { incomeMinor: view.incomeMinor, expensesMinor: view.expensesMinor, closedOn: deps.irpf.closedOn(year),
        comparable: targetYear(today < `${year}-12-31` ? today : `${year}-12-31`) === year };
    },
    taxpayer: () => autonomoTaxpayer(deps.db),
  });
  registerBooks(bb, books, resolveActor);
  return books;
}
