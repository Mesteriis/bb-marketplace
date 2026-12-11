// «Книги» over the plugin's data (K2a, review 1): the lines the books count themselves from the source documents
// (sources.ts → core/books/build.ts), the entries posted (store.ts), the guard, and the reconciliation of the two
// independent counts — the books and the calculations (303, 349, the year's IRPF). Nothing is applied by itself: the owner
// posts; the calculations do not read the books in this slice.
import { buildBooks } from "../../../core/books/build.ts";
import { checkBooks } from "../../../core/books/check.ts";
import { documentAmount, documentName, keyOf, type BookEntry, type BookKind, type BookLine } from "../../../core/books/model.ts";
import { postBooks } from "../../../core/books/post.ts";
import { booksVerdict, incomeByDocument, irpfOfYear, reconcile349, reconcileIrpfQuarters, reconcileIrpfYears, reconcileVat, type CostMismatches, type Difference, type HeldCosts, type Form349Calc, type VatCalc } from "../../../core/books/reconcile.ts";
import type { VatQuarterView } from "../../../core/spain-tax/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { spainJournalTable } from "../spain-tax/schema.ts";
import { filings } from "../spain-tax/placed-sales.ts";
import type { IrpfStore } from "../irpf/store.ts";
import { readBookSources, type BookContext } from "./sources.ts";
import { openBooks } from "./store.ts";
import { booksWorkbook, type Taxpayer } from "./workbook.ts";

type YearFigures = { incomeMinor: string; expensesMinor: string };
/** The target's year with the cost rows it keeps from the calculation on purpose (filed 130, unconfirmed regime). */
type TargetYear = YearFigures & { held?: HeldCosts; mismatches?: CostMismatches };
export type BooksDeps = {
  db: ImportDatabase; today(): string;
  /** The «IRPF» store opened at the start (assets, rules, criteria): read, never opened again. */
  irpfStore: IrpfStore;
  /** The documents of «Налоги Испании» (spainTax.bookContext): the filings' lists and the documents, no sums. */
  context(): Promise<BookContext>;
  /** 303 and 349 of a quarter as «Налоги Испании» shows them. */
  quarter(year: number, quarter: number): Promise<VatQuarterView>;
  /** K2b, stage 2: the quarter as the calculation counts it without the books — the transition's former selection. */
  formerQuarter?(year: number, quarter: number): Promise<VatQuarterView>;
  /** The year's IRPF collection the target of model 130 counts (income, costs with depreciation), to today. */
  yearTotals(year: number, until?: string): Promise<TargetYear>;
  /** K2b, the transition: the year's IRPF as the calculation's own selection counted it before it read the books. */
  formerYearTotals?(year: number, until?: string): Promise<YearFigures & { income?: readonly { id: string; date: string; minor: string; description: string }[] }>;
  /** Model 100 of the year as «IRPF» shows it; `comparable` — it counts this year (in January it may still count the last
   *  one); `closedOn` — closed, the figures are those it was closed with. */
  annual(year: number): Promise<YearFigures & { comparable: boolean; closedOn: string | null }>;
  /** The owner as the books' header names it (the autónomo business of the registry); `null` — not one. */
  taxpayer(): Taxpayer | null;
};

export class BooksError extends Error {
  readonly code: "invalid";
  constructor(message: string) {
    super(message);
    this.code = "invalid";
  }
}

const quarterIndex = (period: { year: number; quarter: number }) => period.year * 4 + period.quarter - 1;
const quarterOfDay = (day: string) => ({ year: Number(day.slice(0, 4)), quarter: Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 });

export function createBooks(deps: BooksDeps) {
  const store = openBooks(deps.db);
  async function count() {
    const context = await deps.context();
    return { ...buildBooks(readBookSources(deps.db, deps.irpfStore, context, deps.today())), context };
  }
  const journal = (actor: string, action: string, detail: unknown) => deps.db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
    .run(actor, new Date().toISOString(), action, JSON.stringify(detail));

  async function check() {
    const { lines } = await count();
    const { entries, damaged } = store.read();
    return checkBooks(entries, lines, damaged);
  }

  return {
    count,
    async entries() {
      return store.read().entries;
    },
    /** K3a: the documents waiting for «Провести», with their period and day — the periods' «изменено после заморозки». */
    async pendingDocuments() {
      const { lines } = await count();
      const { entries, lastSeq } = store.read();
      return postBooks(lines, entries, deps.today(), lastSeq).map(entry => ({ document: entry.document, title: entry.title, period: entry.period, on: entry.operationOn,
        // K3b: told apart in the closing dialog — the document as the books name it, its counterparty and sum.
        name: documentName(entry), counterparty: entry.counterparty?.name ?? null, amount: documentAmount(entry) }));
    },
    async post(actor: Actor) {
      const { lines } = await count();
      return registryTransaction(deps.db, () => {
        const { entries, lastSeq } = store.read();
        const added = postBooks(lines, entries, deps.today(), lastSeq);
        if (!added.length) return { added: 0 };
        store.add(added, new Date().toISOString());
        // The journal keeps how many entries were added, never their sums or texts.
        journal(actor.id, "books.post", { added: added.length });
        return { added: added.length };
      });
    },
    check,
    async view(input: { book: BookKind; year: number; quarter: number | null }) {
      const { lines, running, criteria } = await count();
      const { entries, lastSeq } = store.read();
      // The IRPF columns: an entry's IRPF part of a year by devengo counts in the year and quarter of its devengo day — the year
      // the reconciliation compares — not in its IVA period (K2b, stage 3; review 4 of K2a, 1 and 3); by cash, as before.
      const irpfAt = (row: BookEntry) => row.irpf && criteria.get(Number(row.irpf.date.slice(0, 4))) === "accrual"
        ? { year: Number(row.irpf.date.slice(0, 4)), quarter: Math.floor((Number(row.irpf.date.slice(5, 7)) - 1) / 3) + 1 } : row.period;
      const ownIrpf = (row: BookEntry, quarter: number | null) => { const at = irpfAt(row); return at.year === input.year && (quarter === null || at.quarter === quarter); };
      const inPeriod = (row: { period: { year: number; quarter: number } }, quarter: number | null) => row.period.year === input.year && (quarter === null || row.period.quarter === quarter);
      const own = entries.filter(row => row.book === input.book && inPeriod(row, input.quarter))
        .sort((a, b) => a.operationOn.localeCompare(b.operationOn) || a.seq - b.seq);
      // The running quarter's depreciation: an estimate to today, never an entry.
      const estimates = input.book === "assets" ? running.filter(row => inPeriod(row, input.quarter))
        .map(row => ({ asset: row.asset.id, title: row.asset.title, period: row.period, minor: row.minor })) : [];
      const sum = (rows: readonly BookEntry[], field: (row: BookEntry) => string | undefined) => rows.reduce((total, row) => total + BigInt(field(row) ?? "0"), 0n).toString();
      // IVA totals are 303's: an entry held for 303 is not in them; an entry outside the Spanish books neither.
      const in303 = (row: BookEntry) => row.vat && !row.vat.held303 && !row.outside ? row.vat : undefined;
      const bookRows = entries.filter(row => row.book === input.book);
      const total = (rows: readonly BookEntry[], quarter: number | null) => {
        const irpfRows = bookRows.filter(row => ownIrpf(row, quarter));
        return { quarter, baseMinor: sum(rows, row => in303(row)?.baseMinor),
          vatMinor: sum(rows, row => in303(row)?.quotaMinor), deductibleMinor: sum(rows, row => in303(row)?.deductibleMinor),
          irpfMinor: sum(irpfRows, row => row.outside ? undefined : row.irpf?.minor) as string | null, withheldMinor: sum(irpfRows, row => row.irpf?.withheldMinor),
          amountMinor: sum(rows, row => row.amountMinor), outside: rows.filter(row => row.outside).length };
      };
      const yearRows = entries.filter(row => row.book === input.book && row.period.year === input.year);
      const totals = [...[1, 2, 3, 4].map(quarter => total(yearRows.filter(row => row.period.quarter === quarter), quarter)), total(yearRows, null)];
      const years = [...new Set([...entries, ...lines].map(row => row.period.year))].sort();
      return { book: input.book, year: input.year, quarter: input.quarter, entries: own, estimates, totals, irpfNote: null,
        pending: postBooks(lines, entries, deps.today(), lastSeq).length, years, today: deps.today() };
    },
    /**
     * The books against the calculations: 303 by document and period (filed quarters as filed), 349 by operator and key,
     * the IRPF of each year (the target's collection and model 100 where it counts that year). The guard comes first;
     * what waits for «Провести» is no difference — the books are counted from the documents, not from the entries.
     */
    async reconcile() {
      const { lines, running, criteria, context, countedOnce } = await count();
      // The invoice a hint row was counted from and its share of business use: what the calculation cut (finding 1 of the
      // review of small slice 7) — the comparison explains exactly that.
      const sharedExpenses = new Map(context.expenses.flatMap(row => row.vat?.businessPercent !== undefined
        ? [[`${row.projectId}\u0000${row.expenseId}`, { percent: row.vat.businessPercent, baseMinor: row.vat.baseMinor, vatMinor: row.vat.vatMinor }] as const] : []));
      const guard = await check();
      const today = deps.today();
      const vatLines = lines.filter(line => line.vat);
      const first = vatLines.flatMap(line => [line.period, ...line.vat?.form349 ? [line.vat.form349.period] : []])
        .reduce((min, period) => Math.min(min, quarterIndex(period)), quarterIndex(quarterOfDay(today)));
      const periods: [number, number][] = [];
      for (let at = first; at <= quarterIndex(quarterOfDay(today)); at++) periods.push([Math.floor(at / 4), at % 4 + 1]);
      const views = await Promise.all(periods.map(async ([year, quarter]) => ({ year, quarter, view: await deps.quarter(year, quarter) })));
      const apart = new Map<string, VatCalc["apart"][number][]>();
      for (const { view } of views) {
        for (const row of view.complementary ?? []) {
          const key = `${row.year}:${row.quarter}`;
          apart.set(key, [...apart.get(key) ?? [], { key: `${row.kind}:${row.id}`, baseMinor: row.baseMinor, vatMinor: row.vatMinor, deductibleMinor: "0" }]);
        }
      }
      const amendments = new Map<string, VatCalc["amendments"][number][]>();
      for (const filing of filings(deps.db)) {
        if (filing.model !== "303") continue;
        amendments.set(`${filing.year}:${filing.quarter}`, (filing.amendments ?? []).map(item => ({ documents: new Set(item.documents), quotaMinor: item.quotaMinor })));
      }
      const outsideKeys = new Set(lines.filter(line => line.outside).map(line => line.document));
      const calcsOf = (views: readonly { year: number; quarter: number; view: VatQuarterView }[]) => {
      const vat: VatCalc[] = views.map(({ year, quarter, view }) => ({ period: { year, quarter },
        // Documents in another currency without a rate are out of the Spanish books on both sides: listed, not compared.
        rows: view.rows.filter(row => row.form !== "349" && !row.late303 && row.treatment !== "foreign_currency" && !outsideKeys.has(`${row.kind}:${row.id}`))
          .map(row => {
            const share = row.basis === "invoice_hint" && row.expense ? sharedExpenses.get(`${row.expense.projectId}\u0000${row.expense.expenseId}`) : undefined;
            return { key: `${row.kind}:${row.id}`, title: row.title, hint: row.basis === "invoice_hint", baseMinor: row.baseMinor, vatMinor: row.outputMinor,
              deductibleMinor: row.deductibleMinor, ...share ? { share } : {} };
          }),
        changed: (view.afterFiling?.rows ?? []).map(row => ({ key: `${row.kind}:${row.id}`, baseMinor: row.baseMinor,
          vatMinor: row.kind === "sale" ? row.vatMinor : "0", deductibleMinor: row.kind === "purchase" ? row.vatMinor : "0" })),
        apart: apart.get(`${year}:${quarter}`) ?? [], amendments: amendments.get(`${year}:${quarter}`) ?? [] }));
      const form349: Form349Calc[] = views.map(({ year, quarter, view }) => ({ period: { year, quarter }, rows: view.form349.rows,
        rectifications: view.form349.rectifications ?? [], complementary: view.form349.complementary ?? [] }));
      return { vat, form349 };
      };
      const own = calcsOf(views);
      const differences = [...reconcileVat(lines, own.vat), ...reconcile349(lines, own.form349)];
      // K2b, stage 2: a quarter without a filed 303 reads the books — compared with itself it agrees by construction. The
      // independent count there is the calculation's own (the transition): its unexplained difference is the books'.
      const vatTransition: Difference[] = [];
      const read = views.filter(row => row.view.source === "books");
      if (deps.formerQuarter && read.length) {
        const where = new Set(read.map(row => `${row.year}:${row.quarter}`));
        const at = (period: { year: number; quarter: number }) => where.has(`${period.year}:${period.quarter}`);
        const former = calcsOf(await Promise.all(read.map(async row => ({ ...row, view: await deps.formerQuarter!(row.year, row.quarter) }))));
        vatTransition.push(...reconcileVat(lines.filter(line => at(line.period)), former.vat),
          ...reconcile349(lines.filter(line => line.vat?.form349 && at(line.vat.form349.period)), former.form349)
            .map(row => ({ ...row, title: `${row.title} · прежний расчёт` })));
      }
      // Every year from the first the books know (or the first quarter compared) to today's: a year where only the
      // calculation counts something is compared too.
      const bookYears = [...lines.flatMap(line => line.irpf ? [Number(line.irpf.date.slice(0, 4))] : []), ...running.map(row => row.period.year), Math.floor(first / 4)];
      const thisYear = Number(today.slice(0, 4));
      const years: number[] = [];
      for (let year = Math.min(thisYear, ...bookYears); year <= thisYear; year++) years.push(year);
      const estimates = running.map(row => ({ year: row.period.year, minor: row.minor }));
      // A year counted by devengo is not compared (review 3 of K2a, 1): it is named, and the books never say «Сходятся».
      const collected: Parameters<typeof reconcileIrpfYears>[0][number][] = [];
      const annuals: Parameters<typeof reconcileIrpfYears>[0][number][] = [];
      for (const year of years) {
        const book = irpfOfYear(lines, year, estimates, today);
        const live = await deps.yearTotals(year);
        collected.push({ year, book, calc: live, held: live.held ?? [], mismatches: live.mismatches ?? [] });
        const annual = await deps.annual(year);
        // Model 100 is compared only for a year it counts (in January it may still count the last one).
        // Model 100 keeps the same rows as the target (one count): the same explanation, closed or not.
        // An open year's model 100 counts the costs as they are now (small slice 7, item 3): a filed 130 keeps nothing apart
        // there, only the hint's IVA does (small slice 8, item 2). A closed year is compared with the target's count as before.
        const annualHeld = annual.closedOn ? live.held ?? [] : (live.held ?? []).filter(row => row.reason !== "filed130");
        if (annual.comparable) annuals.push({ year, book, calc: annual, closed: annual.closedOn ? { on: annual.closedOn, live } : null,
          held: annualHeld, mismatches: live.mismatches ?? [] });
      }
      const accrualYears: number[] = [];
      for (const [rows, source] of [[collected, "сбор года модели 130"], [annuals, "модель 100"]] as const) {
        const result = reconcileIrpfYears(rows, source, criteria);
        differences.push(...result.differences);
        accrualYears.push(...result.accrualYears);
      }
      // K2b: the calculation reads the books by cash; above they differ only by the cost rows it keeps on purpose (a filed 130
      // quarter, an unconfirmed IVA regime), named as explained. The transition compares the books with the calculation's
      // former selection — «старый = новый»: only an unexplained difference is listed, and it is a difference of the books too.
      const transition: Difference[] = [];
      if (deps.formerYearTotals) {
        // A differing document is already listed with the target: not again for the former selection.
        // Art. 7.4 RIRPF (old tails of the tax audit, move 3): the former selection counted a cash year's collection of an
        // invoice counted by devengo the year before; the books no longer do — that part of the difference is the rule's.
        const withoutOnce = <T extends { incomeMinor: string; income?: readonly { date: string; minor: string }[] }>(calc: T, year: number, end: string) => {
          const own = countedOnce.filter(item => item.date.startsWith(`${year}-`) && item.date <= end);
          if (!own.length) return calc;
          const left = [...own];
          const income = calc.income?.filter(item => {
            const at = left.findIndex(once => once.date === item.date && once.minor === item.minor);
            if (at < 0) return true;
            left.splice(at, 1);
            return false;
          });
          return { ...calc, incomeMinor: (BigInt(calc.incomeMinor) - own.reduce((sum, item) => sum + BigInt(item.minor), 0n)).toString(), ...income ? { income } : {} };
        };
        const former = await Promise.all(collected.map(async row => ({ ...row, mismatches: [],
          calc: withoutOnce(await deps.formerYearTotals!(row.year), row.year, `${row.year}-12-31`) })));
        transition.push(...reconcileIrpfYears(former, "прежний расчёт 130", criteria).differences.filter(row => row.explained === null));
        // By devengo a year that differs names its documents: the books' income of each sale against the calculation's row
        // of the invoice (K2b, stage 3).
        for (const row of former) {
          if (criteria.get(row.year) !== "accrual" || row.calc.incomeMinor === row.book.incomeMinor) continue;
          transition.push(...incomeByDocument(lines, row.calc.income ?? [], row.year, today));
        }
        // Model 130 is cumulative by quarter: each quarter closed before the year's cut is compared from 1 January to its end
        // too — an income the books put in another quarter of the same year changes that quarter's 130 (small slice 8, item 1).
        for (const row of former) {
          const cut = today < `${row.year}-12-31` ? today : `${row.year}-12-31`;
          const quarters = [];
          for (let quarter = 1; quarter <= 3; quarter++) {
            const end = `${row.year}-${String(quarter * 3).padStart(2, "0")}-${quarter === 1 ? "31" : "30"}`;
            if (end >= cut) break;
            const live = await deps.yearTotals(row.year, end);
            quarters.push({ quarter, held: live.held ?? [], calc: withoutOnce(await deps.formerYearTotals(row.year, end), row.year, end),
              book: irpfOfYear(lines, row.year, running.filter(item => item.period.year === row.year && item.period.quarter <= quarter)
                .map(item => ({ year: item.period.year, minor: item.minor })), end) });
          }
          if (quarters.length) transition.push(...reconcileIrpfQuarters({ year: row.year, source: "прежний расчёт 130", lines, today: cut,
            calcIncome: row.calc.income ?? [], quarters }).filter(item => item.explained === null));
        }
      }
      // In an open quarter the target reads the books themselves: there the former selection is the only independent count
      // (K2b, check 2). Its difference is a difference of the books — listed with them, never «Сходятся».
      transition.push(...vatTransition.filter(row => row.explained === null));
      differences.push(...transition);
      const outside = lines.filter(line => line.outside && line.foreign).map(line => ({ document: line.document, title: line.title, period: line.period,
        currency: line.foreign!.currency, minor: line.foreign!.minor }));
      const verdict = booksVerdict({ guardOk: guard.ok, differences, accrualYears });
      return { ok: verdict.ok, check: guard, differences, outside, accrual: verdict.accrual, transition };
    },
    async export(input: { year: number; book: Exclude<BookKind, "provisions"> | "provisions" }) {
      const taxpayer = deps.taxpayer();
      if (!taxpayer) throw new BooksError("В реестре не одно дело autónomo (или ни одного): шапка книги называет владельца — укажите одно дело с NIF в карточке.");
      return booksWorkbook(input.year, input.book, store.read().entries, taxpayer);
    },
    keyOf: (line: BookLine) => keyOf(line),
  };
}
export type BooksService = ReturnType<typeof createBooks>;
