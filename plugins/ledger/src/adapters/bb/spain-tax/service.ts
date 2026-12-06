// «Налоги Испании» over the plugin's stores: the autónomo's debits with their Ledger expenses, the invoices to clients,
// the filed declarations of the AEAT archive and the owner's word, counted by `src/core/spain-tax`. Read mostly; the
// owner's word is written idempotently and journalled.
import { dataVersion } from "../data-version.ts";
import { calculationTotal } from "../../../core/billing/calculation.ts";
import { yearTaxTarget } from "../../../core/cashflow/tax.ts";
import type { CashflowInput } from "../../../core/cashflow/view.ts";
import type { Expense } from "../../../core/expenses/contracts.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { VatClient } from "../../../core/spain-tax/clients.ts";
import { filedInput, type FiledInput, type InvoiceView, type SupplierView, type VatQuarterView } from "../../../core/spain-tax/contract.ts";
import { invoiceDecision, invoiceHint, invoiceId, type InvoiceDecision } from "../../../core/spain-tax/invoices.ts";
import { isEuCountry } from "../../../core/spain-tax/places.ts";
import { matchDebits } from "../../../core/spain-tax/purchases.ts";
import { claimedInvoices, envelopeVat, filedMark, vatQuarter, type ClaimedQuarter, type FiledVat, type VatDebit, type VatExpense, type VatSale } from "../../../core/spain-tax/quarter.ts";
import { openVat, openVatLine, quartersUpTo, type OpenVat } from "../../../core/spain-tax/open-vat.ts";
import { outsideExpenseKinds, vatDebitReason } from "../../../core/spain-tax/scope.ts";
import { reconcileYear, type FiledDeclaration } from "../../../core/spain-tax/reconcile.ts";
import { supplierBrand, supplierDecision, supplierHint, supplierKey, supplierTitle, type SupplierDecision } from "../../../core/spain-tax/suppliers.ts";
import { periodFor } from "../../../core/tax-forecast/calendar.ts";
import { irpfOutsideVatReason } from "../../../core/irpf/scope.ts";
import { archiveDeclarations, archivePayments, cashflowInput, type CashflowSourceDeps } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { SpainTaxStore } from "./store.ts";
import { openFiledPeriods } from "./filed-periods.ts";
import { applyFiledVat } from "../../../core/spain-tax/filed-period.ts";
import { expenseMoves, recoverExpenseMoves } from "./expense-moves.ts";

export class SpainTaxError extends Error {
  readonly code: "not_found" | "invalid";

  constructor(code: SpainTaxError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type SpainTaxDeps = {
  db: ImportDatabase; store: SpainTaxStore; today(): string;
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
const lastDay = (month: string) => {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index, 0)).toISOString().slice(0, 10);
};

export function createSpainTax(deps: SpainTaxDeps) {
  const { db, store } = deps;

  function registry(kind: string) {
    if (!tableExists(db, "ledger_registry_records")) return [];
    return db.prepare("SELECT id, body FROM ledger_registry_records WHERE kind=? ORDER BY id").all(kind)
      .map(row => ({ id: String(row.id), body: JSON.parse(String(row.body)) as Record<string, unknown> }));
  }

  /** Invoices to clients: issued in Ledger (by the issue date) and carried over from MacTower (the period's last day). */
  function sales(): { sales: VatSale[]; problems: string[] } {
    const clients = new Map(registry("client").map(({ id, body }): [string, VatClient] => [id, {
      id, name: text(body.legalName) ?? text(body.name) ?? id, country: text(body.country), taxId: text(body.taxId),
      taxKind: text(body.taxKind) as VatClient["taxKind"],
    }]));
    const contracts = new Map(registry("contract").map(({ id, body }) => [id, { clientId: text(body.clientId), archive: text(body.importedArchive) }]));
    const clientOf = (contractId: string) => clients.get(contracts.get(contractId)?.clientId ?? "") ?? null;
    const result: VatSale[] = [];
    const problems: string[] = [];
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
        result.push({ id, number: text(body.number) ?? id, date: issuedOn, client: clientOf(key.contractId), currency: total.currency, minor: total.minor });
      }
    }
    if (tableExists(db, "imported_invoices")) {
      for (const [contractId, contract] of contracts) {
        if (!contract.archive) continue;
        for (const row of db.prepare("SELECT year, number, period, currency, minor FROM imported_invoices WHERE archive=? ORDER BY year, number")
          .all(contract.archive)) {
          result.push({ id: `${contract.archive}:${row.year}:${row.number}`, number: String(row.number), date: lastDay(String(row.period)),
            client: clientOf(contractId), currency: String(row.currency), minor: String(row.minor) });
        }
      }
    }
    return { sales: result, problems };
  }

  /**
   * What one request counts from, read once: invoices to clients, every Ledger expense (the supplier's invoice) with the
   * debit that paid it, the autónomo's debits no invoice stands behind, and the owner's word.
   */
  function context(cash: CashflowInput) {
    const facts = new Map(cash.subscriptions.map(row => [row.id, row]));
    const paidBy = new Map<string, { account: string; id: string; minor: string; currency: string }>();
    const debits: VatDebit[] = [];
    // Costs for IRPF outside IVA (RETA, bank fees): «IRPF» reads them from the same context.
    const outside: VatDebit[] = [];
    const accountTitles = new Map<string, string>();
    for (const row of cash.operations) {
      accountTitles.set(row.account, row.accountTitle);
      const link = row.expense as { projectId: string; expenseId: string } | null;
      // A linked debit in any currency is the invoice's payment; only an EUR one gives a base.
      if (link && row.minor.startsWith("-")) paidBy.set(invoiceId(link), { account: row.account, id: row.id, minor: abs(row.minor), currency: row.currency });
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
      debit: paidBy.get(id) ?? null }));
    const matched = matchDebits(expenses, debits);
    const invoices = new Map(store.invoices.all().map(row => [invoiceId(row), row]));
    return { ...sales(), ...matched, outside, accountTitles, raw, invoices, decisions: new Map(store.suppliers.all().map(row => [row.key, row])),
      filed: filedVat(), residence: store.residence.all(), activityFrom: cash.regime.startsOn };
  }
  type Context = ReturnType<typeof context>;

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
  let recovered = false;
  /** The invoices of the filed 303, where each expense is now (its moves since the quarter was fixed followed). */
  function claims() {
    const fixed = filedPeriods.all("303").map(row => ({ ...row.value as VatQuarterView, at: row.at }));
    if (!recovered) {
      recovered = true;
      // Moves made before the log existed, found once by the expense's id, supplier and date.
      const frozen = fixed.flatMap(view => view.rows.flatMap(row => row.kind === "purchase" && row.expense
        ? [{ key: invoiceId(row.expense), expenseId: row.expense.expenseId, title: row.title, date: row.date, at: view.at }] : []));
      // Each row is written on its own (a read may already run inside the caller's transaction).
      recoverExpenseMoves(db, frozen, expenseMoves(db),
        deps.expenses.all().map(row => ({ projectId: row.projectId, expenseId: row.id, supplier: row.supplier, date: row.date })));
    }
    return claimedInvoices(fixed, expenseMoves(db));
  }
  /** A filed 303: its quarter as filed, what changed since listed apart. */
  function quarterFrom(ctx: Context, year: number, quarter: number): VatQuarterView {
    const live = liveQuarterFrom(ctx, year, quarter);
    const filed = filedPeriods.get("303", year, quarter);
    if (!filed) return live;
    const result = ctx.filed.find(row => row.year === year && row.quarter === quarter)?.resultMinor ?? null;
    const view = applyFiledVat(live, { at: filed.at, view: filed.value as VatQuarterView, reason: filed.reason, filedResultMinor: result });
    // An invoice it took in with a later date or no deduction: the owner reads why it stays here (review 2, finding 2).
    const pinned = live.rows.flatMap(row => row.note?.includes(filedMark) ? [`${row.title}: ${row.note.slice(row.note.indexOf(filedMark))}`] : []);
    return pinned.length ? { ...view, issues: [...view.issues, ...pinned] } : view;
  }

  function liveQuarterFrom(ctx: Context, year: number, quarter: number): VatQuarterView {
    const view = vatQuarter({ year, quarter, sales: ctx.sales, expenses: ctx.expenses, debits: ctx.debits, decisions: ctx.decisions,
      invoices: ctx.invoices, filed: ctx.filed, residence: ctx.residence, activityFrom: ctx.activityFrom,
      claimed: claims() });
    return ctx.problems.length ? { ...view, complete: false, issues: [...view.issues, ...ctx.problems] } : view;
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
        return { year, quarter, estimate: view.rows.length ? envelopeVat(view) : null, filedMinor: filed.get(`${year}-${quarter}`) ?? null };
      });
    return openVat({ today, quarters });
  }

  const input = () => cashflowInput(deps.cashflow);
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

  return {
    /** The invoices of the filed 303, keyed by where each expense is now. */
    filedInvoices: () => claims() as ReadonlyMap<string, ClaimedQuarter>,
    /** What «IRPF» counts from: the purchases of the context, read once per data version and day. */
    async purchases(cash?: CashflowInput) {
      const ctx = cash ? fresh(cash.today) ?? remember(cash.today, context(cash)) : await current();
      return { expenses: ctx.expenses, debits: ctx.debits, outside: ctx.outside, decisions: ctx.decisions, invoices: ctx.invoices, sales: ctx.sales,
        claimed: claims() as ReadonlyMap<string, ClaimedQuarter>,
        activityFrom: ctx.activityFrom, accountTitles: ctx.accountTitles as ReadonlyMap<string, string> };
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
     * Every 303 of the AEAT archive not fixed yet gets its quarter as Ledger counts it now (a closing event: the declaration
     * added, its result entered, or the first start with this version).
     */
    async freezeFiled(reason: "declaration" | "result" | "migration") {
      const filed = archiveDeclarations(db).filter(row => row.model === "303" && row.quarter !== null && !filedPeriods.get("303", row.year, row.quarter));
      if (!filed.length) return 0;
      const ctx = await current();
      const at = new Date().toISOString();
      const views = filed.map(row => ({ row, view: liveQuarterFrom(ctx, row.year, row.quarter!) }));
      return registryTransaction(db, () => views.filter(({ row, view }) =>
        filedPeriods.add({ model: "303", year: row.year, quarter: row.quarter!, at, reason, value: view })).length);
    },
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
      if (!deps.expenses.find(decision.projectId, decision.expenseId)) throw new SpainTaxError("not_found", "Расход не найден.");
      return registryTransaction(db, () => {
        const changed = store.invoices.save(decision);
        if (changed) store.record(actor.id, "classifyInvoice", decision);
        return { decision, changed };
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
        ...cash.advanceFacts ? { advanceFacts: cash.advanceFacts } : {} });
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
