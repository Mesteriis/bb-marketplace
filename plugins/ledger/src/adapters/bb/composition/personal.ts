// Personal operations wired to the owner's accounts and the payroll reconciliation that tells salary apart.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { PersonalOperation } from "../../../core/personal/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { ReconciliationError } from "../../../core/reconciliation/payment.ts";
import type { AccountStore } from "../accounts/store.ts";
import type { ImportDatabase } from "../import.ts";
import type { Payroll } from "../payroll/service.ts";
import { registerPersonal } from "../personal/rpc.ts";
import { createPersonal } from "../personal/service.ts";
import { openPersonalStore } from "../personal/store.ts";

export function openPersonal(db: ImportDatabase, accounts: AccountStore, payroll: Payroll, actor: Actor,
  zenmoney?: { hints(): ReadonlyMap<string, string>; hidden(): ReadonlySet<string> },
  subscriptions?: (rows: readonly PersonalOperation[]) => ReadonlyMap<string, { id: string; title: string }>,
  recentSubscriptions?: () => ReadonlyMap<string, { id: string; title: string }>) {
  const store = openPersonalStore(db);
  // Read when used: the registry may be unavailable while the accounts still work.
  const employment = () => db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_registry_records'").get()
    ? db.prepare(`SELECT DISTINCT json_extract(body, '$.clientId') AS clientId,
      json_extract(body, '$.contractId') AS contractId FROM ledger_registry_records
    WHERE kind='settlement' AND json_extract(body, '$.contour')='employment' ORDER BY clientId, contractId`).all() : [];
  /** Receipts the payroll reconciliation closes with a payslip's payment, or the owner marked «зарплата». */
  async function salary() {
    const keys = new Set<string>();
    for (const row of employment()) {
      const selection = { clientId: String(row.clientId), contractId: String(row.contractId) };
      const view = await payroll.view(selection, actor).catch((error: unknown) => {
        // A contract whose current settlement is no longer employment has no reconciliation to read.
        if (error instanceof ReconciliationError) return null;
        throw error;
      });
      if (!view) continue;
      const account = payroll.account(selection);
      for (const month of view.months) {
        for (const payment of month.payments) if (payment.operation) keys.add(store.keyOf(account, payment.operation.id));
      }
      for (const row of view.unmatched) if (row.mark?.kind === "salary") keys.add(store.keyOf(account, row.id));
    }
    return keys;
  }
  return createPersonal({ db, store, accounts, salary, zenmoney, subscriptions, recentSubscriptions });
}

export function registerPersonalRpc(bb: BbPluginApi, personal: ReturnType<typeof openPersonal>, resolveActor: () => Actor) {
  registerPersonal(bb, personal, resolveActor);
}
