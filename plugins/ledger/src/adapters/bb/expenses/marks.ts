import { z } from "zod";
import {
  bankLink, effectiveCompensation, storedCompensation, type CompensationClaim, type CompensationMark, type StoredCompensation,
} from "../../../core/expenses/compensation.ts";
import type { ImportDatabase } from "../import.ts";
import { manualClaims } from "./manual-claims.ts";
import { legacyStandingSql } from "../settlements/legacy.ts";
import { receiptJson, warnMalformedReceipts } from "../reconciliation/receipt-json.ts";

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

type VersionRow = { contractId: string; month: string; version: number; latest: boolean; issued: boolean };
const keyOf = (projectId: string, expenseId: string) => JSON.stringify([projectId, expenseId]);

export function openExpenseMarks(db: ImportDatabase) {
  db.exec(marksSchema);
  db.exec(legacyCompensationsTable);
  const write = db.prepare(`INSERT INTO ${marksTable} VALUES (?, ?, ?)
    ON CONFLICT(project_id, expense_id) DO UPDATE SET body=excluded.body`);

  /**
   * Everything the marks depend on, read once: the owner's marks, earlier receipt confirmations, the clients of
   * projects and contracts, the calculation versions naming each expense and the payments of issued invoices.
   */
  function reader() {
    const own = new Map(db.prepare(`SELECT project_id, expense_id, body FROM ${marksTable}`).all()
      .map(row => [keyOf(String(row.project_id), String(row.expense_id)), storedMarks.parse(JSON.parse(String(row.body)))]));
    const legacy = new Set(db.prepare("SELECT DISTINCT project_id, expense_id FROM ledger_confirmed_compensations").all()
      .map(row => keyOf(String(row.project_id), String(row.expense_id))));
    // The registry may be unavailable: the marks still read, without clients.
    const clients = new Map(tableExists(db, "ledger_registry_records")
      ? db.prepare(`SELECT kind, id, json_extract(body, '$.clientId') AS client FROM ledger_registry_records
          WHERE kind IN ('project', 'contract')`).all().map(row => [`${row.kind}:${row.id}`, row.client])
      : []);
    const clientOf = (kind: "project" | "contract", id: string) => {
      const value = clients.get(`${kind}:${id}`);
      return typeof value === "string" ? value : undefined;
    };
    const versions = new Map<string, VersionRow[]>();
    if (tableExists(db, "ledger_billing_versions")) {
      for (const row of db.prepare(`SELECT json_extract(e.value, '$.projectId') AS project, json_extract(e.value, '$.expenseId') AS expense,
          v.contract_id, v.month, v.version,
          v.version=(SELECT max(n.version) FROM ledger_billing_versions n WHERE n.contract_id=v.contract_id AND n.month=v.month) AS latest,
          EXISTS (SELECT 1 FROM ledger_billing_documents d WHERE d.contract_id=v.contract_id AND d.month=v.month
            AND d.version=v.version AND json_extract(d.body, '$.kind')='issued') AS issued
        FROM ledger_billing_versions v JOIN json_each(v.body, '$.calculation.compensations') e`).all()) {
        const key = keyOf(String(row.project), String(row.expense));
        versions.set(key, [...versions.get(key) ?? [], { contractId: String(row.contract_id), month: String(row.month),
          version: Number(row.version), latest: Boolean(row.latest), issued: Boolean(row.issued) }]);
      }
    }
    const paid = new Map<string, string>();
    if (tableExists(db, "ledger_settlement_moves")) {
      // K1: an invoice of a month's calculation is paid in full when its rest in the settlements register is 0 — whichever
      // path paid it — on the date of its last payment; a voided or replaced one is not «paid».
      for (const row of db.prepare(`SELECT invoice_id, sum(CAST(minor AS INTEGER)) AS rest, sum(kind='void') AS voided,
          max(CASE WHEN kind IN ('payment', 'fee', 'offset', 'transfer') THEN date END) AS date
        FROM ledger_settlement_moves WHERE invoice_id LIKE 'ledger:%' GROUP BY invoice_id`).all()) {
        const [, contract, month, version] = /^ledger:(.+):([0-9]{4}-[0-9]{2}):([0-9]+)$/u.exec(String(row.invoice_id)) ?? [];
        if (contract && row.date !== null && !Number(row.voided) && Number(row.rest) <= 0) {
          paid.set(JSON.stringify([contract, month, Number(version)]), String(row.date));
        }
      }
    }
    if (tableExists(db, "ledger_bank_payments")) {
      warnMalformedReceipts(db, "ledger_bank_payments");
      for (const row of db.prepare(`SELECT json_extract(${receiptJson("p")}, '$.issued.contractId') AS contract,
          json_extract(${receiptJson("p")}, '$.issued.month') AS month, json_extract(${receiptJson("p")}, '$.issued.version') AS version,
          max(b.date) AS date, min(CAST(json_extract(${receiptJson("p")}, '$.balance.remainingMinor') AS INTEGER)) AS remaining
        FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id)
        WHERE json_type(${receiptJson("p")}, '$.issued')='object' AND ${legacyStandingSql(db, "p")} GROUP BY contract, month, version`).all()) {
        const key = JSON.stringify([row.contract, row.month, Number(row.version)]);
        if (row.date !== null && Number(row.remaining) <= 0 && !paid.has(key)) paid.set(key, String(row.date));
      }
    }

    const manual = manualClaims(db, keyOf);

    /** The owner's marks; an earlier confirmed receipt reads as «к компенсации» of the project's client. */
    function stored({ projectId, expenseId }: Key): StoredMarks {
      const key = keyOf(projectId, expenseId);
      const value = own.get(key);
      if (value) return value;
      const client = legacy.has(key) ? clientOf("project", projectId) : undefined;
      return { compensation: client ? { state: "due", clientId: client } : { state: "none" } };
    }

    /**
     * The confirmed calculation holding the expense: the latest version of its month or an issued one. Its invoice
     * is paid once any issued version of that month naming the expense is paid in full.
     */
    function claim({ projectId, expenseId }: Key): CompensationClaim | null {
      const rows = versions.get(keyOf(projectId, expenseId)) ?? [];
      const [owner] = rows.filter(row => row.latest || row.issued)
        .sort((a, b) => Number(b.issued) - Number(a.issued) || b.version - a.version);
      if (!owner) return manual.get(keyOf(projectId, expenseId)) ?? null;
      const { contractId, month } = owner;
      const paidOn = rows.filter(row => row.issued && row.contractId === contractId && row.month === month)
        .map(row => paid.get(JSON.stringify([contractId, month, row.version]))).filter((day): day is string => !!day).sort().at(-1) ?? null;
      return { invoice: { contractId, month }, clientId: clientOf("contract", contractId) ?? contractId, paidOn };
    }

    function view(key: Key): { stored: StoredMarks; compensation: CompensationMark; locked: boolean } {
      const value = stored(key);
      const held = claim(key);
      return { stored: value, compensation: effectiveCompensation(value.compensation, held), locked: held !== null };
    }

    /** Any version of any calculation names the expense: backups check its originals under that project. */
    const everCalculated = ({ projectId, expenseId }: Key) => (versions.get(keyOf(projectId, expenseId)) ?? []).length > 0;

    return { stored, claim, view, everCalculated };
  }

  return {
    reader,
    stored: (key: Key) => reader().stored(key),
    claim: (key: Key) => reader().claim(key),
    view: (key: Key) => reader().view(key),
    everCalculated: (key: Key) => reader().everCalculated(key),
    save({ projectId, expenseId }: Key, value: { compensation: StoredCompensation; spent?: StoredMarks["spent"] }) {
      write.run(projectId, expenseId, JSON.stringify(storedMarks.parse(value)));
    },
  };
}
