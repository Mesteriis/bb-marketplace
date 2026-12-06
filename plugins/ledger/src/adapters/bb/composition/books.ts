// «Книги» wired to «Налоги Испании» (the documents of 303 and 349 as placed), the year's IRPF collection and «IRPF».
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { yearSources } from "../../../core/cashflow/tax.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { registerBooks } from "../books/rpc.ts";
import { createBooks } from "../books/service.ts";
import { cashflowInput, type CashflowSourceDeps } from "../cashflow/source.ts";
import type { Irpf } from "../irpf/service.ts";
import type { SpainTax } from "../spain-tax/service.ts";

export function openBooksRpc(bb: BbPluginApi, deps: Omit<CashflowSourceDeps, "compensations"> & { spainTax: SpainTax; irpf: Irpf; actor: Actor;
  taxpayer(): { taxId: string | null; name: string } }, resolveActor: () => Actor) {
  const books = createBooks({ db: deps.db, today: deps.today,
    documents: () => deps.spainTax.bookDocuments(),
    async years() {
      const cash = await cashflowInput({ ...deps, compensations: () => [] });
      const extras = await deps.irpf.targetExtras(cash);
      const first = [cash.regime.startsOn, ...cash.operations.filter(row => row.region === "ES").map(row => row.date)].filter((day): day is string => Boolean(day)).sort()[0];
      const now = Number(cash.today.slice(0, 4));
      const result = [];
      for (let year = first ? Math.min(Number(first.slice(0, 4)), now) : now; year <= now; year++) {
        const today = cash.today < `${year}-12-31` ? cash.today : `${year}-12-31`;
        const rows = yearSources({ today, operations: cash.operations, subscriptions: new Map(cash.subscriptions.map(row => [row.id, row])),
          archivePayments: cash.archivePayments, archiveDeclarations: cash.archiveDeclarations, regime: cash.regime, ...extras }, year);
        result.push({ year, income: rows.income, expenses: rows.expenses, incomeMinor: rows.incomeMinor, expensesMinor: rows.expensesMinor });
      }
      return result;
    },
    quarter: (year, quarter) => deps.spainTax.quarter(year, quarter),
    async annual(year) {
      const view = await deps.irpf.annual(deps.actor, year);
      return { incomeMinor: view.incomeMinor, expensesMinor: view.expensesMinor, closed: deps.irpf.closedYear(year) };
    },
  });
  registerBooks(bb, books, resolveActor, deps.taxpayer);
  return books;
}
