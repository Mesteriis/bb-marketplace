// «Налоги Испании» over the plugin's stores: the autónomo's debits with their Ledger expenses, the invoices to clients,
// the filed declarations of the AEAT archive and the owner's word, counted by `src/core/spain-tax`. Read mostly; the
// owner's word is written idempotently and journalled.
import { calculationTotal } from "../../../core/billing/calculation.ts";
import { autonomoReason } from "../../../core/cashflow/autonomo.ts";
import { yearTaxTarget } from "../../../core/cashflow/tax.ts";
import type { CashflowInput } from "../../../core/cashflow/view.ts";
import type { Expense } from "../../../core/expenses/contracts.ts";
import { isAeatTaxPayment } from "../../../core/personal/tax-payment.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { VatClient } from "../../../core/spain-tax/clients.ts";
import { filedInput, type FiledInput, type InvoiceView, type SupplierView, type VatQuarterView } from "../../../core/spain-tax/contract.ts";
import { invoiceDecision, invoiceHint, invoiceId, type InvoiceDecision } from "../../../core/spain-tax/invoices.ts";
import { envelopeVat, vatQuarter, type FiledVat, type VatDebit, type VatSale } from "../../../core/spain-tax/quarter.ts";
import { reconcileYear, type FiledDeclaration } from "../../../core/spain-tax/reconcile.ts";
import { supplierDecision, supplierHint, supplierKey, type SupplierDecision } from "../../../core/spain-tax/suppliers.ts";
import { titleOf } from "../../../core/subscriptions/detect.ts";
import { periodFor } from "../../../core/tax-forecast/calendar.ts";
import { archiveDeclarations, archivePayments, cashflowInput, type CashflowSourceDeps } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import type { SpainTaxStore } from "./store.ts";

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
  expenses: { find(projectId: string, id: string): Expense | undefined; listOriginals(projectId: string, expenseId: string): { name: string }[] };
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

  /** The autónomo's debits in Spain, with the Ledger expense (the supplier's invoice) behind each. */
  function debits(input: CashflowInput): (VatDebit & { raw: Expense | null })[] {
    const facts = new Map(input.subscriptions.map(row => [row.id, row]));
    return input.operations.flatMap(row => {
      if (row.region !== "ES" || !row.minor.startsWith("-") || row.minor === "-0" || isAeatTaxPayment(row.description) || row.category === "taxes") return [];
      const reason = autonomoReason(row, row.subscription ? facts.get(row.subscription.id) : undefined);
      if (!reason) return [];
      const link = row.expense as { projectId: string; expenseId: string } | null;
      const raw = link ? deps.expenses.find(link.projectId, link.expenseId) ?? null : null;
      const expense = raw && { projectId: raw.projectId, expenseId: raw.id, supplier: raw.supplier, basis: raw.basis,
        vat: raw.vat && raw.currency === "EUR" ? raw.vat : null };
      return [{ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency, description: row.description,
        reason, expense, raw }];
    });
  }

  function declarations(year: number): (FiledDeclaration & { id: string })[] {
    const results = new Map(store.filed.all().map(row => [row.declarationId, row]));
    const payments = archivePayments(db);
    return archiveDeclarations(db).flatMap(row => {
      if (row.year !== year || row.quarter === null || (row.model !== "303" && row.model !== "130")) return [];
      const result = results.get(row.id);
      return [{ id: row.id, model: row.model, quarter: row.quarter,
        payments: payments.filter(payment => payment.declarationId === row.id).map(payment => payment.minor),
        result: result ? { resultMinor: result.resultMinor, pendingMinor: result.pendingMinor } : null }];
    });
  }

  function filedVat(): FiledVat[] {
    const results = new Map(store.filed.all().map(row => [row.declarationId, row]));
    return archiveDeclarations(db).flatMap(row => {
      const result = results.get(row.id);
      return row.model === "303" && row.quarter !== null && result
        ? [{ year: row.year, quarter: row.quarter, resultMinor: result.resultMinor, pendingMinor: result.pendingMinor }] : [];
    });
  }

  function quarterFrom(input: CashflowInput, year: number, quarter: number): VatQuarterView {
    const { sales: rows, problems } = sales();
    const view = vatQuarter({ year, quarter, sales: rows, debits: debits(input),
      decisions: new Map(store.suppliers.all().map(row => [row.key, row])),
      invoices: new Map(store.invoices.all().map(row => [invoiceId(row), row])),
      filed: filedVat(), residence: store.residence.all() });
    return problems.length ? { ...view, complete: false, issues: [...view.issues, ...problems] } : view;
  }

  const input = () => cashflowInput(deps.cashflow);
  const inYear = (year: number) => (row: { date: string }) => row.date.startsWith(`${year}-`);

  return {
    async quarter(year: number, quarter: number) {
      return quarterFrom(await input(), year, quarter);
    },
    /** The IVA line of «Налоги» on «Обзор» for today's quarter; `null` when the quarter has nothing of the autónomo. */
    envelopeLine(cash: CashflowInput) {
      const today = cash.today;
      const view = quarterFrom(cash, Number(today.slice(0, 4)), Math.ceil(Number(today.slice(5, 7)) / 3));
      return view.rows.length ? envelopeVat(view) : null;
    },
    /** Suppliers of debits the invoice does not decide: without a Ledger expense or with an expense of unknown regime. */
    async suppliers(year: number): Promise<SupplierView[]> {
      const decided = new Map(store.invoices.all().map(row => [invoiceId(row), row]));
      const decisions = new Map(store.suppliers.all().map(row => [row.key, row]));
      const groups = new Map<string, SupplierView & { description: string }>();
      for (const row of debits(await input()).filter(inYear(year))) {
        if (row.expense && (decided.has(invoiceId(row.expense)) || invoiceHint(row.expense).regime)) continue;
        const key = supplierKey(row.description);
        if (!key) continue;
        const group = groups.get(key) ?? { key, title: titleOf(row.description), count: 0, totalMinor: "0", lastDate: row.date,
          decision: decisions.get(key) ?? null, hint: null, description: row.description };
        group.count++;
        group.totalMinor = (BigInt(group.totalMinor) + BigInt(abs(row.minor))).toString();
        if (row.date >= group.lastDate) Object.assign(group, { lastDate: row.date, title: titleOf(row.description), description: row.description });
        groups.set(key, group);
      }
      return [...groups.values()].map(({ description, ...row }) => ({ ...row, hint: supplierHint(description) }))
        .sort((a, b) => Number(Boolean(a.decision)) - Number(Boolean(b.decision)) || a.key.localeCompare(b.key));
    },
    async invoices(year: number): Promise<InvoiceView[]> {
      const decided = new Map(store.invoices.all().map(row => [invoiceId(row), row]));
      return debits(await input()).filter(inYear(year)).flatMap(row => {
        if (!row.expense || !row.raw) return [];
        const raw = row.raw;
        return [{ projectId: raw.projectId, expenseId: raw.id, supplier: raw.supplier, date: raw.date, currency: raw.currency, minor: raw.minor,
          debitMinor: row.currency === "EUR" ? abs(row.minor) : null, vat: raw.vat ?? null,
          originals: deps.expenses.listOriginals(raw.projectId, raw.id).map(item => item.name),
          decision: decided.get(invoiceId(row.expense)) ?? null, hint: invoiceHint(row.expense) }];
      }).sort((a, b) => Number(Boolean(a.decision)) - Number(Boolean(b.decision)) || a.date.localeCompare(b.date));
    },
    classify(actor: Actor, value: SupplierDecision) {
      const decision = supplierDecision.parse(value);
      const changed = store.suppliers.save(decision);
      if (changed) store.record(actor.id, "classify", decision);
      return { decision, changed };
    },
    classifyInvoice(actor: Actor, value: InvoiceDecision) {
      const decision = invoiceDecision.parse(value);
      if (!deps.expenses.find(decision.projectId, decision.expenseId)) throw new SpainTaxError("not_found", "Расход не найден.");
      const changed = store.invoices.save(decision);
      if (changed) store.record(actor.id, "classifyInvoice", decision);
      return { decision, changed };
    },
    recordFiled(actor: Actor, value: FiledInput) {
      const filed = filedInput.parse(value);
      const declaration = archiveDeclarations(db).find(row => row.id === filed.declarationId);
      if (!declaration) throw new SpainTaxError("not_found", "Декларация не найдена в архиве AEAT.");
      if ((declaration.model !== "303" && declaration.model !== "130") || declaration.quarter === null) {
        throw new SpainTaxError("invalid", "Результат вносится для квартальной 303 или 130.");
      }
      const changed = store.filed.save(filed);
      if (changed) store.record(actor.id, "recordFiled", filed);
      return { filed, changed };
    },
    async reconcile(year: number) {
      const cash = await input();
      const today = cash.today;
      const target = yearTaxTarget({ today, operations: cash.operations, subscriptions: new Map(cash.subscriptions.map(row => [row.id, row])),
        archivePayments: cash.archivePayments, archiveDeclarations: cash.archiveDeclarations, regime: cash.regime });
      const quarters = [1, 2, 3, 4].filter(quarter => periodFor(year, quarter * 3, "quarterly").from <= today);
      const view = reconcileYear({ year, quarters, vat: quarters.map(quarter => quarterFrom(cash, year, quarter)),
        irpf: target.year === year ? target.quarters.map(row => ({ quarter: row.quarter, estimateMinor: row.estimateMinor })) : [],
        filed: declarations(year) });
      return target.year === year ? view
        : { ...view, notes: [...view.notes, `Оценка 130 считается для года налоговой цели (${target.year}).`] };
    },
  };
}

export type SpainTax = ReturnType<typeof createSpainTax>;
