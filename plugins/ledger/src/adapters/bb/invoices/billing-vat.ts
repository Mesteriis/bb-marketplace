// Warnings about Spanish IVA the register does not hold (K1 adds IVA only to manual invoices, where the rate and sum are
// written in the document at issue):
// - an invoice of a month's calculation or carried over, for a Spanish client: its total (as its PDF) has no IVA;
// - an advance of a Spanish client: its IVA counts as income for model 130 until it is set off (no refund in K1).
import type { StoredMove } from "../../../core/settlements/corrections.ts";
import type { ImportDatabase } from "../import.ts";
import { domesticClients, type InvoiceCatalog } from "./catalog.ts";

/** Invoices to Spanish clients whose total has no IVA: issued from a month's calculation or carried over. */
export function withoutVat(db: ImportDatabase, catalog: InvoiceCatalog) {
  const domestic = domesticClients(db);
  return catalog.invoices.filter(row => (row.source === "issued" || row.source === "imported") && row.state !== "draft"
    && row.clientId !== null && domestic(row.clientId) && row.baseMinor === undefined).map(row => row.id);
}

/** Contracts of Spanish clients holding an advance (by the register). */
export function advanceWithVat(db: ImportDatabase, stored: readonly StoredMove[]) {
  const domestic = domesticClients(db);
  const pools = new Map<string, bigint>();
  for (const move of stored) {
    if (move.invoiceId !== null || !domestic(move.clientId)) continue;
    pools.set(move.contractId, (pools.get(move.contractId) ?? 0n) - BigInt(move.minor));
  }
  return [...pools].filter(([, minor]) => minor > 0n).map(([contract]) => contract).sort();
}
