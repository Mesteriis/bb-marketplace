import { z } from "zod";
import { manual } from "../../../core/billing/contracts.ts";
import { expense, original } from "../../../core/expenses/contracts.ts";
import { storedMarks } from "../expenses/marks.ts";
import { journalEntry } from "../../../core/registry/model.ts";
import { entry as timeEntry } from "../../../core/time/contract.ts";
import type { ImportDatabase } from "../import.ts";
import { parseJson, requireIntegrity } from "./integrity.ts";

const count = z.int().nonnegative();
const totals = z.object({
  invoices: z.array(z.object({ period: z.string(), currency: z.string(), count, minor: z.string().regex(/^\d+$/) })),
  worklogs: z.array(z.object({ period: z.string(), connection: z.string(), count, seconds: z.string().regex(/^\d+$/) })),
});
const summary = totals.extend({
  token: z.hash("sha256"),
  counts: z.object({ insert: count, update: count, same: count, stale: count, conflict: count }),
  matched: totals,
  differences: z.array(z.object({ key: z.array(z.union([z.string(), z.int()])), action: z.enum(["stale", "conflict"]) })),
});
const compensation = z.strictObject({ minor: expense.shape.minor, currency: expense.shape.currency, confirmedAt: z.iso.datetime() });

export function verifyPersistedData(db: ImportDatabase) {
  for (const row of db.prepare("SELECT token, summary FROM main.mactower_import_runs").all()) {
    const record = summary.safeParse(parseJson(row.summary));
    requireIntegrity(record.success && record.data.token === row.token);
  }
  for (const row of db.prepare("SELECT * FROM main.ledger_registry_journal").all()) {
    const record = journalEntry.safeParse({
      sequence: row.sequence, actorId: row.actor_id, at: row.at, kind: row.kind, recordId: row.record_id, action: row.action,
      before: row.before_body === null ? null : parseJson(row.before_body), after: parseJson(row.after_body),
    });
    requireIntegrity(record.success);
    const { kind, recordId, before, after } = record.data;
    requireIntegrity(after.kind === kind && after.id === recordId &&
      (before === null || (before.kind === kind && before.id === recordId)));
  }
  for (const row of db.prepare("SELECT * FROM main.ledger_time_entries").all()) {
    const record = timeEntry.safeParse(parseJson(row.payload));
    requireIntegrity(record.success && record.data.id === row.id && record.data.state === row.state &&
      record.data.sourceId === row.meeting_id && record.data.remoteId === row.remote_id &&
      (record.data.target.jira?.instance ?? null) === row.instance);
  }
  // A meeting is written once: every claim belongs to a meeting entry.
  for (const row of db.prepare(`SELECT c.subject, e.payload FROM main.ledger_meeting_claims c
    LEFT JOIN main.ledger_time_entries e ON e.id=c.entry_id`).all()) {
    const record = row.payload === null ? null : timeEntry.safeParse(parseJson(row.payload));
    requireIntegrity(record?.success && record.data.source === "meeting");
  }
  for (const row of db.prepare("SELECT body FROM main.ledger_billing_confirmations").all()) {
    requireIntegrity(manual.safeParse(parseJson(row.body)).success);
  }
  for (const row of db.prepare(`SELECT c.*, o.expense_id AS original_expense_id, o.details
    FROM main.ledger_confirmed_compensations c
    LEFT JOIN main.ledger_expense_originals o ON o.project_id=c.project_id AND o.id=c.receipt_id`).all()) {
    requireIntegrity(compensation.safeParse({ minor: row.minor, currency: row.currency, confirmedAt: row.confirmed_at }).success);
    const receipt = original.safeParse(parseJson(row.details));
    requireIntegrity(row.expense_id === row.original_expense_id && receipt.success && receipt.data.kind === "receipt");
  }
  for (const row of db.prepare("SELECT body FROM main.ledger_expense_marks").all()) {
    requireIntegrity(storedMarks.safeParse(parseJson(row.body)).success);
  }
}
