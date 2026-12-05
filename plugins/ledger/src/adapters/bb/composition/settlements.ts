// «Учётное ядро» K1 in the plugin: manual invoices, payments over invoices and the settlements register. On start every
// existing document is posted (only missing moves are written); the earlier write paths (a month's invoice issued, a
// bank payment confirmed, a MacTower import) call `post` right after they commit.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ImportDatabase } from "../import.ts";
import { openInvoiceStore } from "../invoices/store.ts";
import type { AccountingContext } from "../reconciliation/accounting.ts";
import { registryTransaction } from "../registry/migration.ts";
import { openSettlementPayments } from "../settlements/payments.ts";
import { postSettlements } from "../settlements/register.ts";
import { registerSettlementRpc } from "../settlements/rpc.ts";

export function openSettlements(bb: BbPluginApi, deps: {
  db: ImportDatabase; accounting: AccountingContext; resolveActor(): { id: string }; warn(message: string): void;
}) {
  const now = () => new Date().toISOString();
  const invoices = openInvoiceStore(deps.db, now);
  const payments = openSettlementPayments(deps.db, deps.accounting, now);
  registerSettlementRpc(bb, { db: deps.db, invoices, payments, resolveActor: deps.resolveActor });
  function post() {
    try {
      registryTransaction(deps.db, () => postSettlements(deps.db, now()));
    } catch (error) {
      deps.warn(`Регистр взаиморасчётов не проведён: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  post();
  return { post };
}
