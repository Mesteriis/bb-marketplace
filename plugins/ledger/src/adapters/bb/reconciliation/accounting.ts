import { registryRecord, type Actor, type Settlement } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import type { createRegistryStore } from "../registry/store.ts";

export type AccountingSelection = Pick<Settlement, "clientId" | "contractId">;

export function accountingContext(db: ImportDatabase, registry: ReturnType<typeof createRegistryStore>, actor: Actor) {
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

  /** The one contract the account settles, or null; an account the autónomo's several contracts share has none (onAccount). */
  function byAccount(accountId: string) {
    const bound = onAccount(accountId);
    return bound.length === 1 ? bound[0] : null;
  }

  /** Every contract the account settles: several only for the autónomo's (slice 2b of fx income). */
  function onAccount(accountId: string) {
    return registry.settlementsByAccount(actor, { accountId });
  }

  /** An account the owner added (not one carried over from settlement keys). */
  function ownerAdded(accountId: string) {
    return Boolean(db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_owner_accounts'`).get()
      && db.prepare("SELECT 1 FROM ledger_owner_accounts WHERE id=? AND origin='owner'").get(accountId));
  }

  // Released accounts with history must never enter the legacy pool, nor accounts the owner added.
  function legacy(accountId: string) {
    return !onAccount(accountId).length && !ownerAdded(accountId) && !db.prepare(`SELECT 1 FROM ledger_registry_journal
      WHERE kind='settlement' AND json_extract(after_body, '$.accountId')=? LIMIT 1`).get(accountId);
  }

  /** An owner-added account that settles no contract: a client may pay into it, e.g. a personal account. */
  function ownAccount(accountId: string) {
    return ownerAdded(accountId) && !onAccount(accountId).length;
  }

  function invoiceArchive(scope: AccountingSelection) {
    if (current(scope)?.contour !== "autonomo") return null;
    const record = registry.contract(actor, scope.contractId);
    return record?.clientId === scope.clientId ? record.importedArchive ?? null : null;
  }

  function reservedArchives() {
    return db.prepare(`SELECT json_extract(k.body, '$.importedArchive') AS archive
      FROM ledger_registry_records k
      WHERE k.kind='contract' AND json_type(k.body, '$.importedArchive')='text'`)
      .all().map(row => String(row.archive));
  }

  function taxSelection(taxpayerId: string, clientId?: string): Settlement | null | undefined {
    const configured = db.prepare(`SELECT s.body FROM ledger_registry_records s JOIN ledger_registry_records c
      ON c.kind='client' AND c.id=json_extract(s.body, '$.clientId')
      WHERE s.kind='settlement' AND json_extract(c.body, '$.businessId')=?`).all(taxpayerId)
      .map(row => registryRecord.parse(JSON.parse(String(row.body))))
      .filter(row => row.kind === "settlement");
    if (configured.length) {
      // Archive periods are taxpayer-wide. Only a sole autonomous settlement can own them — or several on one account
      // (slice 2b of fx income; any number, any currency — review 1, finding 3): the account is the taxpayer's, and one of
      // its contracts speaks for it — the first in EUR by contract, otherwise the first by contract. Only the account counts.
      const eligible = configured.filter(row => row.contour === "autonomo");
      if (eligible.length > 1 && new Set(eligible.map(row => row.accountId)).size === 1) {
        const ordered = [...eligible].sort((a, b) => a.contractId.localeCompare(b.contractId));
        const chosen = ordered.find(row => row.currency === "EUR") ?? ordered[0];
        const speaker = current(chosen);
        return speaker && (clientId === undefined || eligible.some(row => row.clientId === clientId)) ? speaker : undefined;
      }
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

  return { contract, current, byAccount, onAccount, legacy, ownAccount, invoiceArchive, reservedArchives, taxSelection,
    rateOn: (query: Parameters<typeof registry.rateOn>[1]) => registry.rateOn(actor, query) };
}

export type AccountingContext = ReturnType<typeof accountingContext>;
