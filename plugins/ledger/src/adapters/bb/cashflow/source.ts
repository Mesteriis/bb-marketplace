// What «Кешфлоу» reads from the plugin's own stores: accounts and their balances, labelled operations, subscriptions,
// compensations due, AEAT archive payments and confirmed IVA quotas. Read only.
import { accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import type { StoredBalance } from "../../../core/accounts/balances.ts";
import type { ArchivePayment, CashflowInput, Compensation } from "../../../core/cashflow/view.ts";
import { periodFor } from "../../../core/tax-forecast/calendar.ts";
import type { VatEntry } from "../../../core/tax-forecast/index.ts";
import type { ImportDatabase } from "../import.ts";
import type { Personal } from "../personal/service.ts";
import type { Subscriptions } from "../subscriptions/service.ts";

export type CashflowSourceDeps = {
  db: ImportDatabase; today(): string;
  accounts: { views(): AccountView[]; balances(): StoredBalance[] };
  personal: Pick<Personal, "all">; subscriptions: Pick<Subscriptions, "index" | "list">;
  /** Compensations still due by client; empty without the expenses right. */
  compensations(): Compensation[];
  /** Confirmed tax data of the deployment (`ledger.tax`): IVA quotas come from here. */
  tax: readonly { rule: string; from: string; through: string; component?: string; verifiedOn: string;
    snapshot: { data: { entries?: readonly VatEntry[] } } }[];
};

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/** Payments of the AEAT archive with their declaration's model and period's year, and the bank operation matched to them. */
export function archivePayments(db: ImportDatabase): ArchivePayment[] {
  if (!tableExists(db, "ledger_tax_archive")) return [];
  const matches = tableExists(db, "ledger_tax_planning_bank_matches");
  return db.prepare(`SELECT p.id AS id, json_extract(p.body, '$.paidOn') AS paidOn, json_extract(p.body, '$.minor') AS minor,
      json_extract(d.body, '$.model') AS model, json_extract(per.body, '$.year') AS year
      ${matches ? ", m.account AS account, m.operation_id AS operationId" : ", NULL AS account, NULL AS operationId"}
    FROM ledger_tax_archive p
    JOIN ledger_tax_archive d ON d.id = json_extract(p.body, '$.declarationId') AND d.kind = 'declaration'
    JOIN ledger_tax_archive per ON per.id = p.period_id AND per.kind = 'period'
    ${matches ? "LEFT JOIN ledger_tax_planning_bank_matches m ON m.payment_id = p.id" : ""}
    WHERE p.kind = 'payment' ORDER BY p.sequence`).all().map(row => ({
    id: String(row.id), paidOn: String(row.paidOn), minor: String(row.minor), model: String(row.model), year: Number(row.year),
    bank: row.account ? { account: String(row.account), operationId: String(row.operationId) } : null,
  }));
}

/** IVA quotas of the current quarter when exactly one confirmed snapshot covers it; otherwise no IVA data. */
export function quarterVatEntries(tax: CashflowSourceDeps["tax"], today: string) {
  const period = periodFor(Number(today.slice(0, 4)), Number(today.slice(5, 7)), "quarterly");
  const found = tax.filter(row => row.rule === "vat-general" && row.from === period.from && row.through === period.through
    && row.verifiedOn <= today && row.snapshot.data.entries);
  return found.length === 1 ? found[0].snapshot.data.entries! : null;
}

export async function cashflowInput(deps: CashflowSourceDeps): Promise<CashflowInput> {
  const today = deps.today();
  const views = deps.accounts.views();
  const rows = await deps.personal.all();
  const index = deps.subscriptions.index(rows);
  const { rows: subscriptions, upcoming, clients } = await deps.subscriptions.list({});
  return {
    today,
    accounts: views.map(view => ({ id: view.id, title: accountTitle(view), country: view.country, kind: view.kind, purpose: view.purpose,
      currencies: view.currencies, closedOn: view.closedOn, archived: view.archived })),
    balances: deps.accounts.balances(),
    operations: rows.map(row => ({ ...row, subscription: index.get(JSON.stringify([row.account, row.id])) ?? null })),
    subscriptions: subscriptions.map(row => ({ id: row.id, title: row.title, region: row.region, currency: row.currency,
      sphere: row.sphere, category: row.category, reimbursedBy: row.clientGone ? null : row.reimbursedBy })),
    upcoming: upcoming.payments, compensations: deps.compensations(), clients,
    archivePayments: archivePayments(deps.db), vat: quarterVatEntries(deps.tax, today),
  };
}
