// Warnings about Spanish IVA the register does not hold (K1 adds IVA only to manual invoices, where the rate and sum are
// written in the document at issue):
// - an invoice of a month's calculation or carried over, for a Spanish client: its total (as its PDF) has no IVA;
// - an advance of a Spanish client: its IVA counts as income for model 130 until it is set off (no refund in K1).
import type { StoredMove } from "../../../core/settlements/corrections.ts";
import type { ImportDatabase } from "../import.ts";
import { domesticClients, type InvoiceCatalog } from "./catalog.ts";
import { settlementMovesTable } from "../settlements/schema.ts";
import { overpaidReceipts } from "../settlements/receivables.ts";
import type { OverpaidReceipt } from "../../../core/settlements/overpaid.ts";

/** Invoices to Spanish clients whose total has no IVA: issued from a month's calculation or carried over. */
export function withoutVat(db: ImportDatabase, catalog: InvoiceCatalog) {
  const domestic = domesticClients(db);
  return catalog.invoices.filter(row => (row.source === "issued" || row.source === "imported") && row.state !== "draft"
    && row.clientId !== null && domestic(row.clientId) && row.baseMinor === undefined).map(row => row.id);
}

/**
 * Contracts of Spanish clients holding an advance (by the register), by currency — an overpayment a correction made is
 * taken off its own currency only (small slice 4). `overpaid` — those overpayments, read from the register by default.
 */
export function advanceWithVat(db: ImportDatabase, stored: readonly StoredMove[], overpaid: readonly OverpaidReceipt[] = overpaidReceipts(db)) {
  const domestic = domesticClients(db);
  const pools = new Map<string, { contractId: string; minor: bigint }>();
  for (const move of stored) {
    if (move.invoiceId !== null || !domestic(move.clientId)) continue;
    const key = `${move.contractId}\u0000${move.currency}`;
    const pool = pools.get(key) ?? { contractId: move.contractId, minor: 0n };
    pools.set(key, { ...pool, minor: pool.minor - BigInt(move.minor) });
  }
  // An overpayment a correction made is not an advance to invoice: the accountant's question, said apart (small slice 3).
  for (const row of overpaid) {
    const pool = pools.get(`${row.contractId}\u0000${row.currency}`);
    if (pool) pool.minor -= BigInt(row.minor);
  }
  return [...new Set([...pools.values()].filter(pool => pool.minor > 0n).map(pool => pool.contractId))].sort();
}

const amountText = (minor: bigint) => {
  const digits = minor.toString().padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)}`;
};

/**
 * Advances of Spanish clients received within [from, to] and not set off in it (tax audit 18): their IVA is due on
 * receipt (LIVA art. 75.Dos), K1 has no invoice of an advance yet — 303 names them as not counted, never lower silently.
 */
export function advancesWithVatIn(db: ImportDatabase, from: string, to: string) {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(settlementMovesTable)) return [];
  const domestic = domesticClients(db);
  const pools = new Map<string, { contractId: string; currency: string; minor: bigint }>();
  for (const move of db.prepare(`SELECT client_id, contract_id, currency, minor FROM ${settlementMovesTable}
    WHERE invoice_id IS NULL AND date BETWEEN ? AND ?`).all(from, to)) {
    if (!domestic(String(move.client_id))) continue;
    const key = `${String(move.contract_id)}\u0000${String(move.currency)}`;
    const pool = pools.get(key) ?? { contractId: String(move.contract_id), currency: String(move.currency), minor: 0n };
    pool.minor -= BigInt(String(move.minor));
    pools.set(key, pool);
  }
  // The same here: what a correction freed is said by its own note in 303 (small slice 3).
  for (const row of overpaidReceipts(db)) {
    const pool = pools.get(`${row.contractId}\u0000${row.currency}`);
    if (pool && row.date >= from && row.date <= to) pool.minor -= BigInt(row.minor);
  }
  return [...pools.values()].filter(row => row.minor > 0n).sort((a, b) => a.contractId.localeCompare(b.contractId))
    .map(row => `Не учтено: авансы — договор ${row.contractId}: аванс ${amountText(row.minor)} ${row.currency} получен в квартале; `
      + "IVA начисляется при получении (LIVA ст. 75.Dos) — нужен счёт на аванс.");
}
