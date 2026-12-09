// K3c-1, the dry mode: a writer of the autónomo asks the period gate at its write and, when K3c would refuse it (or take it
// as a late entry or a storno), leaves a line «отказал бы» — what, whose document, the day, the period, the text and the
// way out. Nothing is refused: the write goes on as before, its answer and its errors unchanged. Append only; the line is
// written in the writer's own transaction (a rolled-back write leaves none) and never fails the writer. Reads write nothing.
import { z } from "zod";
import { expenseEditVerdict, periodGate, type GateAction, type GateVerdict } from "../../../core/periods/gate.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";
import { stateSources } from "./state-sources.ts";

export const periodDryTable = "ledger_period_dry";
export const periodDryTables = [periodDryTable] as const;
export const periodDryDdl = `
  CREATE TABLE IF NOT EXISTS ${periodDryTable} (
    sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;`;

const day = z.iso.date();
export const dryLine = z.strictObject({
  id: z.string().min(1).max(100), at: z.iso.datetime(), action: z.string().min(1).max(40), document: z.string().min(1).max(1000), day,
  period: z.string().min(1).max(40), state: z.enum(["closed", "filed", "closed_year", "invoiced"]), kind: z.enum(["refuse", "late", "storno"]),
  text: z.string().min(1).max(2000), path: z.string().min(1).max(100),
  /** A rule the owner has not decided yet (questions 3, 5, 6 of §6.8): the line shows what it would catch. */
  preliminary: z.literal(true).optional(),
});
export type DryLine = z.output<typeof dryLine>;

const has = (db: ImportDatabase) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(periodDryTable));

const line = (action: GateAction, document: string, day: string, verdict: GateVerdict) => dryLine.parse({ id: crypto.randomUUID(), at: new Date().toISOString(),
  action, document, day, period: verdict.period, state: verdict.state, kind: verdict.kind, text: verdict.text, path: verdict.path });
function write(db: ImportDatabase, lines: readonly DryLine[]) {
  if (!lines.length) return 0;
  db.exec(periodDryDdl);
  const insert = db.prepare(`INSERT INTO ${periodDryTable} (id, body) VALUES (?, ?)`);
  for (const own of lines) insert.run(own.id, JSON.stringify(own));
  return lines.length;
}

/**
 * The gate asked in dry mode for each day the write touches (an edit: the old day and the new one): a line for each that
 * K3c would not let through as it is. Never throws — the dry mode changes no write.
 */
export function noteGate(db: ImportDatabase, action: GateAction, document: string, days: readonly (string | null | undefined)[],
  /** K3c-7: what the writer knows of the write that the rule asks (a payment of an invoice in another currency outside the EU). */
  detail: { fxIncome?: boolean } = {}) {
  try {
    const own = [...new Set(days.filter((item): item is string => typeof item === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(item)))];
    if (!own.length) return 0;
    const sources = { ...stateSources(db), ...detail };
    return write(db, own.flatMap(item => {
      const verdict = periodGate(sources, item, action);
      return verdict.kind === "allow" ? [] : [line(action, document, item, verdict)];
    }));
  } catch {
    return 0;
  }
}

/** An expense's edit: a move of its date is asked for the old day and the new, any other edit for its day. */
export function noteExpenseEdit(db: ImportDatabase, document: string, was: string | null | undefined, day: string) {
  try {
    const found = expenseEditVerdict(stateSources(db), was, day);
    return found ? write(db, [line(found.action, document, found.day, found.verdict)]) : 0;
  } catch {
    return 0;
  }
}

/** A line of a rule outside the table §6.4 (the owner's questions 3, 5, 6): written as is, in the writer's transaction. */
export function noteLine(db: ImportDatabase, line: Omit<DryLine, "id" | "at" | "kind" | "preliminary">) {
  try {
    const own = dryLine.parse({ id: crypto.randomUUID(), at: new Date().toISOString(), kind: "refuse", preliminary: true, ...line });
    db.exec(periodDryDdl);
    db.prepare(`INSERT INTO ${periodDryTable} (id, body) VALUES (?, ?)`).run(own.id, JSON.stringify(own));
    return 1;
  } catch {
    return 0;
  }
}

/** The lines in order; a read never creates the table. */
export function dryLines(db: ImportDatabase): DryLine[] {
  if (!has(db)) return [];
  return db.prepare(`SELECT body FROM ${periodDryTable} ORDER BY sequence`).all().flatMap(row => {
    const parsed = dryLine.safeParse(JSON.parse(String(row.body)));
    return parsed.success ? [parsed.data] : [];
  });
}

/** Backup check: every row reads as a line under its own id. */
export function verifyPeriodDryRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${periodDryTable}`).all()) {
    requireIntegrity(dryLine.safeParse(parseJson(row.body)).data?.id === row.id);
  }
}
