// «IRPF» over the plugin's stores: the deductions of a year from the purchases «Налоги Испании» reads, the fixed assets,
// the annual estimate of model 100 and the owner's word on the year and on tax residence. The owner's word is written
// idempotently and journalled; nothing turns an expense into an asset but the owner's call.
import { AsyncLocalStorage } from "node:async_hooks";
import { spainJournalTable } from "../spain-tax/schema.ts";
import { noteGate, noteLine } from "../periods/dry.ts";
import { stateSources } from "../periods/state-sources.ts";
import { dayState } from "../../../core/periods/gate.ts";
import { thresholdClosed, unmovedFiling } from "../../../core/periods/state.ts";
import { criterionChangeNotes } from "../../../core/books/criterion-change.ts";
import { unconfirmedPaymentNotes } from "../../../core/books/unconfirmed-payments.ts";
import { excessIncomeNotes, todayLabel, yearEndLabel } from "../../../core/settlements/excess.ts";
import { clientExcess, convertedPayments } from "../settlements/receivables.ts";
import { convertedSale, exchangeDifferences, fxIncomeNote, fxIncomeRuleOn, missingRateNotes } from "../../../core/irpf/fx-income.ts";
import { retentionLineNote } from "../settlements/unaccounted.ts";
import { dataVersion } from "../data-version.ts";
import { yearTaxTarget, yearTotals, type AdvanceFacts, type IncomeRecognition, type TaxDeductions } from "../../../core/cashflow/tax.ts";
import type { CashflowInput } from "../../../core/cashflow/view.ts";
import { annualEstimate } from "../../../core/irpf/annual.ts";
import { depreciationOf, fixedAsset, type FixedAsset } from "../../../core/irpf/assets.ts";
import type { AnnualView, AssetInput, AssetPreview, DeductionsView, RulePreview, RulesView } from "../../../core/irpf/contract.ts";
import { irpfDeductions, taxDeductions } from "../../../core/irpf/deductions.ts";
import { irpfYearSettings, settingsFor, type IrpfYearDecisions, type IrpfYearSettings } from "../../../core/irpf/settings.ts";
import { checkEnd, checkRule, chooseRule, conflictOf, effectiveFrom, freezeClosed, frozenConflicts, lawRules, lowValueRuleInput, ruleIssues, ruleLabel, type LowValueRule,
  type LowValueRuleInput } from "../../../core/irpf/low-value.ts";
import { writeOffs } from "../../../core/irpf/assets.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { residenceFor, residenceInput, type TaxResidence } from "../../../core/spain-tax/residence.ts";
import { euro } from "../../../core/spain-tax/text.ts";
import { daysBetween } from "../../../core/subscriptions/dates.ts";
import { invoiceId } from "../../../core/spain-tax/invoices.ts";
import { archiveDeclarations, cashflowInput, taxRegime, type CashflowSourceDeps } from "../cashflow/source.ts";
import type { CompensationMark } from "../../../core/expenses/compensation.ts";
import type { ImportDatabase } from "../import.ts";
import { journalWrite } from "../periods/journal.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { registryTransaction } from "../registry/migration.ts";
import { writeCounted } from "../periods/counted-write.ts";
import type { SpainTax } from "../spain-tax/service.ts";
import type { SpainTaxStore } from "../spain-tax/store.ts";
import type { IrpfStore } from "./store.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { closedYearRows, closedYearRules, type ClosedYear, type ClosedYears } from "./closed-years.ts";
import { taxJournalDetail } from "../registry/journal-privacy.ts";
import { filed130Quarters, openFiledPeriods } from "../spain-tax/filed-periods.ts";
import { buildBooks } from "../../../core/books/build.ts";
import { booksIrpf, type BooksIrpf } from "../../../core/books/irpf.ts";
import { withholdingShare } from "../../../core/irpf/withholding-share.ts";
import type { BookLine } from "../../../core/books/model.ts";
import { readBookSources } from "../books/sources.ts";
import { applyFiledDeductions } from "../../../core/irpf/filed-period.ts";
import { filingFor, type FamilyStatus, type FamilyStatusReader, type FilingKind } from "../../../core/irpf/family.ts";

/** The note of a year the tax target does not cover: its figures are empty, not counted (the radar reads it so). */
export const noTargetNote = (year: number) => `Нет данных ${year} года для налоговой цели.`;

/** K3c-7 review: the assets a preview reads with their write-offs taken off (never stored). */
const releasedAssets = new AsyncLocalStorage<ReadonlySet<string>>();

export class IrpfError extends Error {
  readonly code: "not_found" | "invalid" | "conflict";

  constructor(code: IrpfError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type IrpfDeps = {
  db: ImportDatabase; store: IrpfStore; today(): string; newId(): string;
  /** Ledger's time zone: the day of a moment it shows (the snapshot's day of the move). */
  timeZone?: string;
  /** Tax residence lives with «Налоги Испании» (slice A laid the table). */
  residence: SpainTaxStore["residence"];
  spainTax: Pick<SpainTax, "purchases" | "bookContext">;
  /** ЭКОС of a year in euros from the payslips («Россия и резидентство»); `null` — none. */
  foreignWork?(actor: Actor, year: number): Promise<{ incomeMinor: string; taxMinor: string; source: string; complete: boolean } | null>;
  /** The compensation marks as «Расходы и компенсации» shows them, read once: a lookup by expense. */
  compensations(): (key: { projectId: string; expenseId: string }) => CompensationMark;
  cashflow: CashflowSourceDeps;
  /** The family questionnaire (F2); without it model 100 is individual only. */
  family?: FamilyStatusReader & { save(author: string, value: FamilyStatus): boolean };
  /** What closed years were counted from; without it a closed year is counted from today's data (the old way). */
  closedYears?: ClosedYears;
  /** The plugin's log: the raw text of a failure the owner reads in plain words. */
  log?(text: string): void;
};

const dayText = (date: string) => date.split("-").reverse().join(".");

export function createIrpf(deps: IrpfDeps) {
  const { db, store } = deps;

  /** The law's escaso valor version and the owner's. */
  const rules = (): LowValueRule[] => [...lawRules, ...store.rules.all()]
    .sort((a, b) => effectiveFrom(a).localeCompare(effectiveFrom(b)) || a.from.localeCompare(b.from) || a.id.localeCompare(b.id));
  /** The last day of the closed periods: filed 130 and 100 of the AEAT archive, years the owner closed. */
  /** K3d-3: what closes a period besides the closed years — the filed 130's quarters (their rows) and a filed 100. */
  const filedArchive = () => ({ filings: filed130Quarters(db).map(row => ({ model: "130", year: row.year, quarter: row.quarter })),
    archive: archiveDeclarations(db) });
  const closed = () => thresholdClosed({ ...filedArchive(), closedYears: closedYearRows(db) });
  /** Spec §7.3: a write dated in a quarter whose 130 is in the archive without its rows is refused, the failure named. */
  const refuseUnmoved = (day: string) => {
    const text = unmovedFiling(filedArchive(), day);
    if (text) throw new IrpfError("invalid", text);
  };

  /** The first day an owner's version may start without closed periods: the start of the activity, or this year. */
  const floor = () => taxRegime(db, deps.today()).startsOn ?? `${deps.today().slice(0, 4)}-01-01`;

  /** The assets as reads count them: those of closed periods by their frozen decision (in memory — reads write nothing).
   * K3c-7 review: a preview of «Снять остатки закрытия года» reads them with those write-offs taken off. */
  const assetsForReading = () => {
    const off = releasedAssets.getStore();
    const assets = store.assets.all().map(asset => {
      if (!off?.has(asset.id)) return asset;
      const { writeOff: _frozen, ...open } = asset;
      return open;
    });
    return freezeClosed(assets, rules(), closed(), deps.today());
  };
  /**
   * K3c-7 review: the write-offs of a reopened year no closing keeps any more — left by a build before K3c-7 (its reopening
   * kept them). Never taken off by itself: the guard names them, the owner's action takes them off.
   */
  const leftoversOf = (year: number) => {
    const through = closed();
    return settingsFor(store.years.all(), year).closed ? [] : store.assets.all()
      .filter(asset => asset.writeOff && asset.inServiceOn.startsWith(`${year}-`) && (!through || asset.inServiceOn > through))
      .sort((a, b) => a.inServiceOn.localeCompare(b.inServiceOn) || a.title.localeCompare(b.title));
  };

  /** A writer's transaction that also enters its freezes in the period journal (K3b): the same transaction, the actor, now. */
  const journalled = <T>(actor: string, run: () => T, reason: string | null = null): T => registryTransaction(db,
    () => journalWrite(db, { actor, at: new Date().toISOString(), reason }, run));

  type FiledRows = { year: number; quarter: number; at: string; value: DeductionsView["rows"]; income: Awaited<ReturnType<typeof incomeOf>> }[];
  /**
   * Every 130 of the AEAT archive not fixed yet: its quarter's deduction rows and income as Ledger counts them now (a closing
   * event: the declaration added, or the first start with this version). Reading only.
   */
  async function prepareFiled(): Promise<FiledRows> {
    const filed = archiveDeclarations(db).filter(row => row.model === "130" && row.quarter !== null && !filedPeriods.get("130", row.year, row.quarter));
    if (!filed.length) return [];
    const at = new Date().toISOString();
    const views = new Map<number, DeductionsView>();
    for (const year of new Set(filed.map(row => row.year))) views.set(year, (await liveDeductionsOf(year)).view);
    // K3b, discrepancy 9: the quarter's income fixed with its rows, as the target counts it now.
    const incomes = new Map<string, Awaited<ReturnType<typeof incomeOf>>>();
    for (const row of filed) incomes.set(`${row.year}:${row.quarter}`, await incomeOf(row.year, row.quarter!));
    return filed.map(row => ({ year: row.year, quarter: row.quarter!, at, value: views.get(row.year)!.rows.filter(item => item.quarter === row.quarter),
      income: incomes.get(`${row.year}:${row.quarter}`)! }));
  }
  /** Writes prepared rows, once each; inside the caller's transaction. How many were written. */
  function commitFiled(rows: FiledRows, reason: "declaration" | "migration") {
    return journalWrite(db, { actor: "ledger", at: new Date().toISOString(), reason: reason === "migration" ? "migration" : null },
      () => rows.filter(row => filedPeriods.add({ model: "130", year: row.year, quarter: row.quarter, at: row.at, reason, value: row.value, income: row.income,
        incomeReason: reason === "migration" ? "migration" : "declaration", incomeAt: row.at })).length);
  }

  /** Writes the frozen decision into the assets of the closed periods; inside the caller's transaction. */
  function freezeNow(actor: string): string[] {
    const assets = store.assets.all();
    const through = closed();
    const conflicts = frozenConflicts(assets, rules(), through);
    const frozen = freezeClosed(assets, rules(), through, deps.today());
    const changed = frozen.filter((row, index) => row !== assets[index]);
    for (const asset of changed) store.assets.save(asset);
    if (changed.length) store.record(actor, "irpf.freezeWriteOffs", { assets: changed.map(row => row.id), closedThrough: through,
      conflicts: conflicts.map(row => row.id) });
    return conflicts.map(row => `«${row.title}» (${row.inServiceOn.split("-").reverse().join(".")}): конфликт версий порога — зафиксировано по таблице.`);
  }

  /** The days of the Ledger expenses assets come from. */
  async function expenseDates(sources: readonly ({ projectId: string; expenseId: string } | null | undefined)[]) {
    const wanted = sources.filter((source): source is { projectId: string; expenseId: string } => Boolean(source));
    if (!wanted.length) return [];
    const { expenses } = await deps.spainTax.purchases();
    return wanted.flatMap(source => expenses.filter(row => invoiceId(row) === invoiceId(source)).map(row => row.date));
  }

  function refuseClosedExpense(date: string) {
    refuseUnmoved(date);
    const through = closed();
    if (through && date <= through) {
      throw new IrpfError("invalid", `Расход от ${date.split("-").reverse().join(".")} относится к закрытому периоду (по ${through.split("-").reverse().join(".")}): перевести его в основное средство или вернуть из него нельзя — вычеты закрытого периода не меняются.`);
    }
  }

  /** An asset in a closed period is never added, changed or removed. */
  function refuseClosed(date: string) {
    refuseUnmoved(date);
    const through = closed();
    if (through && date <= through) {
      throw new IrpfError("invalid", `Период по ${through.split("-").reverse().join(".")} закрыт (поданы декларации или год закрыт): средство с датой ${date.split("-").reverse().join(".")} не добавить и не изменить — вычеты закрытого периода не меняются.`);
    }
  }

  /** Compensation marks of the expenses that have one. */
  function compensationsOf(expenses: readonly { projectId: string; expenseId: string }[]) {
    // Read once per request, and only when there is an expense to look up.
    if (!expenses.length) return new Map<string, CompensationMark>();
    const markOf = deps.compensations();
    return new Map(expenses.flatMap(row => {
      const mark = markOf(row);
      return mark.state === "none" ? [] : [[invoiceId(row), mark] as const];
    }));
  }

  const filedPeriods = openFiledPeriods(db);
  /** The year's deductions; the quarters whose 130 is filed keep the rows they were filed with (what changed is listed apart). */
  async function deductionsOf(year: number, cash?: CashflowInput):
    Promise<{ view: DeductionsView; titles: ReadonlyMap<string, string>; activityFrom: string | null; liveView?: DeductionsView }> {
    // A closed year keeps the deductions it was closed with (later expenses, compensations and decisions do not reach it).
    const closedYear = frozenOf(year);
    if (closedYear?.deductions) {
      const live = await deps.spainTax.purchases(cash);
      const frozen = closedYear.deductions as DeductionsView;
      return { view: { ...frozen, issues: [`Год ${year} закрыт: вычеты зафиксированы ${dayText(closedYear.at.slice(0, 10))}${closedYear.reason === "migration"
        ? " при обновлении Ledger по данным на ту дату" : " при закрытии"} — позднейшие записи их не меняют.`, ...frozen.issues] },
        titles: live.accountTitles, activityFrom: live.activityFrom };
    }
    const live = await liveDeductionsOf(year, cash);
    const filed = filedPeriods.all("130").filter(row => row.year === year)
      .map(row => ({ quarter: row.quarter, rows: row.value as DeductionsView["rows"], reason: row.reason, at: row.at }));
    return { ...live, view: applyFiledDeductions(live.view, filed), liveView: live.view };
  }

  async function liveDeductionsOf(year: number, cash?: CashflowInput):
    Promise<{ view: DeductionsView; titles: ReadonlyMap<string, string>; activityFrom: string | null }> {
    const purchases = await deps.spainTax.purchases(cash);
    // IRPF takes the euros a debit paid for an invoice in another currency, not the owner's 303 rate, until the accountant
    // answers which one it is (old tails of the tax audit, review 1 of move 1; accountant's question № 5).
    const view = irpfDeductions({ year, expenses: purchases.expenses.map(({ fx: _rate, ...row }) => row), debits: purchases.debits, outside: purchases.outside,
      decisions: purchases.decisions, invoices: purchases.invoices, assets: assetsForReading(), activityFrom: purchases.activityFrom,
      compensations: compensationsOf(purchases.expenses), rules: rules(), earlierRuleYears: earlierRuleYears(),
      // Tax audit item 3: by cash an expense is a cost of its linked debit's day, as the books count it.
      criteria: new Map(store.years.all().flatMap(row => row.incomeCriterion ? [[row.year, row.incomeCriterion] as const] : [])) });
    return { view, titles: purchases.accountTitles, activityFrom: purchases.activityFrom };
  }

  type Extras = { deductions: TaxDeductions; advanceRates: ReadonlyMap<number, 19 | 20>; incomeRecognition: IncomeRecognition;
    filedIncome: NonNullable<Parameters<typeof yearTaxTarget>[0]["filedIncome"]>;
    advanceFacts: ReadonlyMap<number, AdvanceFacts>; books: BooksIrpf;
    /** The year's deductions as they are now, no filed 130 quarter frozen: what model 100 counts (small slice 7, item 3). */
    annualDeductions: TaxDeductions };
  // Counted again only when the data changed (any write on the plugin's database) or the day turned, as the context of
  // «Налоги Испании»: «Обзор» opened again reuses it.
  const version = () => dataVersion(db);
  let cached: { version: string; today: string; value: Extras } | undefined;

  /** What the tax target subtracts (this year and the one before, for its carry-over) and the owner's advance rates. */
  async function targetExtras(cash: CashflowInput): Promise<Extras> {
    // K3c-7 review: a preview with write-offs taken off counts apart and never fills the cache.
    if (releasedAssets.getStore()) return countExtras(cash);
    if (cached && cached.version === version() && cached.today === cash.today) return cached.value;
    const value = await countExtras(cash);
    cached = { version: version(), today: cash.today, value };
    return value;
  }

  const signedEuro = (minor: string) => {
    const value = BigInt(minor);
    const digits = (value < 0n ? -value : value).toString().padStart(3, "0");
    return `${value < 0n ? "−" : ""}${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)} €`;
  };
  const day = (date: string) => date.split("-").reverse().join(".");
  /** A correction of a later year counted, by devengo, in the year of the invoice: the accountant decides, Ledger says so. */
  const correctionYearNote = (sale: { number: string; date: string; minor: string }, invoiceOn: string, countedOn: string) =>
    `Исправление счёта ${sale.number} от ${day(sale.date)} (счёт от ${day(invoiceOn)}) при начислении отнесено к ${countedOn.slice(0, 4)} году `
    + `(${signedEuro(sale.minor)}): к году счёта или к году исправления — вопрос бухгалтеру (исправление ошибки — к году операции, скидка, данная `
    + "позже, — к году, когда дана). Ledger не выбирает и считает как раньше.";

  /** The years' criteria of imputation and, for devengo, the invoices to clients in EUR by the date of the operation (their base). */
  async function recognitionOf(cash: CashflowInput): Promise<IncomeRecognition> {
    const criteria = new Map(store.years.all().flatMap(row => row.incomeCriterion ? [[row.year, row.incomeCriterion] as const] : []));
    // The rule of income in another currency, said in each year that has some: its payments, and by devengo its invoices.
    const payments = convertedPayments(db);
    const fxNotesOf = (days: readonly string[]) => {
      const sorted = [...days].sort();
      return [...new Set(sorted.map(day => Number(day.slice(0, 4))))].flatMap(year => {
        const rule = fxIncomeRuleOn(sorted.find(day => Number(day.slice(0, 4)) === year)!);
        return rule ? [{ year, text: fxIncomeNote(rule, criteria.get(year) ?? "cash") }] : [];
      });
    };
    if (![...criteria.values()].includes("accrual")) {
      const fxNotes = fxNotesOf(payments.map(row => row.date));
      return { criteria, accrual: [], ...fxNotes.length ? { fxNotes } : {} };
    }
    const { sales, natural } = await deps.spainTax.purchases(cash);
    // Small slice 5, item 4: by devengo a sale is income of the year of the operation and of no other (art. 14.1.b LIRPF →
    // art. 11.1 LIS) — its own date, every document once, never the period 303 places a late one in (a December invoice
    // imported after IV was filed went to 303 I and so into two years). A rectifying invoice of a later year: which year it
    // belongs to is the accountant's question — counted as before (where 303 places it), and said.
    const placed = new Map(sales.filter(row => !row.id.endsWith(":349")).map(row => [row.id, row]));
    const accrual: IncomeRecognition["accrual"][number][] = [];
    const notes: { year: number; text: string }[] = [];
    for (const { sale, origin } of natural) {
      // Another currency: outside the EU at the owner's rate of its day (fx income, slice 3), otherwise not counted.
      const euro = sale.currency === "EUR" ? sale.minor : convertedSale(sale);
      if (euro === null) continue;
      // A correction where its 303 row stands (one row: 349's apart never counts again); one a provisional 303 holds — placed
      // nowhere yet — at its own date, never lost.
      const row = origin ? placed.get(sale.id) ?? sale : sale;
      accrual.push({ id: row.id, date: row.date, minor: sale.currency === "EUR" ? row.minor : euro, description: `Счёт № ${row.number}${row.client ? ` · ${row.client.name}` : ""}` });
      if (origin && origin.date.slice(0, 4) !== sale.date.slice(0, 4)) notes.push({ year: Number(row.date.slice(0, 4)), text: correctionYearNote(sale, origin.date, row.date) });
    }
    // «Курсовая разница»: above zero income, below zero a cost — as the books post it (review 1, finding 1).
    const differences = exchangeDifferences(natural.map(row => row.sale), payments);
    accrual.push(...differences.filter(row => !row.minor.startsWith("-")));
    const costs = differences.filter(row => row.minor.startsWith("-")).map(row => ({ ...row, minor: row.minor.slice(1) }));
    const fxNotes = fxNotesOf([...payments.map(row => row.date), ...natural.flatMap(row => convertedSale(row.sale) !== null ? [row.sale.date] : [])]);
    fxNotes.push(...missingRateNotes(natural, year => criteria.get(year) === "accrual"));
    return { criteria, accrual, notes, ...costs.length ? { costs } : {}, ...fxNotes.length ? { fxNotes } : {} };
  }

  /**
   * K2b: the IRPF of the record books by cash — the lines K2a posts, derived the same way (posted or not); a closed year and
   * a filed 130 quarter keep what was fixed.
   */
  async function booksOf(today: string): Promise<{ books: BooksIrpf; lines: readonly BookLine[] }> {
    // K3c-7 review: a preview of «Снять остатки закрытия года» reads the books' assets with those write-offs taken off too.
    const off = releasedAssets.getStore();
    const reading = off ? { ...store, assets: { ...store.assets, all: () => store.assets.all().map(asset => {
      if (!off.has(asset.id)) return asset;
      const { writeOff: _frozen, ...open } = asset;
      return open;
    }) } } : store;
    const sources = readBookSources(db, reading, await deps.spainTax.bookContext(), today);
    const { lines, running } = buildBooks(sources);
    const closedYears = new Set(store.years.all().flatMap(row => frozenOf(row.year) ? [row.year] : []));
    return { lines, books: booksIrpf({ lines, running, today, criteria: sources.criteria, closedYears,
      criterionNotes: [...criterionChangeNotes(sources), ...unconfirmedPaymentNotes(sources, lines)],
      // K3d-5: «130 подана» — the one function of IRPF and «Периоды» (filed130Quarters).
      filed130: new Set(filed130Quarters(db).map(row => `${row.year}:${row.quarter}`)) }) };
  }

  /** The tax target of 130 of a year as «IRPF» counts it (the year's end, or today within it). */
  async function targetOf(year: number) {
    const cash = await input();
    const yearEnd = `${year}-12-31`;
    const today = cash.today < yearEnd ? cash.today : yearEnd;
    const extras = await targetExtras({ ...cash, today });
    return yearTaxTarget({ today, operations: cash.operations, subscriptions: new Map(cash.subscriptions.map(row => [row.id, row])),
      archivePayments: cash.archivePayments, archiveDeclarations: cash.archiveDeclarations, regime: cash.regime, ...extras });
  }

  /** K3b: a quarter's income as the target counts it today — every row of the quarter's days, with its document. */
  async function incomeOf(year: number, quarter: number) {
    const cash = await input();
    const yearEnd = `${year}-12-31`;
    const today = cash.today < yearEnd ? cash.today : yearEnd;
    const extras = await targetExtras({ ...cash, today });
    const from = `${year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`;
    const through = `${year}-${String(quarter * 3).padStart(2, "0")}-31`;
    return yearTotals({ today, operations: cash.operations, subscriptions: new Map(cash.subscriptions.map(row => [row.id, row])),
      archivePayments: cash.archivePayments, archiveDeclarations: cash.archiveDeclarations, regime: cash.regime, ...extras }, year).income
      .filter(row => row.date >= from && row.date <= through);
  }

  /**
   * Model 130 facts of each year as the owner entered them (casillas 06 and 13) and the share of income with a withholding
   * (art. 109.1 RIRPF) — from the issued book of the year before, the owner's figure without it.
   */
  function advanceFactsOf(lines: readonly BookLine[], startsOn: string | null, year: number): Map<number, AdvanceFacts> {
    const rows = store.years.all();
    const shares = store.shares.all();
    const years = new Set([...rows.map(row => row.year), year - 1, year]);
    return new Map([...years].map(own => {
      const row = rows.find(item => item.year === own);
      const share = withholdingShare(lines, own, startsOn, shares.get(own));
      return [own, { ...row?.withholdingQuartersMinor ? { withholdingQuartersMinor: row.withholdingQuartersMinor } : {},
        ...row?.previousNet ? { previousNet: row.previousNet } : {}, ...share ? { withholdingShare: share } : {} }] as const;
    }));
  }

  async function countExtras(cash: CashflowInput): Promise<Extras> {
    const year = Number(cash.today.slice(0, 4));
    const views = await Promise.all([year - 1, year].map(async item => (await deductionsOf(item, cash))));
    // K2b, check 2: the live rows (before a filed 130 or a closing froze them) — what the books' lines are checked against.
    const liveViews = await Promise.all(views.map(async (item, at) => item.liveView ? item.liveView
      : (await liveDeductionsOf(year - 1 + at, cash)).view));
    const titles = views[1].titles;
    const { books, lines } = await booksOf(cash.today);
    const rates = new Map(store.years.all().flatMap(row => row.advanceRatePercent ? [[row.year, row.advanceRatePercent] as const] : []));
    const titleOf = (account: string | null) => account ? titles.get(account) ?? account : "Счёт поставщика";
    // RIRPF 110.1.a: an open quarter's 130 counts the filed quarters' costs as they are now; a closed year keeps its own.
    // K3d-5: the target of 130 takes «подано» from the same function as «Периоды» (filed130Quarters).
    const filed130 = new Set(filed130Quarters(db).filter(row => !frozenOf(row.year)).map(row => `${row.year}:${row.quarter}`));
    const filed = (date: string) => filed130.has(`${Number(date.slice(0, 4))}:${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`);
    return { deductions: taxDeductions(views.map(item => item.view), assetsForReading(), titleOf, views[1].activityFrom, rules(), liveViews, filed),
      annualDeductions: taxDeductions(liveViews, assetsForReading(), titleOf, views[1].activityFrom, rules(), liveViews),
      advanceRates: rates, incomeRecognition: await recognitionOf(cash), books,
      // K3b: the filed 130 quarters' income as filed (a closed year counts from its own snapshot).
      filedIncome: new Map(filedPeriods.all("130").filter(row => row.income && !frozenOf(row.year)).map(row => [`${row.year}:${row.quarter}`,
        // The day of the snapshot in Ledger's time zone, as every day of Ledger (K3 tails): never the UTC one.
        { rows: row.income!, reason: row.incomeReason ?? "declaration", at: civilDay(new Date(row.incomeAt ?? row.at), deps.timeZone ?? "Europe/Madrid") }] as const)),
      // Model 130 casillas 06 and 13 as the owner entered them.
      advanceFacts: advanceFactsOf(lines, cash.regime.startsOn, year) };
  }

  /** The asset an input describes: from a Ledger expense its cost is the expense's IRPF amount. */
  /** An expense deducted already that a manual asset most likely is: the sum within 1 %, the day within 10 days. */
  async function twinExpense(asset: FixedAsset) {
    const { view } = await deductionsOf(Number(asset.inServiceOn.slice(0, 4)));
    const cost = BigInt(asset.costMinor);
    const found = view.rows.find(row => row.irpfMinor !== null && row.assetId === null && BigInt(row.irpfMinor) > 0n
      && (BigInt(row.irpfMinor) - cost) * 100n <= cost && (cost - BigInt(row.irpfMinor)) * 100n <= cost
      && Math.abs(daysBetween(row.date, asset.inServiceOn)) <= 10);
    return found ? `Похоже, уже учтён расходом «${found.title}» от ${found.date.split("-").reverse().join(".")} на ${euro(found.irpfMinor!)} — привяжите его кнопкой «Амортизировать» у расхода, иначе вычет будет двойным.` : null;
  }

  async function assetOf(input: AssetInput): Promise<{ asset: FixedAsset; expenseMinor: bigint; expenseYear: number | null; warning: string | null }> {
    const existing = store.assets.all();
    if (input.source) {
      const source = input.source;
      const year = await findExpenseYear(source);
      const { view } = await deductionsOf(year);
      const row = view.rows.find(item => item.expense && invoiceId(item.expense) === invoiceId(source));
      if (!row) throw new IrpfError("not_found", "Расход не найден среди вычетов IRPF года.");
      if (row.irpfMinor === null || BigInt(row.irpfMinor) <= 0n) throw new IrpfError("invalid", "У расхода нет суммы IRPF в EUR: сначала свяжите его со списанием в EUR.");
      // An indivisible asset is never partly afecto (art. 29.2 LIRPF): the cost before the owner's share of business use.
      const cost = row.wholeMinor ?? row.irpfMinor;
      const own = existing.find(item => item.source && invoiceId(item.source) === invoiceId(source));
      const id = input.id ?? own?.id ?? `expense:${source.projectId}:${source.expenseId}`;
      const asset = parse({ id, title: input.title, group: input.group, inServiceOn: input.inServiceOn, costMinor: cost, isNew: input.isNew,
        ...input.intangible ? { intangible: true } : {}, source, review: "needs_review" });
      return { asset, expenseMinor: BigInt(cost), expenseYear: year, warning: null };
    }
    if (!input.costMinor) throw new IrpfError("invalid", "Укажите стоимость без IVA, вычтенного в 303.");
    // The same manual asset again (name, day, cost) is the one stored: a repeated request makes no second one.
    const same = existing.find(item => !item.source && item.title === input.title.trim() && item.inServiceOn === input.inServiceOn
      && item.costMinor === input.costMinor);
    const asset = parse({ id: input.id ?? same?.id ?? deps.newId(), title: input.title, group: input.group, inServiceOn: input.inServiceOn, costMinor: input.costMinor,
      isNew: input.isNew, ...input.intangible ? { intangible: true } : {}, source: null, review: "needs_review" });
    return { asset, expenseMinor: 0n, expenseYear: null, warning: await twinExpense(asset) };
  }

  /** Only the owner's versions are written; the law's lives in the code. */
  function ownerRule(value: LowValueRuleInput) {
    const parsed = lowValueRuleInput.safeParse(value);
    if (!parsed.success) throw new IrpfError("invalid", ruleIssues(parsed.error));
    if (parsed.data.setBy !== "owner") throw new IrpfError("invalid", "Версия закона задаётся в коде: добавьте свою (setBy: owner).");
    if (parsed.data.appliedFrom && parsed.data.appliedFrom < parsed.data.from) throw new IrpfError("invalid", "«Применить с даты» не раньше даты версии.");
    return parsed.data;
  }

  function parse(value: FixedAsset) {
    const parsed = fixedAsset.safeParse(value);
    if (!parsed.success) throw new IrpfError("invalid", parsed.error.issues.map(issue => issue.message).join(" "));
    return parsed.data;
  }

  async function findExpenseYear(source: { projectId: string; expenseId: string }) {
    const purchases = await deps.spainTax.purchases();
    const expense = purchases.expenses.find(row => invoiceId(row) === invoiceId(source));
    if (!expense) throw new IrpfError("not_found", "Расход не найден.");
    return Number(expense.date.slice(0, 4));
  }

  const input = () => cashflowInput(deps.cashflow);

  /** A year is closed by the owner («год закрыт») or by its model 100 filed in the AEAT archive. */
  // K3d-2: the row the owner's closing or a filed model 100 writes — the same function «Периоды» read.
  const locked = (year: number) => closedYearRows(db).some(row => row.year === year);
  /** What a closed year was counted from; `null` — open (or no record kept). */
  const frozenOf = (year: number) => locked(year) ? deps.closedYears?.get(year) ?? null : null;
  /** Years closed with an earlier version: counted by the rules they were closed with, never by a later one. */
  const earlierRuleYears = () => new Set(store.years.all().flatMap(row => {
    const fixed = row.closed ? deps.closedYears?.get(row.year) : null;
    return fixed && !fixed.rules ? [row.year] : [];
  }));
  const closedNote = (fixed: ClosedYear) => fixed.reason === "migration"
    ? `Год ${fixed.year} закрыт до обновления Ledger: оценка зафиксирована при обновлении ${dayText((fixed.viewAt ?? fixed.at).slice(0, 10))} по данным на ту дату, а не при закрытии — сверьте с поданной декларацией. Правки анкеты и данных её не меняют. Исправить — «Открыть год заново».`
    : `Год ${fixed.year} закрыт ${dayText(fixed.at.slice(0, 10))}: расчёт зафиксирован ${fixed.viewAt && fixed.viewAt.slice(0, 10) !== fixed.at.slice(0, 10)
      ? `${dayText(fixed.viewAt.slice(0, 10))} по данным на ту дату` : "при закрытии"} — правки анкеты и данных его не меняют. Исправить — «Открыть год заново».`;

  /** Writes what the year is counted from now, inside the caller's transaction; the estimate itself is added after. */
  /** The filed 130 of a year without an income snapshot (filed before them; a closed year's move skips it). */
  const unfixedIncome = (year: number) => filedPeriods.all("130").filter(row => row.year === year && !row.income);

  function fixInputs(year: number, reason: ClosedYear["reason"]) {
    if (!deps.closedYears || deps.closedYears.get(year)) return false;
    const { stored: _, ...settings } = settingsFor(store.years.all(), year);
    // Closed before the update (the start-up's migration): counted by the rules it was closed with.
    deps.closedYears.save({ year, at: new Date().toISOString(), reason, view: null, ...reason === "migration" ? {} : { rules: closedYearRules },
      inputs: { family: deps.family?.familyStatus() ?? null, settings, residence: deps.residence.all().find(row => row.year === year) ?? null } });
    return true;
  }

  /** The estimate of a year just closed, counted from its fixed inputs and written beside them. */
  async function fixView(actor: Actor, year: number) {
    const fixed = deps.closedYears?.get(year);
    if (!fixed || fixed.view !== null) return;
    // The deductions first (as they are now), then the estimate counted from them and the fixed inputs.
    const deductions = (await deductionsOf(year)).view;
    const view = await count(actor, year, undefined, false);
    registryTransaction(db, () => {
      const current = deps.closedYears!.get(year);
      // Counted now, possibly later than the inputs were fixed (a start cut off in between): the note names this moment.
      if (current && current.at === fixed.at && current.view === null) deps.closedYears!.save({ ...current, view, deductions, viewAt: new Date().toISOString() });
    });
  }

  /**
   * K3c-7 (spec §6.6): what reopening a year takes off besides its snapshot — the assets' write-offs only the year's close
   * froze (their day after what the filed 130, a filed 100 and the other closed years keep), and the threshold's dates after
   * that (they follow the closed date). What a filing holds stays.
   */
  function reopenRelease(year: number) {
    const through = thresholdClosed({ ...filedArchive(), closedYears: closedYearRows(db).filter(row => row.year !== year) });
    const assets = store.assets.all().filter(asset => asset.writeOff && (!through || asset.inServiceOn > through));
    const day = (date: string) => date.split("-").reverse().join(".");
    const named = assets.map(asset => `списание средства «${asset.title}» от ${day(asset.inServiceOn)}`);
    const datesOpen = through === null || through < `${year}-12-31`;
    return {
      through, assets,
      preview: [...named.length ? [`${named.join(", ")} — ${named.length > 1 ? "их даты" : "его дату"} поданная 130 не держит`] : [],
        ...datesOpen ? [through ? `даты правил порога после ${day(through)} открываются` : "даты правил порога открываются"] : []].join("; "),
      reason: `Снято переоткрытием: снимок года${named.length ? `; ${named.join("; ")}` : ""}${datesOpen
        ? `; даты правил порога после ${through ? `${day(through)} открыты (до них держат поданные 130)` : "начала деятельности открыты"}` : ""}.`,
    };
  }

  function refuseReopen(year: number) {
    if (archiveDeclarations(db).some(row => row.model === "100" && row.year === year)) {
      throw new IrpfError("invalid", `Модель 100 за ${year} подана (архив AEAT): год не открывается — исправление поданной декларации (complementaria) делается вне Ledger.`);
    }
    if (!settingsFor(store.years.all(), year).closed) throw new IrpfError("invalid", `${year} год не закрыт.`);
  }

  /** A write that would change a closed year is refused: only «открыть год заново» opens it. */
  function refuseLocked(year: number, what: string) {
    if (locked(year)) throw new IrpfError("invalid", `${year} год закрыт: ${what} не меняется. Исправить — «Открыть год заново» в «IRPF» → «Решения года».`);
  }

  /** Model 100 of a year from today's data; `live` — with today's questionnaire and decisions even when the year is closed. */
  async function count(actor: Actor, year: number, known: { input: CashflowInput; target: ReturnType<typeof yearTaxTarget> } | undefined,
    live: boolean): Promise<AnnualView> {
    const cash = known?.input ?? await input();
    const yearEnd = `${year}-12-31`;
    const today = cash.today < yearEnd ? cash.today : yearEnd;
    const extras = await targetExtras({ ...cash, today });
    const target = known && known.target.year === year && cash.today <= yearEnd ? known.target
      : yearTaxTarget({ today, operations: cash.operations, subscriptions: new Map(cash.subscriptions.map(row => [row.id, row])),
        archivePayments: cash.archivePayments, archiveDeclarations: cash.archiveDeclarations, regime: cash.regime, ...extras });
    const own = target.year === year;
    // Small slice 7, item 3: the 130 is a payment on account (art. 99 LIRPF, art. 109–110 RIRPF) — its filed quarter keeps the
    // rows it was filed with; model 100 is the year's return, the activity's net income of the whole year (art. 28 LIRPF), the
    // filed payments taken off it. With a 130 of the year filed, its income and costs are counted with nothing frozen.
    const filedYear = filed130Quarters(db).some(row => row.year === year);
    const whole = own && filedYear ? yearTaxTarget({ today, operations: cash.operations, subscriptions: new Map(cash.subscriptions.map(row => [row.id, row])),
      archivePayments: cash.archivePayments, archiveDeclarations: cash.archiveDeclarations, regime: cash.regime, ...extras,
      deductions: extras.annualDeductions, ...extras.books ? { books: { ...extras.books, frozen: () => false } } : {} }) : target;
    // A closed year counts from what it was closed with: the questionnaire, the decisions and the residence of then.
    const fixed = live ? null : frozenOf(year);
    const settings = fixed?.inputs.settings ?? settingsFor(store.years.all(), year);
    const residence = residenceFor(fixed ? (fixed.inputs.residence ? [fixed.inputs.residence] : []) : deps.residence.all(), year);
    const foreignWork = await deps.foreignWork?.(actor, year) ?? null;
    // K3d-3: «130 подана» by its rows — the same function «Периоды» read.
    const declared130 = new Set(filed130Quarters(db).filter(row => row.year === year).map(row => row.quarter));
    const estimate = (earlierRules: boolean) => annualEstimate({ year, residence, settings, activityStart: cash.regime.startsOn, earlierRules,
      method: cash.regime.method, incomeMinor: own ? whole.incomeMinor : "0", expensesMinor: own ? whole.expensesMinor : "0",
      quarters: own ? target.quarters.map(row => ({ quarter: row.quarter, filedMinor: row.filedMinor, estimateMinor: row.estimateMinor, state: row.state,
        unpaidMinor: row.unpaidMinor, declared: declared130.has(row.quarter) })) : [],
      issues: extras.deductions.issuesFor?.(year) ?? [], foreignWork,
      ...deps.family ? { filing: { family: fixed ? fixed.inputs.family : deps.family.familyStatus(), selected: settings.filing ?? null } } : {} });
    // Closed with an earlier version: its own rules; what today's would give is said, never applied.
    const earlier = Boolean(fixed && !fixed.rules);
    const view = estimate(earlier);
    const today_ = earlier ? estimate(false) : view;
    const otherwise = earlier && today_.resultMinor !== view.resultMinor && today_.resultMinor !== null
      ? [`По действующему правилу было бы ${euro(today_.resultMinor)} (совместная база с убытком деятельности, ст. 48 и 84.5 LIRPF): год закрыт прежней версией Ledger и не пересчитывается — ждёт бухгалтера.`] : [];
    const partial = cash.today < yearEnd ? [`Данные года по ${today.split("-").reverse().join(".")}: год ещё идёт.`] : [];
    // The criterion of imputation, as the tax target says it (devengo, cobros y pagos or not set).
    const criterion = [...own ? target.notes.filter(note => note.startsWith("Критерий") || note.startsWith("Исправление счёта")
      || note.startsWith("Доход деятельности за") || note.startsWith("Доход в валюте")) : [],
      // Art. 7.4 RIRPF: said with model 100 of each of the two years, whether the target counts this year or not.
      ...extras.books?.criterionNotes(year) ?? []];
    // The client's unallocated money that came in within the year, at its end or today (small slice 6): it is in this year's
    // income — said with model 100 of this year, also after the year is over.
    const overpaid = excessIncomeNotes(clientExcess(db, today, `${year}-01-01`), cash.today < yearEnd ? todayLabel : yearEndLabel(year),
      extras.incomeRecognition?.criteria.get(year) ?? null);
    // A client's retention is in the income, not yet in «Retenciones» (review of small slice 5, finding 2): said at the line.
    // Said only while the line is empty: once the owner has entered the retention there, neither the line nor the year's
    // notes say it is missing (small slice 7, item 4).
    const empty = view.lines.some(line => line.key === "withholding" && line.minor === "0" && line.note === null);
    const retention = empty ? retentionLineNote(db, year) : null;
    const lines = retention ? view.lines.map(line => line.key === "withholding" && line.minor === "0" && line.note === null ? { ...line, note: retention } : line) : view.lines;
    return { ...view, source: own ? target.source : "calculation", sourceReason: own ? target.sourceReason : "outside", lines,
      notes: [...partial, ...own ? [] : [noTargetNote(year)], ...criterion, ...overpaid, ...retention ? [retention] : [], ...otherwise, ...view.notes] };
  }

  return {
    /** The «IRPF» store opened at the start: the books read their sources through it, never opening it anew. */
    store,
    targetExtras,
    async deductions(year: number) {
      return (await deductionsOf(year)).view;
    },
    async previewAsset(value: AssetInput): Promise<AssetPreview> {
      const { asset, expenseMinor, expenseYear, warning } = await assetOf(value);
      const { activityFrom } = await deps.spainTax.purchases();
      const firstYear = Number((activityFrom && activityFrom > asset.inServiceOn ? activityFrom : asset.inServiceOn).slice(0, 4));
      const others = store.assets.all().filter(row => row.id !== asset.id);
      const first = depreciationOf([...others, asset], firstYear, activityFrom, rules()).find(row => row.asset.id === asset.id)!;
      const sameYear = expenseYear === firstYear;
      const difference = BigInt(first.yearMinor) - (sameYear ? expenseMinor : 0n);
      const parts = [
        ...expenseMinor > 0n ? [`расход ${expenseYear} −${euro(expenseMinor.toString())}`] : [],
        `амортизация ${firstYear} +${euro(first.yearMinor)}${first.method === "free" ? " (малоценное — целиком)" : ""}`,
      ];
      const rest = BigInt(asset.costMinor) - BigInt(first.yearMinor);
      return { asset, expenseMinor: expenseMinor.toString(), firstYear, firstYearMinor: first.yearMinor, method: first.method,
        differenceMinor: difference.toString(), warning,
        text: `${parts.join(", ")}: вычеты ${firstYear} ${difference < 0n ? "−" : "+"}${euro((difference < 0n ? -difference : difference).toString())}.${
          rest > 0n ? ` Остаток ${euro(rest.toString())} — в следующие годы.` : ""}${!sameYear && expenseMinor > 0n ? ` Расход ${expenseYear} уходит из вычетов того года.` : ""}` };
    },
    async saveAsset(actor: Actor, value: AssetInput) {
      const built = (await assetOf(value)).asset;
      const stored = store.assets.all().find(row => row.id === built.id);
      // The expense an asset comes from leaves the deductions of its own day: that day must be open too.
      const expenseDays = await expenseDates([built.source, stored?.source]);
      return journalled(actor.id, () => {
        freezeNow(actor.id);
        const previous = store.assets.all().find(row => row.id === built.id);
        refuseClosed(built.inServiceOn);
        if (previous) refuseClosed(previous.inServiceOn);
        for (const date of expenseDays) refuseClosedExpense(date);
        // An asset of an open period carries no frozen decision: any change counts it again by its own day.
        const asset: FixedAsset = { ...built, addedAt: previous?.addedAt ?? new Date().toISOString() };
        const changed = store.assets.save(asset);
        if (changed) store.record(actor.id, "irpf.saveAsset", asset);
        // K3c-1, dry mode: a quarter closed without filing is no closed period here yet — the line says K3c would refuse.
        if (changed) noteGate(db, "asset.save", `asset:${asset.id}`, [asset.inServiceOn, previous?.inServiceOn, ...expenseDays]);
        return { asset, changed };
      });
    },
    async removeAsset(actor: Actor, id: string) {
      // Removed, the asset gives its expense back to the expense's own day.
      const expenseDays = await expenseDates([store.assets.all().find(row => row.id === id)?.source]);
      return journalled(actor.id, () => {
        freezeNow(actor.id);
        const previous = store.assets.all().find(row => row.id === id);
        if (previous) refuseClosed(previous.inServiceOn);
        for (const date of expenseDays) refuseClosedExpense(date);
        const removed = store.assets.remove(id);
        if (removed) store.record(actor.id, "irpf.removeAsset", { id });
        if (removed) noteGate(db, "asset.save", `asset:${id}`, [previous?.inServiceOn, ...expenseDays]);
        return { removed };
      });
    },
    /**
     * `known` — the cashflow's input and tax target of this data version: the year it counted is not counted again. A closed
     * year returns the estimate fixed at its closing.
     */
    /** The day a year was closed (its estimate fixed): model 100 shows the figures it was closed with; `null` — open. */
    closedOn(year: number) {
      return frozenOf(year)?.at.slice(0, 10) ?? null;
    },
    async annual(actor: Actor, year: number, known?: { input: CashflowInput; target: ReturnType<typeof yearTaxTarget> }): Promise<AnnualView> {
      let fixed = frozenOf(year);
      // A year closed before the update has only its inputs fixed: its estimate is fixed now, once, from them — never again
      // counted from today's data.
      if (fixed && fixed.view === null) {
        await fixView(actor, year);
        fixed = frozenOf(year);
      }
      if (fixed?.view) {
        // A closed year keeps the figures it was closed with: the calculation's, whatever counts today (K2b).
        const view = { ...fixed.view as AnnualView, source: "calculation" as const, sourceReason: "closed" as const };
        // A closed year is never counted again (small slice 5): where today's rules (a fee, a retention, a share of business use,
        // devengo) give it other figures, they are said beside it — the owner reopens the year to take them.
        const now = await count(actor, year, undefined, false);
        const money = (minor: string | null) => minor === null ? "нет данных" : euro(minor);
        const rule = (["incomeMinor", "expensesMinor", "resultMinor"] as const).some(key => now[key] !== view[key])
          ? [`По действующему правилу было бы: доход ${money(now.incomeMinor)}, расходы ${money(now.expensesMinor)}, результат ${money(now.resultMinor)} — `
            + "год закрыт и не пересчитывается. Применить — «Открыть год заново»."] : [];
        return { ...view, notes: [closedNote(fixed), ...rule, ...view.notes] };
      }
      return count(actor, year, known, false);
    },
    /** What reopening the closed year changes: the estimate as fixed and as today's data and questionnaire count it. */
    async previewReopen(actor: Actor, year: number) {
      refuseReopen(year);
      const release = reopenRelease(year);
      const before = await this.annual(actor, year);
      const after = await count(actor, year, undefined, true);
      const fixed = frozenOf(year);
      const money = (minor: string | null) => minor === null ? "нет данных" : euro(minor);
      const text = `Модель 100 за ${year}: зафиксировано ${money(before.resultMinor)}, после открытия — ${money(after.resultMinor)}`
        + `${before.resultMinor === after.resultMinor ? " (не меняется)" : ""}. Анкета семьи, вариант подачи и резидентство года будут`
        + " браться текущие; поданные декларации в архиве AEAT не меняются."
        // K3c-7 review, item 3: a reopened year is counted as an open one — what an edit of the threshold or the assets recounts.
        + ` После переоткрытия правка правил порога и средств пересчитает вычеты ${year} и следующих лет, расходы модели 100 и цель модели 130.`
        + (release.preview ? ` Снимается: ${release.preview}.` : "")
        // Tails of K3, item 24: a filed 130 without its income snapshot (filed before them, the year closed since) gets it now.
        + (unfixedIncome(year).length ? ` Доход поданной 130 за ${unfixedIncome(year).map(row => `${["I", "II", "III", "IV"][row.quarter - 1]}`).join(" и ")} `
          + `квартал не зафиксирован (подана до снимков дохода, год был закрыт): при открытии он фиксируется по данным на сегодня, включая оплаты после подачи, `
          + "— сверьте с поданной формой." : "");
      // K3c-7 review, item 2: the token holds what is taken off — a filing entered after the preview makes it stale.
      const token = sha256(JSON.stringify({ year, at: fixed?.at ?? null, before: before.resultMinor, after: after.resultMinor,
        release: release.assets.map(asset => asset.id), through: release.through, income: unfixedIncome(year).map(row => row.quarter) }));
      return { year, beforeMinor: before.resultMinor, afterMinor: after.resultMinor, text, token };
    },
    /** «Открыть год заново»: only with the preview's token; the year is counted from today's data again. */
    async reopenYear(actor: Actor, year: number, confirmation: string) {
      const preview = await this.previewReopen(actor, year);
      if (preview.token !== confirmation) throw new IrpfError("conflict", "Предпросмотр открытия года устарел: посмотрите его снова.");
      const release = reopenRelease(year);
      // Tails of K3, item 24: the income of its filed 130 without a snapshot, counted now — fixed in the reopening's transaction.
      const incomes = new Map<number, Awaited<ReturnType<typeof incomeOf>>>();
      for (const row of unfixedIncome(year)) incomes.set(row.quarter, await incomeOf(year, row.quarter));
      const at = new Date().toISOString();
      return journalled(actor.id, () => {
        refuseReopen(year);
        for (const [quarter, rows] of incomes) filedPeriods.fixIncome(year, quarter, rows, "migration", at);
        const { stored: _, ...own } = settingsFor(store.years.all(), year);
        store.years.save({ ...own, closed: false });
        deps.closedYears?.remove(year);
        // K3c-7: the write-offs only the year's close froze are taken off — counted by the rules in force again.
        for (const asset of release.assets) {
          const { writeOff: _frozen, ...open } = asset;
          store.assets.save(open);
        }
        store.record(actor.id, "irpf.reopenYear", { year, ...release.assets.length ? { releasedWriteOffs: release.assets.map(asset => asset.id) } : {} });
        return { year, reopened: true };
      }, release.reason);
    },
    rules(): RulesView {
      const through = closed();
      return { rows: rules().map(rule => ({ ...rule, effectiveFrom: effectiveFrom(rule) })), closedThrough: through,
        firstOpenDay: checkRule({ ...lawRules[0], scope: "date" }, through, floor()).firstOpenDay };
    },
    previewRule(value: LowValueRuleInput): RulePreview {
      const input = ownerRule(value);
      const rule: LowValueRule = { ...input, id: "preview" };
      const checked = checkRule(input, closed(), floor());
      const conflict = checked.ok ? conflictOf(input, rules()) : null;
      const check = conflict ? { ...checked, ok: false, reason: conflict } : checked;
      const assets = assetsForReading();
      const others = rules();
      const before = writeOffs(assets, others);
      const after = writeOffs(assets, [...others, rule]);
      const affected = assets.flatMap(asset => {
        const was = before.get(asset.id)?.free ? "free" as const : "table" as const;
        const will = after.get(asset.id)?.free ? "free" as const : "table" as const;
        const choice = chooseRule([...others, rule], asset);
        return was === will ? [] : [{ assetId: asset.id, title: asset.title, inServiceOn: asset.inServiceOn, before: was, after: will,
          rule: choice.rule ? ruleLabel(choice.rule) : "конфликт версий", overridden: choice.overridden.map(ruleLabel) }];
      });
      const label = (method: "free" | "table") => method === "free" ? "сразу" : "по таблице";
      const text = !check.ok ? check.reason!
        : affected.length ? `Изменится: ${affected.map(row => `«${row.title}» (${row.inServiceOn.split("-").reverse().join(".")}) — ${label(row.before)} → ${label(row.after)}, правило: ${row.rule}`).join("; ")}. Закрытые периоды не меняются.`
        : "Средства в реестре не меняются; версия коснётся будущих средств. Закрытые периоды не меняются.";
      return { rule, ok: check.ok, reason: check.reason, firstOpenDay: check.firstOpenDay, affected: check.ok ? affected : [], text };
    },
    /** A new version, never a rewrite of one: the same version again is no change. `within` runs in the same
     * transaction (the radar links the version to its finding there). */
    saveRule(actor: Actor, value: LowValueRuleInput, within?: (result: { rule: LowValueRule; changed: boolean }) => void) {
      const input = ownerRule(value);
      return journalled(actor.id, () => {
        freezeNow(actor.id);
        // A version from a day changes the quarters from it on: one with an unmoved 130 among them refuses it.
        const unmoved = filedArchive().archive.flatMap(row => row.model === "130" && row.quarter ? [`${row.year}-${String(row.quarter * 3).padStart(2, "0")}-28`] : [])
          .filter(day => day >= (input.appliedFrom ?? input.from)).map(day => unmovedFiling(filedArchive(), day)).find(Boolean);
        if (unmoved) throw new IrpfError("invalid", unmoved);
        const check = checkRule(input, closed(), floor());
        if (!check.ok) throw new IrpfError("invalid", check.reason!);
        const conflict = conflictOf(input, rules());
        const owned = store.rules.all();
        const same = owned.find(row => JSON.stringify({ ...row, id: "" }) === JSON.stringify({ id: "", ...input }));
        let result: { rule: LowValueRule; changed: boolean };
        if (same) result = { rule: same, changed: false };
        else {
          if (conflict) throw new IrpfError("invalid", conflict);
          const rule: LowValueRule = { id: deps.newId(), ...input };
          store.rules.save(rule);
          store.record(actor.id, "irpf.saveRule", rule);
          noteGate(db, "rule.save", `rule:${rule.id}`, [rule.appliedFrom ?? rule.from]);
          result = { rule, changed: true };
        }
        within?.(result);
        return result;
      });
    },
    /** What ending owner versions on `until` changes: the assets whose write-off moves; closed periods never do. */
    previewEnd(ids: readonly string[], until: string) {
      const owned = store.rules.all();
      const targets = ids.map(id => owned.find(row => row.id === id));
      if (!targets.length || targets.some(row => !row)) throw new IrpfError("not_found", "Версия порога не найдена.");
      const through = closed();
      const checks = targets.map(rule => checkEnd(rule!, until, through));
      const refused = checks.find(row => !row.ok);
      const others = rules();
      const ended = others.map(rule => ids.includes(rule.id) ? { ...rule, until } : rule);
      const assets = assetsForReading();
      const before = writeOffs(assets, others);
      const after = writeOffs(assets, ended);
      const label = (free: boolean | undefined) => free ? "сразу" : "по таблице";
      const affected = assets.flatMap(asset => before.get(asset.id)?.free === after.get(asset.id)?.free ? []
        : [`«${asset.title}» (${asset.inServiceOn.split("-").reverse().join(".")}) — ${label(before.get(asset.id)?.free)} → ${label(after.get(asset.id)?.free)}`]);
      const text = refused ? refused.reason! : affected.length ? `Изменится: ${affected.join("; ")}. Закрытые периоды не меняются.`
        : "Средства в реестре не меняются; окончание коснётся будущих средств. Закрытые периоды не меняются.";
      return { ok: !refused, reason: refused?.reason ?? null, text };
    },
    /** Ends owner versions on `until` (the only change a stored version takes); `within` runs in the same transaction. */
    endRules(actor: Actor, ids: readonly string[], until: string, within?: () => void) {
      return journalled(actor.id, () => {
        freezeNow(actor.id);
        const owned = store.rules.all();
        const through = closed();
        for (const id of ids) {
          const rule = owned.find(row => row.id === id);
          if (!rule) throw new IrpfError("not_found", "Версия порога не найдена.");
          const check = checkEnd(rule, until, through);
          if (!check.ok) throw new IrpfError("invalid", check.reason!);
          store.rules.save({ ...rule, until });
          store.record(actor.id, "irpf.endRule", { id, until, previous: rule.until });
        }
        within?.();
      });
    },
    removeRule(actor: Actor, id: string) {
      return registryTransaction(db, () => {
        const own = store.rules.all().find(row => row.id === id);
        if (!own) return { removed: false };
        freezeNow(actor.id);
        const check = checkRule(own, closed(), floor());
        if (!check.ok) throw new IrpfError("invalid", `Версия действует в закрытом периоде или раньше начала деятельности: её нельзя убрать. ${check.reason}`);
        store.rules.remove(id);
        store.record(actor.id, "irpf.removeRule", { id });
        noteGate(db, "rule.save", `rule:${id}`, [own.appliedFrom ?? own.from]);
        return { removed: true };
      });
    },
    /** A closing event (a filed 130 or 100 in the AEAT archive): the decisions of the closed periods are written down, in
     * the transaction that writes the archive record. */
    freezeClosedPeriods(actor: string) {
      // A model 100 filed: what its year is counted from is fixed with it.
      for (const row of archiveDeclarations(db)) if (row.model === "100") fixInputs(row.year, "filed_100");
      return freezeNow(actor);
    },
    /**
     * Every 130 of the AEAT archive not fixed yet gets its quarter's deduction rows as Ledger counts them now (a closing
     * event: the declaration added, or the first start with this version). Extends `freezeClosedPeriods` to the rows.
     */
    async freezeFiled(reason: "declaration" | "migration") {
      // K3d-6a: written only while the data counted stands.
      return writeCounted(db, prepareFiled, rows => rows.length ? commitFiled(rows, reason) : 0);
    },
    /** K3d-6a: the rows of the filed 130 quarters the archive holds without them, counted now (reading only). */
    prepareFiled,
    /** K3d-6a: writes prepared rows inside the caller's transaction (the archive's), in the period journal by «ledger». */
    commitFiled,
    /**
     * K3b, the move: a 130 filed before this version has its deduction rows but no income — fixed once, as Ledger counts the
     * income today (`migration`, said beside the target). How many were fixed.
     */
    /** K3c-7 review: «Снять остатки закрытия года» — what it takes off and the figures before and after (reading only). */
    async previewReleaseLeftovers(actor: Actor, year: number) {
      const assets = leftoversOf(year);
      if (!assets.length) throw new IrpfError("invalid", `Остатков закрытия ${year} года нет: снимать нечего.`);
      // K3d (review r2 of K3c-7): the target of 130 of the year too — named when it changes.
      const read = async () => [(await this.deductions(year)).totalMinor, (await this.deductions(year + 1)).totalMinor, (await this.annual(actor, year)).expensesMinor,
        (await targetOf(year)).expensesMinor];
      const before = await read();
      const after = await releasedAssets.run(new Set(assets.map(asset => asset.id)), read);
      const day = (date: string) => date.split("-").reverse().join(".");
      const names = [`Вычеты ${year} года`, `Вычеты ${year + 1} года`, `Расходы модели 100 за ${year}`, `Цель модели 130 за ${year}, расходы`];
      const figures = names.flatMap((name, index) => index === 3 && before[index] === after[index] ? [] : [`${name}: ${euro(before[index])} → ${euro(after[index])}`]);
      return {
        title: `Снять остатки закрытия ${year} года`,
        assets: assets.map(asset => `«${asset.title}» от ${day(asset.inServiceOn)}: списание ${asset.writeOff!.method === "free" ? "сразу" : "по таблице"} ${euro(asset.costMinor)} — снимается`),
        figures,
        note: "Год переоткрыт прежней сборкой, а эти списания остались зафиксированными, хотя поданная 130 их даты не держит. После снятия они считаются по действующим правилам порога. "
          + "Отмены нет: повторное закрытие года заморозит списания по действующим правилам, прежнее списание не вернётся.",
        reason: `Сняты остатки закрытия ${year} года: ${assets.map(asset => `списание средства «${asset.title}» от ${day(asset.inServiceOn)}`).join("; ")}. ${figures[0]}.`,
        token: sha256(JSON.stringify({ kind: "release-leftovers-v1", year, assets: assets.map(asset => asset.id), before, after })),
      };
    },
    /** The owner's action: only with the preview's token; the write-offs taken off and named in the period journal. */
    async releaseLeftovers(actor: Actor, year: number, confirmation: string) {
      // A repeat of a release already made with this token (a double click): a success without a change.
      if (!leftoversOf(year).length && db.prepare(`SELECT 1 FROM ${spainJournalTable} WHERE action = 'irpf.releaseLeftovers' AND json_extract(detail, '$.token') = ?`).get(confirmation)) {
        return { changed: false };
      }
      const preview = await this.previewReleaseLeftovers(actor, year);
      if (preview.token !== confirmation) throw new IrpfError("conflict", "Предпросмотр снятия остатков устарел: посмотрите его снова.");
      return journalled(actor.id, () => {
        const assets = leftoversOf(year);
        for (const asset of assets) {
          const { writeOff: _frozen, ...open } = asset;
          store.assets.save(open);
        }
        store.record(actor.id, "irpf.releaseLeftovers", { year, assets: assets.map(asset => asset.id), token: confirmation });
        return { changed: assets.length > 0 };
      }, preview.reason);
    },
    /** K3c-3: a quarter's income as the target counts it now — what a filing of 130 fixes, and a closing without filing. */
    quarterIncome(year: number, quarter: number) {
      return incomeOf(year, quarter);
    },
    /** K3b: each filed 130 quarter of a year whose income now differs from its snapshot — the difference (reading only). */
    async incomeAfterFiling(year: number) {
      const result: { quarter: number; differenceMinor: string }[] = [];
      for (const row of filedPeriods.all("130").filter(item => item.year === year && item.income && !frozenOf(year))) {
        const sum = (rows: readonly { minor: string }[]) => rows.reduce((total, item) => total + BigInt(item.minor), 0n);
        const difference = sum(await incomeOf(year, row.quarter)) - sum(row.income!);
        if (difference !== 0n) result.push({ quarter: row.quarter, differenceMinor: difference.toString() });
      }
      return result;
    },
    async fixFiledIncome() {
      // Review 1, item 8: a closed year keeps its filings as they were — the move, like the reading, leaves them alone.
      const count = async () => {
        const missing = filedPeriods.all("130").filter(row => !row.income && !frozenOf(row.year));
        const incomes = new Map<string, Awaited<ReturnType<typeof incomeOf>>>();
        for (const row of missing) incomes.set(`${row.year}:${row.quarter}`, await incomeOf(row.year, row.quarter));
        return { missing, incomes, at: new Date().toISOString() };
      };
      // K3d-6a: written only while the data counted stands.
      return writeCounted(db, count, ({ missing, incomes, at }) => missing.filter(row => filedPeriods.fixIncome(row.year, row.quarter,
        incomes.get(`${row.year}:${row.quarter}`)!, "migration", at)).length);
    },
    /** Migration: every closed year without a record gets its inputs fixed (no estimate: it is counted from them). */
    fixClosedInputs() {
      const years = new Set([...store.years.all().flatMap(row => row.closed ? [row.year] : []),
        ...archiveDeclarations(db).flatMap(row => row.model === "100" ? [row.year] : [])]);
      for (const year of years) fixInputs(year, "migration");
    },
    /** After a closing event outside «IRPF» (a model 100 filed): the estimate of the years fixed without it. */
    async fixClosedViews(actor: Actor) {
      const years = new Set([...store.years.all().flatMap(row => row.closed ? [row.year] : []),
        ...archiveDeclarations(db).flatMap(row => row.model === "100" ? [row.year] : [])]);
      for (const year of years) await fixView(actor, year);
    },
    settings(year: number) {
      const share = store.shares.all().get(year);
      return { ...settingsFor(store.years.all(), year), ...share === undefined ? {} : { previousWithholdingShareBps: share } };
    },
    family() {
      const family = deps.family?.familyStatus() ?? null;
      return { family, stored: family !== null };
    },
    saveFamily(actor: Actor, value: FamilyStatus) {
      if (!deps.family) throw new IrpfError("invalid", "Анкета семьи недоступна.");
      const family = deps.family;
      return registryTransaction(db, () => {
        const before = family.familyStatus();
        const changed = family.save(actor.id, value);
        // The journal says which fields changed and who changed them, never their values.
        if (changed) store.record(actor.id, "irpf.saveFamily", taxJournalDetail("irpf.saveFamily", before, value));
        return { family: value, changed };
      });
    },
    /** The year's filing: never for a closed year or one whose model 100 is filed; joint only where it is open. */
    saveFiling(actor: Actor, year: number, filing: FilingKind) {
      return registryTransaction(db, () => {
        const settings = settingsFor(store.years.all(), year);
        if (settings.closed) throw new IrpfError("invalid", `${year} год закрыт: вариант подачи не меняется.`);
        if (archiveDeclarations(db).some(row => row.model === "100" && row.year === year)) {
          throw new IrpfError("invalid", `Модель 100 за ${year} подана: вариант подачи не пересчитывается.`);
        }
        const option = filingFor(year, deps.family?.familyStatus() ?? null, filing);
        if (filing === "joint" && !option.available) throw new IrpfError("invalid", option.reason ?? "Общая подача недоступна.");
        const { stored: _, ...own } = settings;
        const next = { ...own, filing };
        const changed = store.years.save(next);
        if (changed) store.record(actor.id, "irpf.saveFiling", { year, filing });
        return { year, filing, changed };
      });
    },
    async saveSettings(actor: Actor, value: IrpfYearDecisions) {
      // The filing has its own call: settings saved without it keep the stored one. The share of art. 109.1 is kept apart
      // from the year's row (review A, finding 2).
      const { previousWithholdingShareBps: share, ...row } = value;
      const stored = store.years.all().find(item => item.year === row.year);
      const settings = irpfYearSettings.parse(row.filing === undefined && stored?.filing ? { ...row, filing: stored.filing } : row);
      const shareBefore = store.shares.all().get(settings.year);
      const answerOf = (own: IrpfYearSettings) => ({ ...own, ...share === undefined ? {} : { previousWithholdingShareBps: share } });
      const result = journalled(actor.id, () => {
        // A closed year takes no change of its decisions (the same ones again are no change); «открыть год заново» opens it.
        if (locked(settings.year)) {
          const { stored: _, ...own } = settingsFor(store.years.all(), settings.year);
          if (JSON.stringify(irpfYearSettings.parse(own)) !== JSON.stringify(settings) || shareBefore !== share) refuseLocked(settings.year, "решения года (подача, удержания, ставка, Россия)");
          return { settings: answerOf(settings), changed: false, warnings: [] as string[], closing: false };
        }
        const previous = store.years.all().find(item => item.year === settings.year) ?? null;
        const { stored: _was, ...before } = settingsFor(store.years.all(), settings.year);
        const rowChanged = store.years.save(settings);
        if (rowChanged) store.record(actor.id, "irpf.saveSettings", taxJournalDetail("irpf.saveSettings", previous, settings));
        const changed = store.shares.save(actor.id, settings.year, share) || rowChanged;
        // K3c-1, dry mode (the owner's question 3, preliminary): the year's decisions changed while a quarter of it is
        // closed or filed — the criterion, the advance rate, the withholdings, Russia.
        const decisions = (own: Partial<IrpfYearSettings>, bps: number | undefined) => JSON.stringify([own.incomeCriterion ?? null,
          own.advanceRatePercent ?? null, own.withholdingMinor ?? null, own.withholdingQuartersMinor ?? null, own.foreign ?? null, bps ?? null]);
        if (changed && decisions(before, shareBefore) !== decisions(settings, share)) {
          const sources = stateSources(db);
          const held = [1, 2, 3, 4].map(quarter => ({ quarter, state: dayState(sources, `${settings.year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`) }))
            .filter(row => row.state === "closed" || row.state === "filed");
          if (held.length) noteLine(db, { action: "year.settings", document: `irpf:${settings.year}`, day: `${settings.year}-01-01`, period: `${settings.year} год`,
            state: held.some(row => row.state === "filed") ? "filed" : "closed", path: "Решение бухгалтера",
            text: `В ${settings.year} году ${held.map(row => `${["I", "II", "III", "IV"][row.quarter - 1]} квартал ${row.state === "filed" ? "подан" : "закрыт"}`).join(", ")}: смена критерия дохода, ставки аванса, удержаний или решения о России задним числом меняет его. K3c отказал бы. Правило предварительное: ждёт решения владельца.` });
        }
        // «Год закрыт» is a closing event: assets in a conflict of versions are frozen by the table — said back; what the
        // year is counted from is fixed.
        // The year's row first (K3d-2: the closed date reads it), then the write-offs it freezes. A failure rolls both back
        // with the flag; the owner reads what is not done, the raw text goes to the log (review of K3d-2, 3).
        let closing = false;
        let warnings: string[] = [];
        try {
          closing = Boolean(settings.closed) && fixInputs(settings.year, "closed");
          warnings = settings.closed ? freezeNow(actor.id) : [];
        } catch (error) {
          deps.log?.(`IRPF: закрытие ${settings.year} года не выполнено: ${error instanceof Error ? error.message : String(error)}`);
          throw new IrpfError("conflict", `${settings.year} год не закрыт: фиксация года и заморозка списаний не выполнены, ничего не записано. `
            + "Повторите закрытие; если отказ повторится, причина записана в журнал Ledger.");
        }
        return { settings: answerOf(settings), changed, warnings, closing };
      });
      if (result.closing) await fixView(actor, settings.year);
      const { closing: _, ...answer } = result;
      return answer;
    },
    /** Stored years and, without a record, the current one by default (Spain, waiting for the accountant and the lawyers). */
    residence() {
      const stored = deps.residence.all();
      const current = Number(deps.today().slice(0, 4));
      const fallback = residenceFor(stored, current);
      const { country: _country, ...defaultRow } = fallback;
      const rows = [...stored.map(row => ({ ...row, stored: true })), ...stored.some(row => row.year === current) ? [] : [defaultRow]];
      return { rows: rows.sort((a, b) => b.year - a.year) };
    },
    saveResidence(actor: Actor, value: TaxResidence) {
      // The variant of the credit is checked here, not in the wire schema: its text reaches the owner.
      const residence = residenceInput.parse(value);
      return registryTransaction(db, () => {
        const before = deps.residence.all().find(row => row.year === residence.year);
        if (JSON.stringify(before ?? null) !== JSON.stringify(residence)) refuseLocked(residence.year, "резидентство года");
        const changed = deps.residence.save(residence);
        if (changed) store.record(actor.id, "irpf.saveResidence", taxJournalDetail("irpf.saveResidence", before ?? null, residence));
        return { residence, changed };
      });
    },
  };
}

export type Irpf = ReturnType<typeof createIrpf>;
