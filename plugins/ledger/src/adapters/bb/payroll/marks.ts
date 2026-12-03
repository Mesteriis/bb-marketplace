// The owner's payroll decisions per incoming operation of the employment account. Backed up with the bank operations.
import { payrollMarkBody, type PayrollAction, type PayrollMarkBody } from "../../../core/payroll/contract.ts";
import type { PayrollMark } from "../../../core/payroll/matching.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const payrollMarksTable = "ledger_payroll_marks";

/** Created with the bank tables it refers to, so every profile that keeps operations can back the marks up. */
export const payrollMarksDdl = `CREATE TABLE IF NOT EXISTS ${payrollMarksTable} (
    account TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY (account, id),
    FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
  ) STRICT;`;

export function openPayrollMarks(db: ImportDatabase) {
  db.exec(payrollMarksDdl);
  const list = db.prepare(`SELECT id, body FROM ${payrollMarksTable} WHERE account=? ORDER BY id`);
  const find = db.prepare(`SELECT body FROM ${payrollMarksTable} WHERE account=? AND id=?`);
  const save = db.prepare(`INSERT INTO ${payrollMarksTable} VALUES (?, ?, ?) ON CONFLICT(account, id) DO UPDATE SET body=excluded.body`);
  const remove = db.prepare(`DELETE FROM ${payrollMarksTable} WHERE account=? AND id=?`);

  const parse = (value: unknown) => payrollMarkBody.parse(JSON.parse(String(value)));
  function all(account: string) {
    return list.all(account).map(row => ({ id: String(row.id), body: parse(row.body) }));
  }

  return {
    forAccount(account: string): PayrollMark[] {
      return all(account).map(({ id, body }) => ({ operation: id, label: body.label, unlinked: body.unlinked }));
    },
    /** Applies one action; the caller has checked the operation and, for links, the payment. */
    apply(account: string, operation: string, action: PayrollAction, context: Pick<PayrollMarkBody, "selection" | "author">) {
      if (action.kind === "clear") {
        remove.run(account, operation);
        return;
      }
      const saved = find.get(account, operation);
      const current: PayrollMarkBody = saved ? parse(saved.body)
        : { label: null, unlinked: [], ...context, recordedAt: new Date().toISOString() };
      let { label, unlinked } = current;
      if (action.kind === "unlink") {
        unlinked = [...new Set([...unlinked, action.payment])];
        if (label?.kind === "link" && label.payment === action.payment) label = null;
      } else {
        label = action;
        if (action.kind === "link") {
          unlinked = unlinked.filter(key => key !== action.payment);
          // One payment, one manual link: an earlier link of another operation gives way.
          for (const other of all(account)) {
            if (other.id !== operation && other.body.label?.kind === "link" && other.body.label.payment === action.payment) {
              save.run(account, other.id, JSON.stringify(payrollMarkBody.parse({ ...other.body, label: null })));
            }
          }
        }
      }
      const body = payrollMarkBody.parse({ ...current, ...context, label, unlinked, recordedAt: new Date().toISOString() });
      save.run(account, operation, JSON.stringify(body));
    },
  };
}

/** Backup check: every mark parses and belongs to an incoming operation of its account. */
export function verifyPayrollMarks(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT m.body, o.minor FROM main.${payrollMarksTable} m
    LEFT JOIN main.ledger_bank_operations o USING (account, id)`).all()) {
    const body = payrollMarkBody.safeParse(parseJson(row.body));
    requireIntegrity(body.success && typeof row.minor === "string" && /^[1-9][0-9]*$/.test(row.minor));
  }
}
