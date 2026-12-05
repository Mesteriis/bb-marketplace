// Tables of the settlements register and its documents (payments over invoices, unlinks, advance offsets). Kept
// verbatim: backups fingerprint this DDL. The register only grows: no code path updates or deletes its rows.
import {
  advanceOffset, legacyTerms, legacyUnlink, move, numberDecision, paymentUnlink, settlementPayment, settlementRepair,
} from "../../../core/settlements/contract.ts";
import { numberKey } from "../../../core/settlements/numbers.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const settlementPaymentsTable = "ledger_settlement_payments";
export const paymentUnlinksTable = "ledger_settlement_unlinks";
export const advanceOffsetsTable = "ledger_advance_offsets";
export const settlementMovesTable = "ledger_settlement_moves";
/** Corrections of the register the owner confirmed: what was reversed and posted again. */
export const settlementRepairsTable = "ledger_settlement_repairs";
/**
 * A receipt the earlier bank reconciliation linked to one invoice after K1: the invoice's rest in the register before it,
 * how much the invoice took and the advance the rest of it became. Its `ledger_bank_payments` row stays as it was.
 */
export const legacyTermsTable = "ledger_legacy_payment_terms";
/** Unlinking a link of the earlier bank reconciliation: its moves are reversed, its row stays. */
export const legacyUnlinksTable = "ledger_legacy_unlinks";
/** The owner's word on a conflict of numbers, in the order given: the last one for a number is in force. */
export const numberDecisionsTable = "ledger_number_decisions";
export const settlementTables = [settlementPaymentsTable, paymentUnlinksTable, advanceOffsetsTable, settlementMovesTable,
  settlementRepairsTable, legacyTermsTable, legacyUnlinksTable, numberDecisionsTable] as const;

export const settlementTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${settlementPaymentsTable} (
    id TEXT PRIMARY KEY NOT NULL, account TEXT NOT NULL, operation_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS ${settlementPaymentsTable}_operation ON ${settlementPaymentsTable} (account, operation_id);
  CREATE TABLE IF NOT EXISTS ${paymentUnlinksTable} (
    id TEXT PRIMARY KEY NOT NULL, payment_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(json_valid(body)),
    FOREIGN KEY (payment_id) REFERENCES ${settlementPaymentsTable}(id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${advanceOffsetsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${settlementMovesTable} (
    id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL, contract_id TEXT NOT NULL, currency TEXT NOT NULL, date TEXT NOT NULL,
    kind TEXT NOT NULL, invoice_id TEXT, document TEXT NOT NULL, minor TEXT NOT NULL, reverses TEXT, posted_at TEXT NOT NULL,
    base TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS ${settlementMovesTable}_scope ON ${settlementMovesTable} (client_id, contract_id, currency, date);
  CREATE INDEX IF NOT EXISTS ${settlementMovesTable}_invoice ON ${settlementMovesTable} (invoice_id);
  CREATE TABLE IF NOT EXISTS ${settlementRepairsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${legacyTermsTable} (
    account TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY (account, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${legacyUnlinksTable} (
    account TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY (account, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${numberDecisionsTable} (
    id TEXT PRIMARY KEY NOT NULL, number_key TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;`;

/** Backup check: every document reads as what it is and carries its own key; every move is well formed. */
export function verifySettlementRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, account, operation_id, body FROM main.${settlementPaymentsTable}`).all()) {
    const parsed = settlementPayment.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.account === row.account && parsed?.operationId === row.operation_id);
  }
  for (const row of db.prepare(`SELECT id, payment_id, body FROM main.${paymentUnlinksTable}`).all()) {
    const parsed = paymentUnlink.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.paymentId === row.payment_id);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${advanceOffsetsTable}`).all()) {
    requireIntegrity(advanceOffset.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses, base
    FROM main.${settlementMovesTable}`).all()) {
    const { base, ...rest } = moveOf(row);
    requireIntegrity(move.safeParse(rest).success && base.length > 0);
  }
  for (const row of db.prepare(`SELECT t.account, t.id, t.body, p.id AS linked FROM main.${legacyTermsTable} t
    LEFT JOIN main.ledger_bank_payments p ON p.account=t.account AND p.id=t.id`).all()) {
    requireIntegrity(legacyTerms.safeParse(parseJson(row.body)).success && row.linked !== null);
  }
  for (const row of db.prepare(`SELECT u.account, u.id, u.body, p.id AS linked FROM main.${legacyUnlinksTable} u
    LEFT JOIN main.ledger_bank_payments p ON p.account=u.account AND p.id=u.id`).all()) {
    requireIntegrity(legacyUnlink.safeParse(parseJson(row.body)).success && row.linked !== null);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${settlementRepairsTable}`).all()) {
    requireIntegrity(settlementRepair.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT id, number_key, body FROM main.${numberDecisionsTable}`).all()) {
    const parsed = numberDecision.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed !== undefined && parsed.id === row.id && numberKey(parsed.contractId, parsed.year, parsed.number) === row.number_key);
  }
}

export function moveOf(row: Record<string, unknown>) {
  return {
    id: String(row.id), clientId: String(row.client_id), contractId: String(row.contract_id), currency: String(row.currency),
    date: String(row.date), kind: String(row.kind) as never, invoiceId: row.invoice_id === null ? null : String(row.invoice_id),
    document: String(row.document), minor: String(row.minor), reverses: row.reverses === null ? null : String(row.reverses),
    base: String(row.base ?? row.id),
  };
}
