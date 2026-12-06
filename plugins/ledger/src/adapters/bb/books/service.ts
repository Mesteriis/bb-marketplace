// «Книги» over the plugin's data (K2a): the lines Ledger counts now (lines.ts), the entries posted (store.ts), the guard
// and the reconciliation with 303, 349 and the IRPF of the year. Nothing is applied by itself: the owner posts; the
// calculations do not read the books in this slice.
import { checkBooks } from "../../../core/books/check.ts";
import { keyOf, type BookEntry, type BookKind, type BookLine } from "../../../core/books/model.ts";
import { postBooks } from "../../../core/books/post.ts";
import { reconcile349, reconcileIrpf, reconcileVat, type Form349Calc, type IrpfCalc, type VatCalc } from "../../../core/books/reconcile.ts";
import type { VatQuarterView } from "../../../core/spain-tax/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { spainJournalTable } from "../spain-tax/schema.ts";
import { filings } from "../spain-tax/placed-sales.ts";
import { irpfLines, vatLines, type BookDocuments, type YearRows } from "./lines.ts";
import { openBooks } from "./store.ts";

export type BooksDeps = {
  db: ImportDatabase; today(): string;
  documents(): Promise<BookDocuments>;
  /** The IRPF rows of each year the activity has, to today (the year's target collection). */
  years(): Promise<readonly (YearRows & { incomeMinor: string; expensesMinor: string })[]>;
  quarter(year: number, quarter: number): Promise<VatQuarterView>;
  /** The year's model 100 figures as «IRPF» shows them (a closed year: as closed). */
  annual(year: number): Promise<{ incomeMinor: string; expensesMinor: string; closed: boolean }>;
};

export class BooksError extends Error {
  readonly code: "invalid";
  constructor(message: string) {
    super(message);
    this.code = "invalid";
  }
}

export function createBooks(deps: BooksDeps) {
  const store = openBooks(deps.db);
  async function lines(): Promise<BookLine[]> {
    const [documents, years] = await Promise.all([deps.documents(), deps.years()]);
    return [...vatLines(documents), ...irpfLines(years)];
  }
  const journal = (actor: string, action: string, detail: unknown) => deps.db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
    .run(actor, new Date().toISOString(), action, JSON.stringify(detail));

  return {
    lines,
    async entries() {
      return store.all();
    },
    async post(actor: Actor) {
      const wanted = await lines();
      return registryTransaction(deps.db, () => {
        const added = postBooks(wanted, store.all(), deps.today());
        if (!added.length) return { added: 0 };
        store.add(added, new Date().toISOString());
        // The journal keeps how many entries were added, never their sums or texts.
        journal(actor.id, "books.post", { added: added.length });
        return { added: added.length };
      });
    },
    async check() {
      return checkBooks(store.all(), await lines());
    },
    async view(input: { book: BookKind; year: number; quarter: number | null }) {
      const entries = store.all();
      const wanted = await lines();
      const own = entries.filter(row => row.book === input.book && row.period.year === input.year && (input.quarter === null || row.period.quarter === input.quarter));
      const sum = (rows: readonly BookEntry[], field: (row: BookEntry) => string | undefined) => rows.reduce((total, row) => total + BigInt(field(row) ?? "0"), 0n).toString();
      // IVA totals are 303's: an entry held for 303 by a provisional list is not in them.
      const in303 = (row: BookEntry) => row.vat && !row.vat.held303 ? row.vat : undefined;
      const total = (rows: readonly BookEntry[], quarter: number | null) => ({ quarter, baseMinor: sum(rows, row => in303(row)?.baseMinor), vatMinor: sum(rows, row => in303(row)?.quotaMinor),
        deductibleMinor: sum(rows, row => in303(row)?.deductibleMinor), irpfMinor: sum(rows, row => row.irpf?.minor), outside: rows.filter(row => row.outside).length });
      const yearRows = entries.filter(row => row.book === input.book && row.period.year === input.year);
      const totals = [...[1, 2, 3, 4].map(quarter => total(yearRows.filter(row => row.period.quarter === quarter), quarter)), total(yearRows, null)];
      const years = [...new Set([...entries, ...wanted].map(row => row.period.year))].sort();
      return { book: input.book, year: input.year, quarter: input.quarter, entries: own, totals, pending: postBooks(wanted, entries, deps.today()).length, years };
    },
    /**
     * The books against the calculations: 303 by document and period (filed quarters as filed), the IRPF of each year
     * (model 130's collection and model 100 as «IRPF» shows it). The guard's problems come first.
     */
    async reconcile() {
      const entries = store.all();
      const wanted = await lines();
      const check = checkBooks(entries, wanted);
      const periods = [...new Set([...entries, ...wanted].flatMap(row => !row.vat ? [] : [`${row.period.year}:${row.period.quarter}`,
        ...row.vat.form349 ? [`${row.vat.form349.period.year}:${row.vat.form349.period.quarter}`] : []]))]
        .map(key => key.split(":").map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      // Every quarter from the first to today's: a later quarter lists apart what a filed 303 did not hold, even with no
      // document of its own.
      const today = deps.today();
      const now = [Number(today.slice(0, 4)), Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1];
      for (let at = periods[0] ? [...periods[0]] : now; at[0] < now[0] || (at[0] === now[0] && at[1] <= now[1]); at = at[1] === 4 ? [at[0] + 1, 1] : [at[0], at[1] + 1]) {
        if (!periods.some(([year, quarter]) => year === at[0] && quarter === at[1])) periods.push([at[0], at[1]]);
      }
      periods.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const views = await Promise.all(periods.map(async ([year, quarter]) => ({ year, quarter, view: await deps.quarter(year, quarter) })));
      // Sales a filed 303 did not hold: shown in later quarters, the rectificativa of their own period.
      const apart = new Map<string, VatCalc["apart"][number][]>();
      for (const { view } of views) {
        for (const row of view.complementary ?? []) {
          const key = `${row.year}:${row.quarter}`;
          apart.set(key, [...apart.get(key) ?? [], { key: `${row.kind}:${row.id}`, baseMinor: row.baseMinor, vatMinor: row.vatMinor, deductibleMinor: "0" }]);
        }
      }
      const amended = new Map<string, Set<string>>();
      for (const filing of filings(deps.db)) {
        if (filing.model !== "303") continue;
        amended.set(`${filing.year}:${filing.quarter}`, new Set((filing.amendments ?? []).flatMap(item => item.documents)));
      }
      const vat: VatCalc[] = views.map(({ year, quarter, view }) => ({ period: { year, quarter },
        rows: view.rows.filter(row => row.form !== "349" && !row.late303).map(row => ({ key: `${row.kind}:${row.id}`, title: row.title, baseMinor: row.baseMinor,
          vatMinor: row.outputMinor, deductibleMinor: row.deductibleMinor })),
        changed: (view.afterFiling?.rows ?? []).map(row => ({ key: `${row.kind}:${row.id}`, baseMinor: row.baseMinor,
          vatMinor: row.kind === "sale" ? row.vatMinor : "0", deductibleMinor: row.kind === "purchase" ? row.vatMinor : "0" })),
        apart: apart.get(`${year}:${quarter}`) ?? [], amended: amended.get(`${year}:${quarter}`) ?? new Set() }));
      const form349: Form349Calc[] = views.map(({ year, quarter, view }) => ({ period: { year, quarter }, rows: view.form349.rows,
        rectifications: view.form349.rectifications ?? [], complementary: view.form349.complementary ?? [] }));
      const years = await deps.years();
      const target: IrpfCalc[] = years.map(row => ({ year: row.year, incomeMinor: row.incomeMinor, expensesMinor: row.expensesMinor, source: "130 / цель года" }));
      const annuals = await Promise.all(years.map(async row => ({ year: row.year, ...await deps.annual(row.year) })));
      const closed = new Set(annuals.filter(row => row.closed).map(row => row.year));
      const annual: IrpfCalc[] = annuals.map(row => ({ year: row.year, incomeMinor: row.incomeMinor, expensesMinor: row.expensesMinor, source: "модель 100" }));
      const differences = [...reconcileVat(entries, vat), ...reconcile349(entries, form349), ...reconcileIrpf(entries, target),
        ...reconcileIrpf(entries, annual, calc => closed.has(calc.year) ? "год закрыт — модель 100 держит цифры закрытия" : null)];
      return { ok: check.ok && differences.every(row => row.explained !== null), check, differences };
    },
    keyOf,
  };
}
export type BooksService = ReturnType<typeof createBooks>;
