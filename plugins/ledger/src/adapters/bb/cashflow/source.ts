// What «Кешфлоу» reads from the plugin's own stores: accounts and their balances, labelled operations, subscriptions,
// compensations due, AEAT archive payments and confirmed IVA quotas. Read only.
import type { CashBalance } from "../../../core/cashflow/balances.ts";
import { clientExcess, convertedReceipts, ivaIncome, receiptFees, receivablesOf } from "../settlements/receivables.ts";
import { settlementWarning } from "../settlements/pending.ts";
import { accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import type { TaxStateDeps } from "./tax-state.ts";
import type { StoredBalance } from "../../../core/accounts/balances.ts";
import type { ArchiveDeclaration, ArchivePayment, CashflowInput, Compensation, TaxRegime } from "../../../core/cashflow/view.ts";
import { profile } from "../../../core/tax-planning/model.ts";
import { periodFor } from "../../../core/tax-forecast/calendar.ts";
import type { VatEntry } from "../../../core/tax-forecast/index.ts";
import { spainFiledTable } from "../spain-tax/schema.ts";
import { pendingDeclaration } from "../tax-archive/pending.ts";
import type { ImportDatabase } from "../import.ts";
import type { Personal } from "../personal/service.ts";
import type { Subscriptions } from "../subscriptions/service.ts";

export type CashflowSourceDeps = TaxStateDeps & {
  db: ImportDatabase; today(): string;
  /**
   * What of the asking session's rights the input is taken by («expenses» for the expenses a client owes), as a key:
   * a count is kept apart for each, so one made with fewer rights is never shown to a reader with more, nor the reverse.
   */
  rights?(): string;
  /** The views and the one source of their balances (`accounts/current.ts`): never the stored statement rows. */
  accounts: { views(): AccountView[]; currentBalances(): CashBalance[] };
  personal: Pick<Personal, "all">; subscriptions: Pick<Subscriptions, "index" | "list">;
  /** Compensations still due by client; empty without the expenses right. */
  compensations(): Compensation[];
  /** Confirmed tax data of the deployment (`ledger.tax`): IVA quotas come from here. */
  tax: readonly { rule: string; from: string; through: string; component?: string; verifiedOn: string;
    snapshot: { data: { entries?: readonly VatEntry[] } } }[];
  /** The IVA line of «Налоги» counted from Ledger's own data («Налоги Испании»); `null` — nothing to count. */
  vatLine?(input: CashflowInput): { minor: string | null; label: string } | null;
  /** The IRPF deductions, the owner's advance rates and the years' criteria of imputation for the tax target («IRPF»). */
  targetExtras?(input: CashflowInput): Promise<Pick<CashflowInput, "deductions" | "advanceRates" | "incomeRecognition" | "advanceFacts" | "books" | "filedIncome">>;
};

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/** Payments of the AEAT archive with their declaration's model and period's year, and the bank operation matched to them. */
export function archivePayments(db: ImportDatabase): ArchivePayment[] {
  if (!tableExists(db, "ledger_tax_archive")) return [];
  const matches = tableExists(db, "ledger_tax_planning_bank_matches");
  return db.prepare(`SELECT p.id AS id, d.id AS declarationId, json_extract(p.body, '$.paidOn') AS paidOn, json_extract(p.body, '$.minor') AS minor,
      json_extract(d.body, '$.model') AS model, json_extract(per.body, '$.year') AS year, json_extract(per.body, '$.code') AS code
      ${matches ? ", m.account AS account, m.operation_id AS operationId" : ", NULL AS account, NULL AS operationId"}
    FROM ledger_tax_archive p
    JOIN ledger_tax_archive d ON d.id = json_extract(p.body, '$.declarationId') AND d.kind = 'declaration'
    JOIN ledger_tax_archive per ON per.id = p.period_id AND per.kind = 'period'
    ${matches ? "LEFT JOIN ledger_tax_planning_bank_matches m ON m.payment_id = p.id" : ""}
    WHERE p.kind = 'payment' ORDER BY p.sequence`).all().map(row => ({
    id: String(row.id), declarationId: String(row.declarationId), paidOn: String(row.paidOn), minor: String(row.minor), model: String(row.model), year: Number(row.year),
    quarter: quarterCode(row.code),
    bank: row.account ? { account: String(row.account), operationId: String(row.operationId) } : null,
  }));
}

export const quarterCode = (code: unknown) => /^[1-4]T$/u.test(String(code)) ? Number(String(code)[0]) : null;

/** Declarations of the AEAT archive with their model and the quarter of their period: a filed 130 outranks the estimate. */
export function archiveDeclarations(db: ImportDatabase): ArchiveDeclaration[] {
  // K3d-6a: a declaration about to enter the archive, counted as filed before its transaction (`asIfFiled`) — the last one.
  const coming = pendingDeclaration();
  const stored = storedDeclarations(db);
  return coming && !stored.some(row => row.id === coming.id) ? [...stored, coming] : stored;
}

function storedDeclarations(db: ImportDatabase): ArchiveDeclaration[] {
  if (!tableExists(db, "ledger_tax_archive")) return [];
  // The result the owner entered from the filed form («Налоги Испании» → результат подачи): the filed sum, apart from payments.
  const filed = tableExists(db, spainFiledTable);
  return db.prepare(`SELECT d.id AS id, json_extract(d.body, '$.model') AS model, json_extract(per.body, '$.year') AS year,
      json_extract(per.body, '$.code') AS code${filed ? ", json_extract(f.body, '$.resultMinor') AS resultMinor" : ", NULL AS resultMinor"}
    FROM ledger_tax_archive d JOIN ledger_tax_archive per ON per.id = d.period_id AND per.kind = 'period'
    ${filed ? `LEFT JOIN ${spainFiledTable} f ON f.declaration_id = d.id` : ""}
    WHERE d.kind = 'declaration' ORDER BY d.sequence`).all().map(row => ({
    id: String(row.id), model: String(row.model), year: Number(row.year), quarter: quarterCode(row.code),
    ...row.resultMinor === null || row.resultMinor === undefined ? {} : { resultMinor: String(row.resultMinor) },
  }));
}

/** IVA quotas of the current quarter when exactly one confirmed snapshot covers it; otherwise no IVA data. */
export function quarterVatEntries(tax: CashflowSourceDeps["tax"], today: string) {
  const period = periodFor(Number(today.slice(0, 4)), Number(today.slice(5, 7)), "quarterly");
  const found = tax.filter(row => row.rule === "vat-general" && row.from === period.from && row.through === period.through
    && row.verifiedOn <= today && row.snapshot.data.entries);
  return found.length === 1 ? found[0].snapshot.data.entries! : null;
}

const dayText = (date: string) => date.split("-").reverse().join(".");
/** Without a profile: the simplified method from the start of the year, said so on the screen. */
export const defaultRegime: TaxRegime = {
  method: "simplified", activity: "professional", startsOn: null, confirmed: false,
  source: "Профиль IRPF в «Налоговом планировании» не заведён: по умолчанию estimación directa simplificada с 1 января.",
};

/** The IRPF regime of the one `irpf-direct` tax planning profile in force today (start date, method, the gestoría's check). */
export function taxRegime(db: ImportDatabase, today: string): TaxRegime {
  if (!tableExists(db, "ledger_tax_planning_profiles")) return defaultRegime;
  let unreadable = 0;
  const current = db.prepare("SELECT body FROM ledger_tax_planning_profiles WHERE family='irpf' ORDER BY id").all()
    .flatMap(row => {
      let parsed;
      try {
        parsed = profile.safeParse(JSON.parse(String(row.body)));
      } catch {
        parsed = { success: false as const };
      }
      if (!parsed.success) unreadable++;
      return parsed.success ? [parsed.data] : [];
    })
    .filter(row => row.regime.rule === "irpf-direct" && row.regime.territory === "common" && row.startsOn <= `${today.slice(0, 4)}-12-31`
      && (!row.endsBefore || row.endsBefore > today));
  if (current.length > 1) return { ...defaultRegime, source: "Действуют несколько профилей IRPF: по умолчанию estimación directa simplificada с 1 января." };
  if (!current.length) return unreadable ? { ...defaultRegime, source: "Профиль IRPF не прочитан: по умолчанию estimación directa simplificada с 1 января." } : defaultRegime;
  const [own] = current;
  if (own.regime.rule !== "irpf-direct" || own.regime.activity === "other") return defaultRegime;
  const method = own.regime.method === "simplified" ? "estimación directa simplificada" : "estimación directa normal";
  const checked = own.verification ? `подтверждён ${dayText(own.verification.checkedOn)}: ${own.verification.gestor}, ${own.verification.reference}`
    : "не подтверждён gestoría";
  return { method: own.regime.method, activity: own.regime.activity, startsOn: own.startsOn, confirmed: Boolean(own.verification),
    source: `Профиль IRPF «Налогового планирования»: ${method} с ${dayText(own.startsOn)}, ${checked}.` };
}

export async function cashflowInput(deps: CashflowSourceDeps): Promise<CashflowInput> {
  const today = deps.today();
  const views = deps.accounts.views();
  const rows = await deps.personal.all();
  const index = deps.subscriptions.index(rows);
  const { rows: subscriptions, upcoming, clients } = await deps.subscriptions.list({});
  // Receipts of invoices with Spanish IVA: their income for IRPF is without the IVA.
  const income = ivaIncome(deps.db, rows.filter(row => row.invoice !== null && !row.minor.startsWith("-")));
  // The bank fee a receipt left with the bank: an expense of its own (small slice 5).
  const fees = receiptFees(deps.db);
  // A receipt in EUR of invoices in another currency: its income and fee from the bank's figures (fx income, slice 3).
  const converted = convertedReceipts(deps.db);
  return {
    today,
    accounts: views.map(view => ({ id: view.id, title: accountTitle(view), country: view.country, kind: view.kind, purpose: view.purpose,
      currencies: view.currencies, closedOn: view.closedOn, archived: view.archived })),
    balances: deps.accounts.currentBalances(),
    operations: rows.map(row => {
      const fx = row.invoice !== null && !row.minor.startsWith("-") ? converted.get(`${row.account}\u0000${row.id}`) : undefined;
      const incomeMinor = fx ? fx.incomeMinor : income.get(`${row.account}\u0000${row.id}`);
      const feeMinor = fx ? (fx.feeMinor === "0" ? undefined : fx.feeMinor)
        : row.invoice !== null && !row.minor.startsWith("-") ? fees.get(`${row.account}\u0000${row.id}`) : undefined;
      return { ...row, subscription: index.get(JSON.stringify([row.account, row.id])) ?? null, ...incomeMinor === undefined ? {} : { incomeMinor },
        ...feeMinor === undefined ? {} : { feeMinor } };
    }),
    subscriptions: subscriptions.map(row => ({ id: row.id, title: row.title, region: row.region, currency: row.currency,
      sphere: row.sphere, category: row.category, reimbursedBy: row.clientGone ? null : row.reimbursedBy })),
    upcoming: upcoming.payments, compensations: deps.compensations(), clients, receivables: receivablesOf(deps.db),
    receivablesWarning: settlementWarning(deps.db),
    // The client's unallocated money of this year and the one before (the target looks back in January), each to its end or today.
    clientExcess: [Number(today.slice(0, 4)) - 1, Number(today.slice(0, 4))].map(year => ({ year,
      rows: clientExcess(deps.db, `${year}-12-31` < today ? `${year}-12-31` : today, `${year}-01-01`) })),
    archivePayments: archivePayments(deps.db), archiveDeclarations: archiveDeclarations(deps.db), vat: quarterVatEntries(deps.tax, today), regime: taxRegime(deps.db, today),
  };
}
