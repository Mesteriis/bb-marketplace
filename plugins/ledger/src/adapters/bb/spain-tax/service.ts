import { createHash } from "node:crypto";
// «Налоги Испании» over the plugin's stores: the autónomo's debits with their Ledger expenses, the invoices to clients,
// the filed declarations of the AEAT archive and the owner's word, counted by `src/core/spain-tax`. Read mostly; the
// owner's word is written idempotently and journalled.
import { noteGate } from "../periods/dry.ts";
import { dataVersion } from "../data-version.ts";
import { calculationTotal } from "../../../core/billing/calculation.ts";
import { yearTaxTarget } from "../../../core/cashflow/tax.ts";
import type { CashflowInput } from "../../../core/cashflow/view.ts";
import type { Expense } from "../../../core/expenses/contracts.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { VatClient } from "../../../core/spain-tax/clients.ts";
import { filedInput, type FiledInput, type InvoiceView, type SupplierView, type VatQuarterView, type VatRow } from "../../../core/spain-tax/contract.ts";
import { invoiceDecision, invoiceHint, invoiceId, type InvoiceDecision } from "../../../core/spain-tax/invoices.ts";
import { isEuCountry } from "../../../core/spain-tax/places.ts";
import { matchDebits } from "../../../core/spain-tax/purchases.ts";
import { envelopeVat, vatQuarter, type FiledVat, type VatDebit, type VatExpense, type VatSale } from "../../../core/spain-tax/quarter.ts";
import { openVat, openVatLine, quartersUpTo, type OpenVat } from "../../../core/spain-tax/open-vat.ts";
import { outsideExpenseKinds, vatDebitReason } from "../../../core/spain-tax/scope.ts";
import { reconcileYear, type FiledDeclaration } from "../../../core/spain-tax/reconcile.ts";
import { supplierBrand, supplierDecision, supplierHint, supplierKey, supplierTitle, type SupplierDecision } from "../../../core/spain-tax/suppliers.ts";
import { periodFor } from "../../../core/tax-forecast/calendar.ts";
import { fixedAsset } from "../../../core/irpf/assets.ts";
import { territoryHint, type Territory } from "../../../core/spain-tax/clients.ts";
import { readClientTerritories, saveClientTerritory } from "./client-territory.ts";
import { irpfOutsideVatReason } from "../../../core/irpf/scope.ts";
import { archiveDeclarations, archivePayments, cashflowInput, type CashflowSourceDeps } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { journalWrite } from "../periods/journal.ts";
import { pendingDocument } from "../tax-archive/pending.ts";
import { writeCounted } from "../periods/counted-write.ts";
import { registryTransaction } from "../registry/migration.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { saleRate, type SaleRate } from "../../../core/spain-tax/sale-rate.ts";
import { autoRateNotes } from "./auto-rate.ts";
import { readSaleRates, saveSaleRate } from "./sale-rates.ts";
import { openEcbRates, openEcbRuns, readEcbAnswer } from "./ecb-rates.ts";
import { ecbRateRequest, parseEcbCsv, proposeEcbRate } from "../../../core/spain-tax/ecb-rate.ts";
import { saleEuro } from "../../../core/spain-tax/sale-rate.ts";
import type { SpainTaxStore } from "./store.ts";
import { manualTaxRows, withDeclaredBases } from "./manual-sales.ts";
import { filings, in349, listsOf, placePurchase, placePurchase349, placeSales, purchaseDay, rowKey, type Filing, type Held, type Model } from "./placed-sales.ts";
import { form349Of } from "../../../core/spain-tax/form349.ts";
import { dayText, euro } from "../../../core/spain-tax/text.ts";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import { invoicesOutOfDebt } from "../settlements/register.ts";
import { partySnapshots } from "../invoices/parties.ts";
import { clientExcess } from "../settlements/receivables.ts";
import { incomeCriterionOf } from "../irpf/criterion.ts";
import { excessNote, quarterEndLabel } from "../../../core/settlements/excess.ts";
import { openFiledPeriods } from "./filed-periods.ts";
import { openTaxLinks } from "../taxes/links.ts";
import { applyFiledVat } from "../../../core/spain-tax/filed-period.ts";
import type { BookLine } from "../../../core/books/model.ts";
import type { BookContext } from "../books/sources.ts";
import { separateFindings } from "../expenses/compensation-way.ts";
import { vatOfBooks, type BookVat } from "../../../core/books/vat.ts";

/** The record books' lines of a context's documents (K2b, stage 2): `buildBooks(readBookSources(…))`, bound by the composition. */
export type VatBooks = (context: BookContext, today: string) => readonly BookLine[];

export class SpainTaxError extends Error {
  readonly code: "not_found" | "invalid" | "conflict";

  constructor(code: SpainTaxError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type SpainTaxDeps = {
  db: ImportDatabase; store: SpainTaxStore; today(): string;
  /** The network for the owner's «Предложить курс ЕЦБ» only (ECB rate slice); absent — the platform's fetch. */
  ecbFetch?: () => typeof fetch;
  /** What «Кешфлоу» reads: the labelled operations, subscriptions and the AEAT archive. */
  cashflow: CashflowSourceDeps;
  expenses: {
    all(): Expense[]; find(projectId: string, id: string): Expense | undefined;
    listOriginals(projectId: string, expenseId: string): { name: string }[];
  };
  /** A closed month calculation of a contract by version; `null` when it is gone. */
  billing: { version(key: { contractId: string; month: string; version: number }): { calculation: Parameters<typeof calculationTotal>[0] } | null };
};

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const abs = (minor: string) => minor.startsWith("-") ? minor.slice(1) : minor;
const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
const quarterOf = (day: string) => ({ year: Number(day.slice(0, 4)), quarter: Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 });
type Period = { year: number; quarter: number };
const samePeriod = (a: Period & { model?: string }, b: Period & { model?: string }) =>
  a.year === b.year && a.quarter === b.quarter && (a.model === undefined || b.model === undefined || a.model === b.model);
const lastDay = (month: string) => {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index, 0)).toISOString().slice(0, 10);
};

export function createSpainTax(deps: SpainTaxDeps) {
  /** A writer's transaction that also enters its freezes in the period journal (K3b): the same transaction, the actor, now. */
  const journalled = <T>(actor: string, run: () => T, reason: string | null = null): T => registryTransaction(deps.db,
    () => journalWrite(deps.db, { actor, at: new Date().toISOString(), reason }, run));
  const { db, store } = deps;

  function registry(kind: string) {
    if (!tableExists(db, "ledger_registry_records")) return [];
    return db.prepare("SELECT id, body FROM ledger_registry_records WHERE kind=? ORDER BY id").all(kind)
      .map(row => ({ id: String(row.id), body: JSON.parse(String(row.body)) as Record<string, unknown> }));
  }

  /** Invoices to clients: issued in Ledger (by the issue date) and carried over from MacTower (the period's last day). */
  function sales(extra: readonly Filing[] = [], without: Period | null = null) {
    const clients = new Map(registry("client").map(({ id, body }): [string, VatClient] => [id, {
      id, name: text(body.legalName) ?? text(body.name) ?? id, country: text(body.country), taxId: text(body.taxId),
      taxKind: text(body.taxKind) as VatClient["taxKind"],
    }]));
    const contracts = new Map(registry("contract").map(({ id, body }) => [id, { clientId: text(body.clientId), archive: text(body.importedArchive) }]));
    const clientOf = (contractId: string) => clients.get(contracts.get(contractId)?.clientId ?? "") ?? null;
    // The client as each invoice was issued with it (review of the K1 audit, 2–3), today's card only without a snapshot.
    const fixed = partySnapshots(db);
    const clientAt = (invoiceId: string, contractId: string) => fixed.get(invoiceId)?.client ?? clientOf(contractId);
    const result: VatSale[] = [];
    const problems: string[] = [];
    // The catalog's id of each sale, set where the sale is made (review 2 of the K1 audit, 2): never parsed back from the
    // sale's id, which a «:» in a contract's id would split wrong.
    const catalogIds = new Map<string, string>();
    if (tableExists(db, "ledger_billing_documents")) {
      const seen = new Set<string>();
      for (const row of db.prepare(`SELECT contract_id, month, version, body FROM ledger_billing_documents
        WHERE json_extract(body, '$.kind')='issued' ORDER BY contract_id, month, version, revision`).all()) {
        const key = { contractId: String(row.contract_id), month: String(row.month), version: Number(row.version) };
        const id = `${key.contractId}:${key.month}:${key.version}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const body = JSON.parse(String(row.body)) as Record<string, unknown>;
        let total: ReturnType<typeof calculationTotal> | null = null;
        try {
          const saved = deps.billing.version(key);
          total = saved && calculationTotal(saved.calculation);
        } catch {
          total = null;
        }
        const issuedOn = text(body.issuedOn);
        if (!total || !issuedOn) {
          problems.push(`Счёт за ${key.month} по договору ${key.contractId}: нет суммы или даты выпуска.`);
          continue;
        }
        catalogIds.set(id, `ledger:${id}`);
        result.push({ id, number: text(body.number) ?? id, date: issuedOn, client: clientAt(`ledger:${id}`, key.contractId), currency: total.currency, minor: total.minor });
      }
    }
    if (tableExists(db, "imported_invoices")) {
      for (const [contractId, contract] of contracts) {
        if (!contract.archive) continue;
        for (const row of db.prepare("SELECT year, number, period, currency, minor FROM imported_invoices WHERE archive=? ORDER BY year, number")
          .all(contract.archive)) {
          catalogIds.set(`${contract.archive}:${row.year}:${row.number}`, `imported:${contract.archive}:${row.year}:${row.number}`);
          result.push({ id: `${contract.archive}:${row.year}:${row.number}`, number: String(row.number), date: lastDay(String(row.period)),
            client: clientAt(`imported:${contract.archive}:${row.year}:${row.number}`, contractId), currency: String(row.currency), minor: String(row.minor) });
        }
      }
    }
    // Manual invoices (K1): each line by its operation's date, each correction on its day pointing at the invoice.
    const manual = manualTaxRows(db, clientOf);
    for (const row of manual) catalogIds.set(row.sale.id, row.document.startsWith("manual:") ? row.document : `manual:${row.sale.id.split(":")[1]}`);
    const catalogIdOf = (saleId: string) => catalogIds.get(saleId) ?? saleId;
    // Every document of 303 and 349 in the period the filings' recorded lists give it (review 3 of the K1 audit).
    const all = filings(db, extra).filter(row => !without || !samePeriod(row, without));
    const lists = listsOf(all);
    const filedQuarter = (model: "303" | "349", date: string) => {
      const { year, quarter } = quarterOf(date);
      return lists[model].has(`${year}:${quarter}`);
    };
    // A declaration in the archive whose filing is not recorded: its quarter stays open, and it says so.
    const quarterNotes: { year: number; quarter: number; text: string }[] = [];
    for (const row of archiveDeclarations(db)) {
      if ((row.model !== "303" && row.model !== "349") || row.quarter === null || lists[row.model].has(`${row.year}:${row.quarter}`)) continue;
      const text = `${row.model} за ${["I", "II", "III", "IV"][row.quarter - 1]} квартал ${row.year} есть в архиве AEAT, а подача в Ledger не записана: `
        + "квартал считается открытым — запишите подачу (дата на форме и состав) в «Налогах Испании».";
      if (!quarterNotes.some(note => note.text === text)) quarterNotes.push({ year: row.year, quarter: row.quarter, text });
    }
    // A filed quarter with an invoice whose client was never fixed (review of the K1 audit, 3): said, not silently recounted —
    // in that quarter (review 5, 4).
    for (const sale of result) {
      const catalogId = catalogIdOf(sale.id);
      const models = (["303", "349"] as const).filter(model => filedQuarter(model, sale.date));
      if (models.length && !fixed.get(catalogId)?.client) {
        quarterNotes.push({ ...quarterOf(sale.date), text: `Квартал счёта № ${sale.number} от ${sale.date.split("-").reverse().join(".")} подан (${models.join(" и ")}), `
          + "а реквизиты клиента у счёта не зафиксированы: 303 и 349 считают его по нынешней карточке клиента." });
      }
    }
    // One document counts once (tax audit 15): the register's word on numbers — a duplicate, the side not chosen in a
    // conflict, the held side of an undecided one — keeps the same invoice out of 303 and 349.
    const outOfDebt = invoicesOutOfDebt(db);
    const natural: { sale: VatSale; origin?: { date: string } }[] = [...result.map(sale => ({ sale })), ...manual.map(row => ({ sale: row.sale, ...row.origin ? { origin: row.origin } : {} }))]
      .filter(row => !outOfDebt.has(catalogIdOf(row.sale.id)));
    const held: Held = new Map();
    const counted = placeSales(natural, lists, held);
    return { sales: withDeclaredBases(counted), natural, problems, quarterNotes, filings: all, lists, held };
  }

  /**
   * What one request counts from, read once: invoices to clients, every Ledger expense (the supplier's invoice) with the
   * debit that paid it, the autónomo's debits no invoice stands behind, and the owner's word.
   */
  function context(cash: CashflowInput, extra: readonly Filing[] = [], without: Period | null = null) {
    const facts = new Map(cash.subscriptions.map(row => [row.id, row]));
    const paidBy = new Map<string, { account: string; id: string; minor: string; currency: string; date: string }>();
    const debits: VatDebit[] = [];
    // Costs for IRPF outside IVA (RETA, bank fees): «IRPF» reads them from the same context.
    const outside: VatDebit[] = [];
    const accountTitles = new Map<string, string>();
    for (const row of cash.operations) {
      accountTitles.set(row.account, row.accountTitle);
      const link = row.expense as { projectId: string; expenseId: string } | null;
      // A linked debit in any currency is the invoice's payment; only an EUR one gives a base.
      // Its day is read from the operation each time (tax audit item 3): the stored link is not rewritten.
      if (link && row.minor.startsWith("-")) paidBy.set(invoiceId(link), { account: row.account, id: row.id, minor: abs(row.minor), currency: row.currency, date: row.date });
      const subscription = row.subscription ? facts.get(row.subscription.id) : undefined;
      const reason = vatDebitReason(row, subscription);
      if (reason) debits.push({ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency, description: row.description,
        reason, reimbursed: Boolean(subscription?.reimbursedBy) });
      const cost = reason ? null : irpfOutsideVatReason(row, subscription);
      if (cost) outside.push({ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency, description: row.description,
        reason: cost, reimbursed: Boolean(subscription?.reimbursedBy) });
    }
    const raw = new Map(deps.expenses.all().map(row => [invoiceId({ projectId: row.projectId, expenseId: row.id }), row]));
    const expenses: VatExpense[] = [...raw.entries()].map(([id, row]) => ({ projectId: row.projectId, expenseId: row.id, supplier: row.supplier,
      basis: row.basis, vat: row.vat ?? null, date: row.date, currency: row.currency, minor: row.minor, category: row.category,
      // The owner's devengo rate of an invoice in another currency (art. 79.Once LIVA), recorded by the expense form.
      ...row.currency !== "EUR" && row.fx ? { fx: row.fx } : {}, debit: paidBy.get(id) ?? null }));
    const matched = matchDebits(expenses, debits);
    const invoices = new Map(store.invoices.all().map(row => [invoiceId(row), row]));
    const counted = sales(extra, without);
    // IVA counts each purchase in the period the filings give it (review 3), none while a provisional list holds it back
    // (review 4); IRPF reads the natural dates.
    // A purchase's own day for IVA is the day its IVA is borne: a domestic invoice received later — the day of receipt
    // (art. 99.Cuatro LIVA, tax audit item 6).
    const placed = <T extends { date: string }>(rows: readonly T[], id: (row: T) => string, day: (row: T) => string = row => row.date) => rows.flatMap(row => {
      const date = placePurchase(id(row), day(row), counted.lists, counted.held);
      return date === null ? [] : [{ ...row, date }];
    });
    const vatExpenses = placed(matched.expenses, row => row.expenseId, row => purchaseDay(row.expenseId, row, counted.lists));
    const vatDebits = placed(matched.debits, row => row.id);
    // 349 (key I) places a purchase by its own filings: where that differs from 303, its form is counted apart.
    const by349 = new Map<string, { date: string; late?: { year: number; quarter: number } } | null>();
    for (const [id, date] of [...matched.expenses.map(row => [row.expenseId, row.date]), ...matched.debits.map(row => [row.id, row.date])]) {
      const for349 = placePurchase349(id, date, counted.lists);
      if (for349?.late || (for349?.date ?? null) !== placePurchase(id, date, counted.lists)) by349.set(id, for349);
    }
    return { ...counted, ...matched, vatExpenses, vatDebits, by349, outside, accountTitles, raw, invoices, investment: capitalGoods(raw),
      decisions: new Map(store.suppliers.all().map(row => [row.key, row])),
      filed: filedVat(), residence: store.residence.all(), activityFrom: cash.regime.startsOn };
  }
  type Context = ReturnType<typeof context>;

  /** A client's card as IVA reads it: country, type, address. */
  function clientCard(clientId: string) {
    if (!tableExists(db, "ledger_registry_records")) return null;
    const row = db.prepare("SELECT body FROM ledger_registry_records WHERE kind='client' AND id=?").get(clientId);
    if (!row) return null;
    const body = JSON.parse(String(row.body)) as Record<string, unknown>;
    const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
    return { country: text(body.country), taxKind: text(body.taxKind) as VatClient["taxKind"], address: text(body.address) };
  }

  /**
   * The expenses the owner's fixed-asset register made capital goods (art. 108 LIVA; tax audit of 10.12.2026, item 8):
   * tangible, from an expense, worth 3 005,06 € at least («inferior a quinientas mil pesetas» is not one) — the full price
   * without IVA, the expense's base, not the business share the asset's cost is (review of report C, item 2). A read.
   */
  function capitalGoods(expenses: ReadonlyMap<string, { vat?: { baseMinor: string } | null }>): ReadonlySet<string> {
    if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_irpf_assets'").get()) return new Set();
    return new Set(db.prepare("SELECT body FROM ledger_irpf_assets").all().flatMap(row => {
      const asset = fixedAsset.safeParse(JSON.parse(String(row.body))).data;
      if (!asset?.source || asset.intangible) return [];
      const id = invoiceId(asset.source);
      return BigInt(expenses.get(id)?.vat?.baseMinor ?? asset.costMinor) >= 300506n ? [id] : [];
    }));
  }

  function declarations(year: number): FiledDeclaration[] {
    const results = new Map(store.filed.all().map(row => [row.declarationId, row]));
    const payments = archivePayments(db);
    return archiveDeclarations(db).flatMap(row => {
      if (row.year !== year || row.quarter === null || (row.model !== "303" && row.model !== "130")) return [];
      const result = results.get(row.id);
      return [{ declarationId: row.id, model: row.model, quarter: row.quarter,
        payments: payments.filter(payment => payment.declarationId === row.id).map(payment => payment.minor),
        result: result ? { resultMinor: result.resultMinor, pendingMinor: result.pendingMinor } : null }];
    });
  }

  function filedVat(): FiledVat[] {
    const results = new Map(store.filed.all().map(row => [row.declarationId, row]));
    return archiveDeclarations(db).flatMap(row => {
      const result = results.get(row.id);
      return row.model === "303" && row.quarter !== null && result
        ? [{ year: row.year, quarter: row.quarter, resultMinor: result.resultMinor, pendingMinor: result.pendingMinor,
          ...result.outcome ? { outcome: result.outcome } : {} }] : [];
    });
  }

  const filedPeriods = openFiledPeriods(db);
  /** The day the archive document of a declaration carries; `null` — none known. */
  function documentDay(declarationId: string): string | null {
    // K3d-6a: a declaration counted before its transaction — its document is in the archive already.
    const coming = pendingDocument(declarationId);
    const row = coming ? db.prepare("SELECT json_extract(body, '$.issuedOn') AS day FROM ledger_tax_archive WHERE id=?").get(coming)
      : db.prepare(`SELECT json_extract(doc.body, '$.issuedOn') AS day FROM ledger_tax_archive d
      JOIN ledger_tax_archive doc ON doc.id = json_extract(d.body, '$.documentId') WHERE d.id=?`).get(declarationId);
    return typeof row?.day === "string" ? row.day : null;
  }
  const waitingDeclarations = () => archiveDeclarations(db).filter(row => (row.model === "303" || row.model === "349") && row.quarter !== null)
    .sort((a, b) => a.year - b.year || a.quarter! - b.quarter!);
  type ProvisionalList = { period: { model: Model; year: number; quarter: number }; record: Omit<Parameters<typeof filedPeriods.add>[0], "value">;
    value: unknown; documents: number; declarationId: string };
  /**
   * A declaration of 303 or 349 in the AEAT archive whose filing is not recorded (review 4 of the K1 audit): the quarter's
   * documents at this moment are its provisional list, the archive document's day its day (reading only; `only` — one
   * declaration).
   */
  async function prepareProvisional(only: string): Promise<ProvisionalList[]> {
    const lists: ProvisionalList[] = [];
    for (const row of waitingDeclarations().filter(item => item.id === only)) {
      const period = { model: row.model as Model, year: row.year, quarter: row.quarter! };
      const ctx = await current();
      if (ctx.filings.some(filing => samePeriod(filing, period))) continue;
      const day = documentDay(row.id);
      const end = lastDay(`${period.year}-${String(period.quarter * 3).padStart(2, "0")}`);
      const documents = candidates(ctx, period.model, period.year, period.quarter).map(document => document.key).sort();
      const record = { ...period, at: new Date().toISOString(), reason: "declaration" as const,
        filedOn: day !== null && day > end ? day : null, documents, provisional: true as const };
      const extra: Filing = { ...period, documents: new Set(documents), record: { ...record, value: null }, derived: false, provisional: true, view: null as never };
      const view = liveQuarterFrom(context(await input_(), [extra]), period.year, period.quarter);
      lists.push({ period, record, value: period.model === "303" ? view : view.form349, documents: documents.length, declarationId: row.id });
    }
    return lists;
  }
  /** Writes prepared lists, once each; inside the caller's transaction. How many were written. */
  function commitProvisional(lists: readonly ProvisionalList[], reason: "migration" | null = null) {
    return journalWrite(db, { actor: "ledger", at: new Date().toISOString(), reason }, () => lists.filter(list => {
      if (!filedPeriods.add({ ...list.record, value: list.value } as Parameters<typeof filedPeriods.add>[0])) return false;
      store.record("ledger", "provisionalFiling", { ...list.period, filedOn: list.record.filedOn, documents: list.documents, declarationId: list.declarationId });
      return true;
    }).length);
  }
  /** The documents a filing of the quarter holds, by the day on the form; refused when it is recorded or not possible. */
  /** Every document a quarter's filing of the model can hold, as Ledger places it in `ctx`, by its own day. */
  function candidates(ctx: Context, model: Model, year: number, quarter: number) {
    // Each row's own day: a correction's day, not the corrected invoice's; a purchase's own date.
    const natural = new Map(ctx.natural.map(({ sale }) => [`sale:${sale.id}`, sale.date]));
    for (const row of ctx.expenses) natural.set(`purchase:${row.expenseId}`, purchaseDay(row.expenseId, row, ctx.lists));
    for (const row of ctx.debits) natural.set(`purchase:${row.id}`, row.date);
    const live = liveQuarterFrom(ctx, year, quarter);
    // A sale of an earlier filed period its 303 did not hold is that period's, not a document of this filing.
    const rows = model === "303" ? live.rows.filter(row => row.form !== "349" && !row.late303) : rows349(ctx, live, year, quarter).filter(in349);
    const seen = new Set<string>();
    return rows.flatMap(row => {
      const key = rowKey({ kind: row.kind, id: row.form === "349" ? row.id.replace(/:349$/u, "") : row.id });
      if (seen.has(key)) return [];
      seen.add(key);
      const vat = row.kind === "sale" ? row.outputMinor : row.deductibleMinor;
      return [{ key, date: natural.get(key) ?? row.date, title: row.title, baseMinor: row.baseMinor, vatMinor: vat }];
    }).sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  }

  /**
   * The documents a filing of the quarter holds, by the day on the form; refused when it is recorded or not possible.
   * `ctx` counts the quarter without its provisional list, `provisional` — that list when there is one.
   */
  function filingPlan(ctx: Context, input: { model: "303" | "349"; year: number; quarter: number; filedOn: string | null }, provisional: Filing | null) {
    const { model, year, quarter, filedOn } = input;
    if (ctx.filings.some(row => row.model === model && row.year === year && row.quarter === quarter)) {
      throw new SpainTaxError("conflict", `Подача ${model} за ${["I", "II", "III", "IV"][quarter - 1]} квартал ${year} уже записана.`);
    }
    const end = lastDay(`${year}-${String(quarter * 3).padStart(2, "0")}`);
    if (filedOn !== null && filedOn <= end) throw new SpainTaxError("invalid", "Дата подачи — после конца квартала.");
    if (filedOn !== null && filedOn > deps.today()) throw new SpainTaxError("invalid", "Дата подачи позже сегодняшней.");
    const documents = candidates(ctx, model, year, quarter);
    // Within the quarter a document is before any filing — unless it came after the declaration entered the archive (the
    // provisional list lacks it): then the owner says. After the quarter the day on the form decides, the owner on that day.
    const side = (row: { key: string; date: string }) => row.date <= end ? provisional && !provisional.documents.has(row.key) ? "choose" : "in"
      : filedOn === null || row.date === filedOn ? "choose" : row.date < filedOn ? "in" : "out";
    const included = documents.filter(row => side(row) === "in");
    const excluded = documents.filter(row => side(row) === "out");
    const choose = documents.filter(row => side(row) === "choose");
    const token = createHash("sha256").update(JSON.stringify(["filing-v1", model, year, quarter, filedOn,
      documents.map(row => [row.key, side(row), row.baseMinor, row.vatMinor])])).digest("hex");
    return { model, year, quarter, filedOn, included, excluded, choose, token };
  }

  /** The quarter's provisional list of the model, if it has one, and the context that counts the quarter without it. */
  async function planContext(input: Period & { model: Model }) {
    const provisional = (await current()).filings.find(row => samePeriod(row, input) && row.provisional) ?? null;
    return { provisional, ctx: provisional ? context(await input_(), [], input) : await current() };
  }

  /**
   * A quarter as 303 and 349 give it (review 3 of the K1 audit): a filed 303 as recorded, what its list does not hold or
   * what changed since listed apart; 349 from its own filing, or live while 349 is not filed.
   */
  function quarterFrom(ctx: Context, year: number, quarter: number, withBooks = true): VatQuarterView {
    const own = sourced(quarterAsFiled(ctx, year, quarter, withBooks));
    return own;
  }
  /** Where the quarter's amounts come from, said in the answer (K2b, stage 2). */
  function sourced(view: VatQuarterView & { filed303?: boolean }): VatQuarterView {
    const { filed303, ...rest } = view;
    return filed303 ? { ...rest, source: "calculation", sourceReason: "filed", calculationRows: [], calculationParts: [] }
      : { ...rest, source: rest.source ?? "calculation", sourceReason: rest.source === "books" ? null : "outside", calculationRows: rest.calculationRows ?? [],
        calculationParts: rest.calculationParts ?? [] };
  }
  function quarterAsFiled(ctx: Context, year: number, quarter: number, withBooks: boolean): VatQuarterView & { filed303?: boolean } {
    const live = liveQuarterFrom(ctx, year, quarter, withBooks);
    const of = (model: "303" | "349") => ctx.filings.find(row => row.model === model && row.year === year && row.quarter === quarter);
    const f303 = of("303");
    const f349 = of("349");
    let view = live;
    if (f303) {
      const result = ctx.filed.find(row => row.year === year && row.quarter === quarter)?.resultMinor ?? null;
      const unlisted = ownRows(ctx, year, quarter).filter(row => !f303.documents.has(rowKey(row)));
      // A provisional list holds what it lacks — but a correction made after the archive document's day is in its own period.
      // A recorded list: a sale it lacks is corrected by an autoliquidación of this period (review 5), the rest counts later.
      const omitted = new Set(ctx.sales.filter(sale => sale.late303 && sale.late303.year === year && sale.late303.quarter === quarter).map(sale => `sale:${sale.id}`));
      const outside = f303.provisional ? unlisted.filter(row => ctx.held.has(rowKey(row))) : unlisted.filter(row => !omitted.has(rowKey(row)));
      const complementary = f303.provisional ? [] : unlisted.filter(row => omitted.has(rowKey(row)));
      const moved = f303.provisional ? unlisted.filter(row => !ctx.held.has(rowKey(row))) : [];
      // The composition after a rectificativa: its documents are filed, said with the rectificativa, not as changes.
      const amended = (f303.amendments ?? []).map(item => ({ filedOn: item.filedOn, resultMinor: item.resultMinor,
        rows: live.rows.filter(row => row.form !== "349" && item.documents.includes(rowKey(row))) }));
      view = applyFiledVat(live, { at: f303.record.at, view: f303.view as VatQuarterView, reason: f303.record.reason, filedResultMinor: result,
        outside, complementary, amended, recorded: !f303.derived && !f303.provisional,
        ...f303.provisional ? { provisional: { documentOn: f303.record.filedOn ?? null, moved } } : {} });
    }
    const form349 = f349 ? f349.view as VatQuarterView["form349"] : live.form349;
    const withForm = form349 === view.form349 ? view : { ...view, form349 };
    // A declaration in the archive waiting for the owner's record: said on the quarter, as on every screen using its figure.
    const recorded = [f303, f349].flatMap(row => (row?.amendments ?? []).map(item => ({ model: item.model, n: item.n, filedOn: item.filedOn,
      resultMinor: item.resultMinor, documents: item.documents.length })));
    const withAmendments = recorded.length ? { ...withForm, amendments: recorded } : withForm;
    const waiting = [f303, f349].flatMap(row => row?.provisional ? [row.model] : []);
    const marked = f303 ? { ...withAmendments, filed303: true } : withAmendments;
    return waiting.length ? { ...marked, unconfirmed: waiting, issues: [...withAmendments.issues, ...waiting.map(model =>
      `${model} за ${["I", "II", "III", "IV"][quarter - 1]} квартал ${year}: в архиве AEAT есть декларация, подача не записана — подтвердите состав в «Подаче декларации».`)] } : marked;
  }

  /**
   * What provisional lists hold that goes to this quarter if the owner's record says the filed form did not have it
   * (review 5): one group per holding quarter, with its base and IVA.
   */
  function heldInto(ctx: Context, year: number, quarter: number) {
    const groups = new Map<string, { home: { year: number; quarter: number }; keys: Set<string> }>();
    for (const [key, { home, target }] of ctx.held) {
      if (target.year !== year || target.quarter !== quarter) continue;
      const id = `${home.year}:${home.quarter}`;
      const group = groups.get(id) ?? { home, keys: new Set<string>() };
      group.keys.add(key);
      groups.set(id, group);
    }
    return [...groups.values()].sort((a, b) => a.home.year - b.home.year || a.home.quarter - b.home.quarter).map(({ home, keys }) => {
      const rows = ownRows(ctx, home.year, home.quarter).filter(row => keys.has(rowKey(row)));
      const base = rows.reduce((sum, row) => sum + BigInt(row.baseMinor), 0n);
      const vat = rows.reduce((sum, row) => sum + BigInt(row.kind === "sale" ? row.outputMinor : row.deductibleMinor), 0n);
      const period = `${["I", "II", "III", "IV"][home.quarter - 1]} квартал ${home.year}`;
      return { home, count: keys.size, period,
        text: `Удержано до записи подачи 303 за ${period} — ${keys.size}, база ${euro(base.toString())}, IVA ${euro(vat.toString())}: если не вошло в поданную форму, `
          + "после записи подачи будет учтено в этом квартале." };
    });
  }

  /** The rows of a quarter's own documents, before any filing moves them: the candidates of its filing. */
  function ownRows(ctx: Context, year: number, quarter: number) {
    const sales = ctx.natural.map(({ sale, origin }) => ({ ...sale, date: origin?.date ?? sale.date }));
    return vatQuarter({ year, quarter, sales, expenses: ctx.expenses, debits: ctx.debits, decisions: ctx.decisions,
      invoices: ctx.invoices, filed: ctx.filed, residence: ctx.residence, activityFrom: ctx.activityFrom, investment: ctx.investment }).rows;
  }

  /**
   * K2b, stage 2: the record books' IVA of a quarter its 303 is not filed for (no list, provisional or recorded) — the
   * documents of the same context, the derivation that posts them; counted once per context. `null` — the calculation's
   * own count (a filed quarter keeps its composition; the books not wired).
   */
  const booksByContext = new WeakMap<Context, ReadonlyMap<string, ReadonlyMap<string, BookVat>>>();
  function booksFor(ctx: Context, year: number, quarter: number): ReadonlyMap<string, BookVat> | null {
    if (!vatBooks || ctx.filings.some(row => row.model === "303" && row.year === year && row.quarter === quarter)) return null;
    const periods = booksByContext.get(ctx) ?? vatOfBooks(vatBooks(bookContextOf(ctx), deps.today()));
    booksByContext.set(ctx, periods);
    return periods.get(`${year}:${quarter}`) ?? new Map();
  }

  function liveQuarterFrom(ctx: Context, year: number, quarter: number, withBooks = true): VatQuarterView {
    const books = withBooks ? booksFor(ctx, year, quarter) : null;
    const view = vatQuarter({ year, quarter, sales: ctx.sales, expenses: ctx.vatExpenses, debits: ctx.vatDebits, decisions: ctx.decisions,
      invoices: ctx.invoices, filed: ctx.filed, residence: ctx.residence, activityFrom: ctx.activityFrom, investment: ctx.investment, ...books ? { books } : {} });
    const months = [quarter * 3 - 2, quarter * 3].map(month => String(month).padStart(2, "0"));
    // The client's money the register holds unallocated at the quarter's end, from the events by then (small slices 4 and 6):
    // one note — an advance or a refund, the accountant's question. Spanish clients only: no IVA question otherwise.
    const accrual = incomeCriterionOf(db, year) === "accrual";
    const excess = clientExcess(db, lastDay(`${year}-${months[1]}`)).filter(row => row.domestic)
      .map(row => excessNote({ ...row, accrual }, quarterEndLabel(year, quarter)));
    const held = heldInto(ctx, year, quarter);
    const problems = [...ctx.problems, ...excess, ...ctx.quarterNotes.filter(note => note.year === year && note.quarter === quarter).map(note => note.text),
      ...held.map(group => group.text)];
    // Small slice 19: a doubt about the owner's explicit mark («отдельным платежом», no client payment in sight) — said
    // among the findings, but the quarter is counted in full by that mark: it never makes the estimate incomplete.
    const doubts = separateFindings(db, deps.expenses.all(), year, quarter);
    const monthly = monthly349(ctx, year, quarter);
    const counted = ctx.by349.size ? { ...view, form349: form349Of(rows349(ctx, view, year, quarter)) } : view;
    const withProblems = problems.length ? { ...counted, complete: false, issues: [...counted.issues, ...problems, ...doubts] }
      : doubts.length ? { ...counted, issues: [...counted.issues, ...doubts] } : counted;
    const withMonthly = monthly ? { ...withProblems, issues: [...withProblems.issues, monthly] } : withProblems;
    // K2b, stage 2: what of a quarter reading the books the calculation still counts on its own (named, not switched).
    const parts = books ? [...ctx.by349.size ? ["form349_placement" as const] : [], ...monthly ? ["monthly349" as const] : [], ...held.length ? ["held" as const] : []] : [];
    return { ...withMonthly, calculationParts: parts };
  }

  /**
   * The rows 349 counts in a quarter. Where its filings place a purchase apart from 303 (review 4): the sales as placed,
   * the purchases by 349's own periods — an operation its filed 349 did not hold marked for a complementaria there.
   */
  function rows349(ctx: Context, view: VatQuarterView, year: number, quarter: number): VatRow[] {
    if (!ctx.by349.size) return view.rows.filter(row => row.form !== "303");
    const date = (id: string, own: string) => ctx.by349.has(id) ? ctx.by349.get(id)?.date ?? null : placePurchase(id, own, ctx.lists);
    const expenses = ctx.expenses.flatMap(row => { const at = date(row.expenseId, row.date); return at === null ? [] : [{ ...row, date: at }]; });
    const debits = ctx.debits.flatMap(row => { const at = date(row.id, row.date); return at === null ? [] : [{ ...row, date: at }]; });
    const purchases = vatQuarter({ year, quarter, sales: [], expenses, debits, decisions: ctx.decisions, invoices: ctx.invoices, filed: ctx.filed,
      residence: ctx.residence, activityFrom: ctx.activityFrom, investment: ctx.investment }).rows.filter(row => row.kind === "purchase").map(row => {
      const late = ctx.by349.get(row.expense?.expenseId ?? row.id)?.late;
      return late ? { ...row, late } : row;
    });
    return [...view.rows.filter(row => row.kind === "sale" && row.form !== "303"), ...purchases];
  }

  /**
   * 349 is monthly once the EU operations of the quarter or of any of the four before it exceed 50 000 € without IVA
   * (RIVA art. 81, tax audit 22): a warning only — Ledger keeps showing the quarter, the owner's gestoría decides. Only
   * the deliveries and the services rendered count (key S; tax audit of 10.12.2026, item 10 — AEAT, Manual IVA 2026: «las
   * entregas de bienes y prestaciones de servicios»): a service bought from the EU (key I) is shown, not counted.
   */
  function monthly349(ctx: Context, year: number, quarter: number) {
    for (let back = 0; back <= 4; back++) {
      const index = year * 4 + quarter - 1 - back;
      const at = { year: Math.floor(index / 4), quarter: index % 4 + 1 };
      const rows = vatQuarter({ year: at.year, quarter: at.quarter, sales: ctx.sales, expenses: ctx.vatExpenses, debits: ctx.vatDebits, decisions: ctx.decisions,
        invoices: ctx.invoices, filed: ctx.filed, residence: ctx.residence, activityFrom: ctx.activityFrom, investment: ctx.investment }).form349.rows.filter(row => row.key === "S");
      const total = rows.reduce((sum, row) => sum + BigInt(row.baseMinor), 0n);
      if (total > 5_000_000n) {
        const digits = total.toString();
        const euros = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, "\u00a0");
        return `349 подаётся помесячно: операции ЕС в ${["I", "II", "III", "IV"][at.quarter - 1]} квартале ${at.year} — ${euros},${digits.slice(-2)}\u00a0€ `
          + "без IVA, больше 50 000 € (ст. 81 RIVA). Ledger показывает квартал, а сроки в календаре и радаре не изменены — "
          + "периоды и сроки помесячной подачи сверьте с gestoría.";
      }
    }
    return null;
  }

  /** The supplier hint: from an invoice of the same supplier the owner decided, otherwise from its description. */
  function hintFor(ctx: Context, description: string): SupplierView["hint"] {
    const brand = supplierBrand(description);
    const viaExpense = brand ? ctx.expenses.flatMap(row => {
      const decision = ctx.invoices.get(invoiceId(row));
      return decision?.country && (supplierBrand(decision.supplierName) === brand || supplierBrand(row.supplier) === brand) ? [decision] : [];
    })[0] : undefined;
    if (viaExpense?.country) {
      const place = viaExpense.country === "ES" ? "es" : isEuCountry(viaExpense.country) ? "eu" : "non_eu";
      return { place, country: place === "es" ? null : viaExpense.country,
        reason: `По счёту «${viaExpense.supplierName}» (${viaExpense.country}) — проверьте.` };
    }
    return supplierHint(description);
  }

  function openQuarters(cash: CashflowInput): OpenVat[] {
    const today = cash.today;
    const ctx = fresh(today) ?? remember(today, context(cash));
    const filed = new Map(ctx.filed.map(row => [`${row.year}-${row.quarter}`, row.resultMinor]));
    const from = ctx.activityFrom;
    const now = quartersUpTo(today, 0)[0];
    const quarters = quartersUpTo(today).filter(({ year, quarter }) => !from || (year === now.year && quarter === now.quarter)
      || periodFor(year, quarter * 3, "quarterly").through >= from)
      .map(({ year, quarter }) => {
        const view = quarterFrom(ctx, year, quarter);
        const unconfirmed = ctx.filings.some(row => row.model === "303" && row.year === year && row.quarter === quarter && row.provisional);
        const held = heldInto(ctx, year, quarter).map(group => `без ${group.count} ${group.count === 1 ? "документа" : "документов"}, удержанн${group.count === 1 ? "ого" : "ых"} `
          + `до записи подачи 303 за ${group.period}`);
        return { year, quarter, estimate: view.rows.length ? envelopeVat(view) : null, filedMinor: filed.get(`${year}-${quarter}`) ?? null,
          ...unconfirmed ? { unconfirmed } : {}, ...held.length ? { held: held.join("; ") } : {} };
      });
    // «As soon as possible» is today in Madrid, as everywhere in K1 (review 7): the line does not slip into the next month.
    return [...openVat({ today, quarters }), ...rectificativas(ctx, ledgerDay())];
  }

  /**
   * Sales a filed 303 did not hold, for one model and period (review 6): what a rectificativa (349: a complementaria) of
   * that period files — each with its base and quota as Ledger counts it.
   */
  function amendmentDocuments(ctx: Context, model: Model, year: number, quarter: number) {
    const views = new Map<string, VatQuarterView>();
    const viewOf = (date: string) => {
      const at = quarterOf(date);
      const key = `${at.year}:${at.quarter}`;
      if (!views.has(key)) views.set(key, liveQuarterFrom(ctx, at.year, at.quarter));
      return { view: views.get(key)!, ...at };
    };
    const natural = new Map(ctx.natural.map(({ sale }) => [sale.id, sale.date]));
    const documents: { key: string; date: string; title: string; baseMinor: string; vatMinor: string }[] = [];
    const same = (late?: { year: number; quarter: number }) => late?.year === year && late.quarter === quarter;
    for (const sale of ctx.sales) {
      if (model === "303" ? !same(sale.late303) || sale.form === "349" : !same(sale.late)) continue;
      const row = viewOf(sale.date).view.rows.find(item => item.kind === "sale" && item.id === sale.id);
      if (!row) continue;
      const id = sale.id.replace(/:349$/u, "");
      documents.push({ key: `sale:${id}`, date: sale.late303?.date ?? natural.get(id) ?? sale.date, title: row.title, baseMinor: row.baseMinor,
        vatMinor: model === "303" ? row.outputMinor : "0" });
    }
    if (model === "349") {
      const own = new Map([...ctx.expenses.map(row => [row.expenseId, row.date] as const), ...ctx.debits.map(row => [row.id, row.date] as const)]);
      for (const [id, at] of ctx.by349) {
        if (!at || !same(at.late)) continue;
        const { view, year: y, quarter: q } = viewOf(at.date);
        const row = rows349(ctx, view, y, q).find(item => item.kind === "purchase" && (item.expense?.expenseId ?? item.id) === id);
        if (row) documents.push({ key: `purchase:${id}`, date: own.get(id) ?? at.date, title: row.title, baseMinor: row.baseMinor, vatMinor: "0" });
      }
    }
    return documents.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  }

  /** What a rectificativa of the period would file now, refused when there is no filing to correct or nothing to file. */
  function amendmentPlan(ctx: Context, input: { model: Model; year: number; quarter: number }) {
    const { model, year, quarter } = input;
    const period = `${["I", "II", "III", "IV"][quarter - 1]} квартал ${year}`;
    const filing = ctx.filings.find(row => samePeriod(row, input));
    if (!filing || filing.provisional) throw new SpainTaxError("conflict", `Подача ${model} за ${period} не записана: сначала запишите подачу.`);
    const documents = amendmentDocuments(ctx, model, year, quarter);
    if (!documents.length) throw new SpainTaxError("conflict", `За ${period} по ${model} подавать нечего.`);
    const quotaMinor = documents.reduce((sum, row) => sum + BigInt(row.vatMinor), 0n).toString();
    const token = createHash("sha256").update(JSON.stringify(["amend-v1", model, year, quarter, documents.map(row => [row.key, row.baseMinor, row.vatMinor])]))
      .digest("hex");
    return { model, year, quarter, documents, quotaMinor, token, filing };
  }

  /** A correction of a recorded rectificativa: refused when it does not exist or the day is not possible. */
  function amendmentFix(input: { model: Model; year: number; quarter: number; n: number; filedOn: string; resultMinor: string | null }) {
    const was = filedPeriods.amendments().find(row => samePeriod(row, input) && row.n === input.n);
    if (!was) throw new SpainTaxError("not_found", "Такой записанной rectificativa нет.");
    const end = lastDay(`${input.year}-${String(input.quarter * 3).padStart(2, "0")}`);
    if (input.filedOn <= end) throw new SpainTaxError("invalid", "Дата подачи — после конца квартала.");
    if (input.filedOn > deps.today()) throw new SpainTaxError("invalid", "Дата подачи позже сегодняшней.");
    if (input.model === "349" && input.resultMinor !== null) throw new SpainTaxError("invalid", "У complementaria 349 результата к уплате нет.");
    const before = { filedOn: was.filedOn, resultMinor: was.resultMinor };
    const after = { filedOn: input.filedOn, resultMinor: input.resultMinor };
    const token = createHash("sha256").update(JSON.stringify(["amend-fix-v1", input.model, input.year, input.quarter, input.n, before, after])).digest("hex");
    // A result of 0 or «a devolver» leaves no obligation (review 7, 8): the owner's word on its payment goes with it, said in
    // the preview (review 8 of the K1 audit, 2).
    const gone = input.model === "303" && after.resultMinor !== null && BigInt(after.resultMinor) <= 0n;
    const word = gone ? openTaxLinks(db).all().find(row => row.obligation === `303r:${input.year}:${input.quarter}:${input.n}`) : undefined;
    const what = !word ? null : "debits" in word ? "выбранное списание" : word.mark === "paid_elsewhere" ? "«оплачено иначе»" : "«не оплачено»";
    const warning = what === null ? null : `Слово владельца об оплате этой rectificativa (${what}) перестанет действовать: обязательства не будет.`
      + (word && "debits" in word ? " Списание снова свободно и может стать кандидатом других сроков — проверьте их после исправления." : "");
    return { model: input.model, year: input.year, quarter: input.quarter, n: input.n, before, after, token,
      unchanged: before.filedOn === after.filedOn && before.resultMinor === after.resultMinor, warning };
  }

  /**
   * The rectificativas of 303 as obligations of the one distribution of tax payments (review 6): the quota of what a filed
   * 303 did not hold, due as soon as possible (today); a rectificativa recorded filed, by its result (or its quota) and day.
   */
  function rectificativas(ctx: Context, today: string): OpenVat[] {
    const result: OpenVat[] = [];
    const name = (year: number, quarter: number) => `IVA 303 · ${["I", "II", "III", "IV"][quarter - 1]} квартал ${year} — autoliquidación rectificativa`;
    const periods = new Map<string, { year: number; quarter: number }>();
    for (const sale of ctx.sales) if (sale.late303) periods.set(`${sale.late303.year}:${sale.late303.quarter}`, sale.late303);
    for (const { year, quarter } of [...periods.values()].sort((a, b) => a.year - b.year || a.quarter - b.quarter)) {
      const filing = ctx.filings.find(row => row.model === "303" && row.year === year && row.quarter === quarter);
      const quota = amendmentDocuments(ctx, "303", year, quarter).reduce((sum, row) => sum + BigInt(row.vatMinor), 0n);
      if (!filing || quota <= 0n) continue;
      const opensOn = filing.record.filedOn ?? filing.record.at.slice(0, 10);
      // The number the record will take (review 7): one key for the obligation before and after «подана».
      const n = filedPeriods.amendments().filter(item => item.model === "303" && item.year === year && item.quarter === quarter).length + 1;
      result.push({ year, quarter, dueOn: today, current: false, minor: quota.toString(), filed: false, rectificativa: { n, opensOn: opensOn < today ? opensOn : today },
        label: `${name(year, quarter)}: ${euro(quota.toString())} · возможна надбавка за просрочку — ст. 27 LGT, уточнить у бухгалтера` });
    }
    for (const item of filedPeriods.amendments()) {
      if (item.model !== "303") continue;
      const minor = item.resultMinor ?? item.quotaMinor;
      if (BigInt(minor) <= 0n) continue;
      result.push({ year: item.year, quarter: item.quarter, dueOn: item.filedOn, current: false, minor, filed: item.resultMinor !== null,
        rectificativa: { n: item.n, opensOn: item.filedOn }, label: `${name(item.year, item.quarter)} подана ${dayText(item.filedOn)}: ${euro(minor)}` });
    }
    return result;
  }

  const input = () => cashflowInput(deps.cashflow);
  const input_ = input;
  // The context is counted again only when the data changed (any write on the plugin's database, as the subscriptions
  // cache does) or the day turned: «Обзор» opened again reuses it.
  const version = () => dataVersion(db);
  let cached: { version: string; today: string; ctx: Context } | undefined;
  const fresh = (today: string) => cached && cached.version === version() && cached.today === today ? cached.ctx : null;
  function remember(today: string, ctx: Context) {
    cached = { version: version(), today, ctx };
    return ctx;
  }
  async function current() {
    const today = deps.today();
    return fresh(today) ?? remember(today, context(await input()));
  }
  const inYear = (year: number) => (row: { date: string }) => row.date.startsWith(`${year}-`);
  // «IRPF» binds its deductions model once it opens: the reconciliation's 130 estimate then uses it as «Кешфлоу» does.
  let targetExtras: CashflowSourceDeps["targetExtras"];
  // The books' derivation, bound by the composition (K2b, stage 2); absent — 303 is the calculation's own count.
  let vatBooks: VatBooks | undefined;
  /** The documents the record books count from (K2a, review 1) — never a sum of 303. */
  function bookContextOf(ctx: Context) {
    // Ledger invoices (`manual:…`) the books read from the invoices themselves.
    return { lists: ctx.lists, documentSales: ctx.natural.filter(row => !row.sale.id.startsWith("manual:")).map(row => row.sale),
      expenses: ctx.expenses, debits: ctx.debits, outside: ctx.outside, decisions: ctx.decisions, invoices: ctx.invoices, activityFrom: ctx.activityFrom, investment: ctx.investment };
  }

  return {
    /** What «IRPF» counts from: the purchases of the context, read once per data version and day. */
    async purchases(cash?: CashflowInput) {
      const ctx = cash ? fresh(cash.today) ?? remember(cash.today, context(cash)) : await current();
      // `natural` — every sale once, at its own date (and a correction with the date of the invoice it corrects): IRPF by devengo.
      return { expenses: ctx.expenses, debits: ctx.debits, outside: ctx.outside, decisions: ctx.decisions, invoices: ctx.invoices, sales: ctx.sales,
        natural: ctx.natural as readonly { sale: VatSale; origin?: { date: string } }[],
        activityFrom: ctx.activityFrom, investment: ctx.investment, accountTitles: ctx.accountTitles as ReadonlyMap<string, string> };
    },
    async quarter(year: number, quarter: number) {
      return quarterFrom(await current(), year, quarter);
    },
    /**
     * The IVA line of «Налоги» on «Обзор» for today's quarter alone, when the one distribution of tax payments is not at
     * hand (`taxState` gives the settled line of every open quarter).
     */
    envelopeLine(cash: CashflowInput) {
      return openVatLine(openQuarters(cash).filter(row => row.current));
    },
    /** Today's 303 and the earlier ones not paid yet (across the turn of the quarter and the year). */
    openQuarters,
    /**
     * The documents the record books count from (K2a, review 1) — never a sum of 303: the filings' lists (placement), the
     * invoices of month calculations and of MacTower as their documents say, the Ledger expenses with the debit paying each
     * (one purchase, one document), the autónomo debits no invoice stands behind, the costs outside IVA, the owner's word.
     */
    async bookContext() {
      return bookContextOf(await current());
    },
    /** K2b, stage 2: the books' derivation (wired once «IRPF» opens its store) — 303 of an open quarter reads it. */
    useVatBooks(read: VatBooks) {
      vatBooks = read;
    },
    /** The quarter as the calculation counts it on its own, without the books: the transition's former selection. */
    async formerQuarter(year: number, quarter: number) {
      return quarterFrom(await current(), year, quarter, false);
    },
    /**
     * A filing of 303 or 349 before it is recorded (review 3 of the K1 audit): every document of the quarter as Ledger
     * places it now, sorted by the day on the form — before it «вошло», after it «не вошло», on it (or, without the
     * day, every one after the quarter) for the owner to choose one by one. No default: nothing is guessed.
     */
    async previewFiling(input: { model: "303" | "349"; year: number; quarter: number; filedOn: string | null }) {
      const { ctx, provisional } = await planContext(input);
      return { ...filingPlan(ctx, input, provisional), provisional: provisional ? { documentOn: provisional.record.filedOn ?? null } : null };
    },
    /** Records the filing once: its day and its list of documents; nothing in it moves afterwards. */
    async recordFiling(actor: Actor, input: { model: "303" | "349"; year: number; quarter: number; filedOn: string | null;
      choices: Record<string, "in" | "out">; confirmation: string }) {
      const { ctx, provisional } = await planContext(input);
      const plan = filingPlan(ctx, input, provisional);
      if (plan.token !== input.confirmation) throw new SpainTaxError("conflict", "Предпросмотр подачи устарел: посмотрите его снова.");
      const unknown = Object.keys(input.choices).filter(key => !plan.choose.some(row => row.key === key));
      if (unknown.length) throw new SpainTaxError("invalid", "Выбор сделан по документу, которого нет среди спорных.");
      const missing = plan.choose.filter(row => !input.choices[row.key]);
      if (missing.length) {
        throw new SpainTaxError("invalid", `Укажите по каждому документу, вошёл ли он в декларацию: не указано — ${missing.length}.`);
      }
      const documents = [...plan.included.map(row => row.key), ...plan.choose.filter(row => input.choices[row.key] === "in").map(row => row.key)].sort();
      // The quarter as the filed list gives it: counted with the filing in place, then written once.
      const at = new Date().toISOString();
      const record = { model: input.model, year: input.year, quarter: input.quarter, at, reason: "declaration" as const, value: null,
        filedOn: input.filedOn, documents };
      const extra: Filing = { model: input.model, year: input.year, quarter: input.quarter, documents: new Set(documents), record, derived: false,
        provisional: false, view: null as never };
      const view = liveQuarterFrom(context(await input_(), [extra]), input.year, input.quarter);
      return journalled(actor.id, () => {
        const value = { ...record, value: input.model === "303" ? view : view.form349 };
        // The one allowed change: the provisional list written from the archive is replaced by the owner's record.
        const replaced = provisional ? filedPeriods.confirm(value) : null;
        if (provisional ? !replaced : !filedPeriods.add(value)) {
          throw new SpainTaxError("conflict", `Подача ${input.model} за этот квартал уже записана.`);
        }
        store.record(actor.id, "recordFiling", { model: input.model, year: input.year, quarter: input.quarter, filedOn: input.filedOn, documents: documents.length,
          ...replaced ? { replaced: { basis: "archive", filedOn: replaced.filedOn ?? null, documents: replaced.documents?.length ?? 0 } } : {} });
        return { model: input.model, year: input.year, quarter: input.quarter, documents: documents.length };
      });
    },
    /**
     * A rectificativa of 303 (a complementaria of 349) before it is recorded (review 6): the documents the filed list lacks,
     * their base and quota.
     */
    async previewAmendment(input: { model: Model; year: number; quarter: number }) {
      const { filing: _filing, ...plan } = amendmentPlan(await current(), input);
      return plan;
    },
    /**
     * Records the rectificativa filed: its day and result, its documents joining the period's composition by a record of its
     * own. The same record again (its token) changes nothing.
     */
    async recordAmendment(actor: Actor, input: { model: Model; year: number; quarter: number; filedOn: string; resultMinor: string | null; confirmation: string }) {
      const same = filedPeriods.amendments().find(row => samePeriod(row, input) && row.token === input.confirmation);
      if (same) {
        // The same record again changes nothing; the same token with another day or result is refused (review 7).
        if (same.filedOn !== input.filedOn || same.resultMinor !== input.resultMinor) {
          throw new SpainTaxError("conflict", `Эта ${input.model === "303" ? "rectificativa" : "complementaria"} уже записана: подана ${dayText(same.filedOn)}`
            + `${same.resultMinor === null ? "" : `, результат ${euro(same.resultMinor)}`} — день или результат исправляются действием «Исправить запись».`);
        }
        return { model: input.model, year: input.year, quarter: input.quarter, n: same.n, documents: same.documents.length, changed: false };
      }
      const plan = amendmentPlan(await current(), input);
      if (plan.token !== input.confirmation) throw new SpainTaxError("conflict", "Предпросмотр rectificativa устарел: посмотрите его снова.");
      const end = lastDay(`${input.year}-${String(input.quarter * 3).padStart(2, "0")}`);
      if (input.filedOn <= end) throw new SpainTaxError("invalid", "Дата подачи — после конца квартала.");
      if (input.filedOn > deps.today()) throw new SpainTaxError("invalid", "Дата подачи позже сегодняшней.");
      if (input.model === "349" && input.resultMinor !== null) throw new SpainTaxError("invalid", "У complementaria 349 результата к уплате нет.");
      return journalled(actor.id, () => {
        const row = filedPeriods.addAmendment({ model: input.model, year: input.year, quarter: input.quarter, at: new Date().toISOString(), filedOn: input.filedOn,
          resultMinor: input.resultMinor, quotaMinor: plan.quotaMinor, documents: plan.documents.map(item => item.key), token: plan.token });
        store.record(actor.id, "recordAmendment", { model: row.model, year: row.year, quarter: row.quarter, n: row.n, filedOn: row.filedOn,
          resultMinor: row.resultMinor, documents: row.documents.length });
        return { model: row.model, year: row.year, quarter: row.quarter, n: row.n, documents: row.documents.length, changed: true };
      });
    },
    /**
     * The correction of a recorded rectificativa's day and result (review 7): what it was and what it becomes, and a token.
     * Its documents and its number stay; the obligation keeps its key.
     */
    previewAmendmentFix(input: { model: Model; year: number; quarter: number; n: number; filedOn: string; resultMinor: string | null }) {
      return amendmentFix(input);
    },
    /** Applies it once by its token; the values before stay in the journal. */
    fixAmendment(actor: Actor, input: { model: Model; year: number; quarter: number; n: number; filedOn: string; resultMinor: string | null; confirmation: string }) {
      const plan = amendmentFix(input);
      if (plan.unchanged) return { model: input.model, year: input.year, quarter: input.quarter, n: input.n, changed: false };
      if (plan.token !== input.confirmation) throw new SpainTaxError("conflict", "Предпросмотр исправления устарел: посмотрите его снова.");
      return registryTransaction(db, () => {
        filedPeriods.fixAmendment(input, new Date().toISOString());
        store.record(actor.id, "fixAmendment", { model: input.model, year: input.year, quarter: input.quarter, n: input.n, before: plan.before, after: plan.after });
        return { model: input.model, year: input.year, quarter: input.quarter, n: input.n, changed: true };
      });
    },
    /**
     * A declaration of 303 or 349 entered the AEAT archive and its filing is not recorded (review 4 of the K1 audit): the
     * quarter's documents at this moment become its provisional list, the archive document's day its day. Written once;
     * the owner's record of the filing replaces it.
     */
    /** `migration` — at the start: the lists enter the period journal as the move (K3b). */
    async provisionalFilings(reason: "migration" | null = null) {
      // One quarter at a time, each counted after the lists before it are written (as since review 4 of the K1 audit).
      let written = 0;
      for (const id of waitingDeclarations().map(row => row.id)) {
        // K3d-6a: written only while the data counted stands.
        written += await writeCounted(db, () => prepareProvisional(id), lists => commitProvisional(lists, reason));
      }
      return written;
    },
    /** K3d-6a: the provisional list a declaration of 303/349 about to enter the archive holds (reading only). */
    prepareProvisional,
    /** K3d-6a: writes the prepared lists inside the caller's transaction (the archive's), in the period journal by «ledger». */
    commitProvisional,
    /** Suppliers the invoice does not decide: debits without a Ledger expense, expenses of unknown regime. */
    async suppliers(year: number): Promise<SupplierView[]> {
      const ctx = await current();
      const groups = new Map<string, SupplierView & { description: string }>();
      const add = (description: string, date: string, minor: string) => {
        const key = supplierKey(description);
        if (!key) return;
        const group = groups.get(key) ?? { key, title: supplierTitle(description), count: 0, totalMinor: "0", lastDate: date,
          decision: ctx.decisions.get(key) ?? null, hint: null, description };
        group.count++;
        group.totalMinor = (BigInt(group.totalMinor) + BigInt(abs(minor))).toString();
        if (date >= group.lastDate) Object.assign(group, { lastDate: date, title: supplierTitle(description), description });
        groups.set(key, group);
      };
      for (const row of ctx.debits.filter(inYear(year))) add(row.description, row.date, row.minor);
      for (const row of ctx.expenses.filter(inYear(year))) {
        if (!ctx.invoices.has(invoiceId(row)) && !invoiceHint(row).regime && row.currency === "EUR") add(row.supplier, row.date, row.minor);
      }
      return [...groups.values()].map(({ description, ...row }) => ({ ...row, hint: hintFor(ctx, description) }))
        .sort((a, b) => Number(Boolean(a.decision)) - Number(Boolean(b.decision)) || a.key.localeCompare(b.key));
    },
    /** Every Ledger expense of the year: the supplier's invoice, counted by its date. */
    async invoices(year: number): Promise<InvoiceView[]> {
      const ctx = await current();
      return ctx.expenses.filter(inYear(year)).filter(row => !outsideExpenseKinds.has(row.category)).map(row => {
        const raw = ctx.raw.get(invoiceId(row))!;
        return { projectId: row.projectId, expenseId: row.expenseId, supplier: row.supplier, date: row.date, currency: row.currency, minor: row.minor,
          debitMinor: row.debit?.currency === "EUR" ? row.debit.minor : null, vat: raw.vat ?? null,
          originals: deps.expenses.listOriginals(row.projectId, row.expenseId).map(item => item.name),
          decision: ctx.invoices.get(invoiceId(row)) ?? null, hint: invoiceHint(row) };
      }).sort((a, b) => Number(Boolean(a.decision)) - Number(Boolean(b.decision)) || a.date.localeCompare(b.date) || a.expenseId.localeCompare(b.expenseId));
    },
    classify(actor: Actor, value: SupplierDecision) {
      const decision = supplierDecision.parse(value);
      return registryTransaction(db, () => {
        const changed = store.suppliers.save(decision);
        if (changed) store.record(actor.id, "classify", decision);
        return { decision, changed };
      });
    },
    classifyInvoice(actor: Actor, value: InvoiceDecision) {
      const decision = invoiceDecision.parse(value);
      const expense = deps.expenses.find(decision.projectId, decision.expenseId);
      if (!expense) throw new SpainTaxError("not_found", "Расход не найден.");
      return registryTransaction(db, () => {
        const changed = store.invoices.save(decision);
        if (changed) store.record(actor.id, "classifyInvoice", decision);
        // K3c-1, dry mode: a changed classification of an expense of a closed period leaves a line «отказал бы».
        if (changed) noteGate(db, "expense.classify", `expense:${decision.projectId}:${decision.expenseId}`, [expense.date]);
        return { decision, changed };
      });
    },
    /** The owner's rates of invoices in another currency, by invoice. */
    saleRates: () => [...readSaleRates(db)].map(([invoiceId, rate]) => ({ invoiceId, ...rate })).sort((a, b) => a.invoiceId.localeCompare(b.invoiceId)),
    /**
     * Item 7 of the tax audit (review of report C): the owner marks a Spanish business client outside the territory of IVA
     * (Canarias, Ceuta, Melilla) — only then its invoices go without Spanish IVA, box 120; `null` clears it. A private person
     * is refused: a B2C service is located in Spain (art. 69.Uno.2º LIVA). Journalled.
     */
    setClientTerritory(actor: Actor, input: { clientId: string; territory: Territory | null }) {
      return registryTransaction(db, () => {
        const client = clientCard(input.clientId);
        if (!client) throw new SpainTaxError("not_found", "Клиент не найден.");
        if (input.territory && (client.country !== "ES" || client.taxKind !== "es_business")) {
          throw new SpainTaxError("invalid", "Территория вне IVA задаётся только клиенту-предприятию в Испании: частному лицу услуга оказывается в Испании "
            + "с IVA (ст. 69.Uno.2º LIVA).");
        }
        const changed = saveClientTerritory(db, input.clientId, input.territory, new Date().toISOString());
        if (changed) store.record(actor.id, "setClientTerritory", { clientId: input.clientId, territory: input.territory });
        return { changed };
      });
    },
    clientTerritory(clientId: string) {
      const client = clientCard(clientId);
      if (!client) throw new SpainTaxError("not_found", "Клиент не найден.");
      const territory = readClientTerritories(db).get(clientId) ?? null;
      return { clientId, territory, hint: territoryHint({ ...client, ...territory ? { territory } : {} }) };
    },
    /** Small slice 15: the mark «ждёт официального курса» or why no rate was put in by itself, by invoice. */
    autoRateNotes: () => [...autoRateNotes(db)].map(([invoiceId, note]) => ({ invoiceId, note })).sort((a, b) => a.invoiceId.localeCompare(b.invoiceId)),
    /**
     * The ECB's reference rate offered for an invoice in another currency (ECB rate slice): the quote of the operation's
     * day, or the last working day's before it. The day's quote kept already — no network; otherwise one request (the
     * currency and the days only), the answer read strictly and every quote in it kept. Writes nothing into the invoice.
     */
    async proposeSaleRate(invoiceId: string) {
      const invoice = readInvoiceCatalog(db).invoices.find(row => row.id === invoiceId);
      if (!invoice) throw new SpainTaxError("not_found", "Счёт не найден.");
      const devengo = invoice.operationOn ?? invoice.issuedOn;
      const today = deps.today();
      const request = ecbRateRequest(invoice.currency, devengo, today);
      if ("error" in request) throw new SpainTaxError("invalid", request.error);
      const rates = openEcbRates(db);
      // The history covers the window (rates history slice): its days are all asked — a weekend's or a holiday's has no
      // quote and never will; no request.
      const covered = openEcbRuns(db).last()?.coverage[request.currency];
      const inHistory = Boolean(covered && covered.from <= request.from && covered.through >= devengo);
      if (!inHistory && !rates.quotes(request.currency, devengo, devengo).length) {
        const answer = await readEcbAnswer(deps.ecbFetch ?? (() => fetch), request);
        if ("error" in answer) throw new SpainTaxError("invalid", answer.error);
        const parsed = parseEcbCsv(answer.text, request);
        if ("error" in parsed) throw new SpainTaxError("invalid", parsed.error);
        registryTransaction(db, () => rates.keep(request.currency, parsed.quotes, request.url, new Date().toISOString()));
      }
      const proposal = proposeEcbRate(request.currency, devengo, today, rates.quotes(request.currency, request.from, request.until));
      if ("error" in proposal) throw new SpainTaxError("invalid", proposal.error);
      return { ...proposal, euroMinor: saleEuro(invoice.totalMinor, proposal) };
    },
    /** The owner's rate of an invoice in another currency (fx income, slice 3): the latest word kept, journalled. */
    setSaleRate(actor: Actor, value: SaleRate) {
      const rate = saleRate.parse(value);
      const invoice = readInvoiceCatalog(db).invoices.find(row => row.id === rate.invoiceId);
      if (!invoice) throw new SpainTaxError("not_found", "Счёт не найден.");
      if (invoice.currency === "EUR") throw new SpainTaxError("invalid", "Курс нужен только счёту не в EUR.");
      return registryTransaction(db, () => {
        const changed = saveSaleRate(db, rate);
        if (changed) store.record(actor.id, "setSaleRate", rate);
        if (changed) noteGate(db, "invoice.rate", `invoice:${rate.invoiceId}`, [invoice.operationOn ?? invoice.issuedOn]);
        return { rate, changed };
      });
    },
    recordFiled(actor: Actor, value: FiledInput) {
      const filed = filedInput.parse(value);
      const declaration = archiveDeclarations(db).find(row => row.id === filed.declarationId);
      if (!declaration) throw new SpainTaxError("not_found", "Декларация не найдена в архиве AEAT.");
      if ((declaration.model !== "303" && declaration.model !== "130") || declaration.quarter === null) {
        throw new SpainTaxError("invalid", "Результат вносится для квартальной 303 или 130.");
      }
      // Art. 115.Uno LIVA: a refund is asked for the balance at 31 December — the 303 of the IV quarter only.
      if (filed.outcome === "refund" && (declaration.model !== "303" || declaration.quarter !== 4)) {
        throw new SpainTaxError("invalid", declaration.model === "303"
          ? `Возврат по 303 запрашивается только за последний период года — IV квартал (ст. 115.Uno LIVA); за ${["I", "II", "III"][declaration.quarter - 1]} квартал выберите «A compensar».`
          : "Вид результата «возврат» — только для 303 за IV квартал.");
      }
      return registryTransaction(db, () => {
        const changed = store.filed.save(filed);
        if (changed) store.record(actor.id, "recordFiled", filed);
        return { filed, changed };
      });
    },
    useTargetExtras(extras: NonNullable<CashflowSourceDeps["targetExtras"]>) {
      targetExtras = extras;
    },
    async reconcile(year: number) {
      const raw = await input();
      const cash = targetExtras ? { ...raw, ...await targetExtras(raw) } : raw;
      const today = cash.today;
      const target = yearTaxTarget({ today, operations: cash.operations, subscriptions: new Map(cash.subscriptions.map(row => [row.id, row])),
        archivePayments: cash.archivePayments, archiveDeclarations: cash.archiveDeclarations, regime: cash.regime,
        deductions: cash.deductions, advanceRates: cash.advanceRates, ...cash.incomeRecognition ? { incomeRecognition: cash.incomeRecognition } : {},
        ...cash.advanceFacts ? { advanceFacts: cash.advanceFacts } : {}, ...cash.books ? { books: cash.books } : {} });
      const quarters = [1, 2, 3, 4].filter(quarter => periodFor(year, quarter * 3, "quarterly").from <= today);
      const ctx = fresh(today) ?? remember(today, context(cash));
      const view = reconcileYear({ year, quarters, today, activityFrom: cash.regime.startsOn, vat: quarters.map(quarter => quarterFrom(ctx, year, quarter)),
        irpf: target.year === year ? target.quarters.map(row => ({ quarter: row.quarter, estimateMinor: row.estimateMinor })) : [],
        filed: declarations(year) });
      return target.year === year ? view
        : { ...view, notes: [...view.notes, `Оценка 130 считается для года налоговой цели (${target.year}).`] };
    },
  };
}

export type SpainTax = ReturnType<typeof createSpainTax>;
