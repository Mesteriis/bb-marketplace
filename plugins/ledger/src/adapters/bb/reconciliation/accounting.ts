import { registryRecord, type Actor, type Settlement } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import type { createRegistryStore } from "../registry/store.ts";

export type AccountingSelection = Pick<Settlement, "clientId" | "contractId">;

export function accountingContext(db: ImportDatabase, registry: ReturnType<typeof createRegistryStore>, actor: Actor,
  billingContractId: string, archive: string) {
  function contract(contractId: string) {
    const row = db.prepare(`SELECT c.id AS clientId, json_extract(c.body, '$.businessId') AS taxpayerId
      FROM ledger_registry_records k JOIN ledger_registry_records c
        ON c.kind='client' AND c.id=json_extract(k.body, '$.clientId')
      WHERE k.kind='contract' AND k.id=?`).get(contractId);
    return row && { clientId: String(row.clientId), taxpayerId: String(row.taxpayerId), contractId };
  }

  function current(scope: AccountingSelection) {
    return registry.settlementForContract(actor, scope);
  }

  function byAccount(accountId: string) {
    return registry.settlementByAccount(actor, { accountId });
  }

  // Released accounts with history must never enter the legacy pool.
  function legacy(accountId: string) {
    return !byAccount(accountId) && !db.prepare(`SELECT 1 FROM ledger_registry_journal
      WHERE kind='settlement' AND json_extract(after_body, '$.accountId')=? LIMIT 1`).get(accountId);
  }

  function billing() {
    const owner = contract(billingContractId);
    return owner && { ...owner, settlement: current(owner) };
  }

  function invoiceArchive(scope: AccountingSelection) {
    const context = billing();
    return context?.clientId === scope.clientId && context.contractId === scope.contractId &&
      context.settlement?.contour === "autonomo" ? archive : null;
  }

  function reservedArchive() {
    return billing()?.settlement ? archive : null;
  }

  function taxSelection(taxpayerId: string, clientId?: string): Settlement | null | undefined {
    const configured = db.prepare(`SELECT s.body FROM ledger_registry_records s JOIN ledger_registry_records c
      ON c.kind='client' AND c.id=json_extract(s.body, '$.clientId')
      WHERE s.kind='settlement' AND json_extract(c.body, '$.businessId')=?`).all(taxpayerId)
      .map(row => registryRecord.parse(JSON.parse(String(row.body))))
      .filter(row => row.kind === "settlement");
    if (configured.length) {
      // Archive periods are taxpayer-wide. Only a sole autonomous settlement can own them.
      const eligible = configured.filter(row => row.contour === "autonomo");
      const only = eligible[0] && current(eligible[0]);
      return eligible.length === 1 && only?.currency === "EUR" &&
        (clientId === undefined || clientId === only.clientId) ? only : undefined;
    }
    // A wholly unconfigured taxpayer has only the legacy archive and bank pool.
    // In that pool an explicitly selected client must still be identifiable.
    if (clientId === undefined) return null;
    const clients = db.prepare(`SELECT id FROM ledger_registry_records WHERE kind='client'
      AND json_extract(body, '$.businessId')=? LIMIT 2`).all(taxpayerId);
    return clients.length === 1 && clients[0]?.id === clientId ? null : undefined;
  }

  return { contract, current, legacy, billing, invoiceArchive, reservedArchive, taxSelection };
}

export type AccountingContext = ReturnType<typeof accountingContext>;
