import { z } from "zod";
import {
  bankLink, effectiveCompensation, storedCompensation, type CompensationClaim, type CompensationMark, type StoredCompensation,
} from "../../../core/expenses/compensation.ts";
import type { ImportDatabase } from "../import.ts";

/** The receipt confirmations of earlier versions. Kept verbatim: backups fingerprint this DDL. */
export const legacyCompensationsTable = `CREATE TABLE IF NOT EXISTS ledger_confirmed_compensations (
    project_id TEXT NOT NULL, expense_id TEXT NOT NULL, receipt_id TEXT NOT NULL,
    minor TEXT NOT NULL, currency TEXT NOT NULL, confirmed_at TEXT NOT NULL,
    PRIMARY KEY (project_id, expense_id, receipt_id),
    FOREIGN KEY (project_id, receipt_id) REFERENCES ledger_expense_originals(project_id, id)
  ) STRICT`;

export const marksTable = "ledger_expense_marks";
export const marksSchema = `CREATE TABLE IF NOT EXISTS ${marksTable} (
      project_id TEXT NOT NULL, expense_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
      PRIMARY KEY (project_id, expense_id),
      FOREIGN KEY (project_id, expense_id) REFERENCES ledger_expenses(project_id, id)
    ) STRICT;`;

/** One expense's own marks: the compensation the owner set and the optional statement debit it was spent with. */
export const storedMarks = z.strictObject({ compensation: storedCompensation, spent: bankLink.optional() });
export type StoredMarks = z.infer<typeof storedMarks>;

type Key = { projectId: string; expenseId: string };

function tableExists(db: ImportDatabase, table: string) {
  return Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table));
}

export function openExpenseMarks(db: ImportDatabase) {
  db.exec(marksSchema);
  db.exec(legacyCompensationsTable);
  const read = db.prepare(`SELECT body FROM ${marksTable} WHERE project_id=? AND expense_id=?`);
  const write = db.prepare(`INSERT INTO ${marksTable} VALUES (?, ?, ?)
    ON CONFLICT(project_id, expense_id) DO UPDATE SET body=excluded.body`);
  const legacy = db.prepare("SELECT 1 FROM ledger_confirmed_compensations WHERE project_id=? AND expense_id=? LIMIT 1");
  // The registry may be unavailable: its records are read when needed.
  const clientOf = (kind: "project" | "contract", id: string) => tableExists(db, "ledger_registry_records")
    ? db.prepare("SELECT json_extract(body, '$.clientId') AS client FROM ledger_registry_records WHERE kind=? AND id=?").get(kind, id)?.client
    : undefined;

  /** The owner's marks; an earlier confirmed receipt reads as «к компенсации» of the project's client. */
  function stored({ projectId, expenseId }: Key): StoredMarks {
    const row = read.get(projectId, expenseId);
    if (row) return storedMarks.parse(JSON.parse(String(row.body)));
    const client = legacy.get(projectId, expenseId) ? clientOf("project", projectId) : undefined;
    return { compensation: typeof client === "string" ? { state: "due", clientId: client } : { state: "none" } };
  }

  /** The confirmed calculation holding the expense: the latest version of its month or an issued one. */
  function claim({ projectId, expenseId }: Key): CompensationClaim | null {
    if (!tableExists(db, "ledger_billing_versions")) return null;
    const owners = db.prepare(`SELECT v.contract_id, v.month, v.version,
        EXISTS (SELECT 1 FROM ledger_billing_documents d WHERE d.contract_id=v.contract_id AND d.month=v.month
          AND d.version=v.version AND json_extract(d.body, '$.kind')='issued') AS issued
      FROM ledger_billing_versions v JOIN json_each(v.body, '$.calculation.compensations') e
      WHERE json_extract(e.value, '$.projectId')=? AND json_extract(e.value, '$.expenseId')=?
        AND (v.version=(SELECT max(n.version) FROM ledger_billing_versions n WHERE n.contract_id=v.contract_id AND n.month=v.month)
          OR EXISTS (SELECT 1 FROM ledger_billing_documents d WHERE d.contract_id=v.contract_id
            AND d.month=v.month AND d.version=v.version AND json_extract(d.body, '$.kind')='issued'))
      ORDER BY issued DESC, v.version DESC LIMIT 1`).get(projectId, expenseId);
    if (!owners) return null;
    const contractId = String(owners.contract_id);
    const month = String(owners.month);
    const client = clientOf("contract", contractId);
    return { invoice: { contractId, month }, clientId: typeof client === "string" ? client : contractId,
      paidOn: owners.issued ? paidOn(contractId, month, Number(owners.version)) : null };
  }

  /** The day the issued invoice was paid in full by the bank reconciliation. */
  function paidOn(contractId: string, month: string, version: number) {
    if (!tableExists(db, "ledger_bank_payments")) return null;
    const row = db.prepare(`SELECT max(b.date) AS date,
        min(CAST(json_extract(p.receipt, '$.balance.remainingMinor') AS INTEGER)) AS remaining
      FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id)
      WHERE json_extract(p.receipt, '$.issued.contractId')=? AND json_extract(p.receipt, '$.issued.month')=?
        AND json_extract(p.receipt, '$.issued.version')=?`).get(contractId, month, version);
    return row && row.date !== null && Number(row.remaining) <= 0 ? String(row.date) : null;
  }

  /** Any version of any calculation names the expense: backups check its originals under that project. */
  function everCalculated({ projectId, expenseId }: Key) {
    if (!tableExists(db, "ledger_billing_versions")) return false;
    return Boolean(db.prepare(`SELECT 1 FROM ledger_billing_versions v JOIN json_each(v.body, '$.calculation.compensations') e
      WHERE json_extract(e.value, '$.projectId')=? AND json_extract(e.value, '$.expenseId')=? LIMIT 1`).get(projectId, expenseId));
  }

  function view(key: Key): { stored: StoredMarks; compensation: CompensationMark; locked: boolean } {
    const own = stored(key);
    const held = claim(key);
    return { stored: own, compensation: effectiveCompensation(own.compensation, held), locked: held !== null };
  }

  return {
    stored, claim, view, everCalculated,
    save({ projectId, expenseId }: Key, value: { compensation: StoredCompensation; spent?: StoredMarks["spent"] }) {
      write.run(projectId, expenseId, JSON.stringify(storedMarks.parse(value)));
    },
  };
}
