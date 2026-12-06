import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { expense, original, type Expense, type Original } from "../../../core/expenses/contracts.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { marksSchema } from "./marks.ts";

type StoredOriginal = Original & { bytes: Buffer };
type OriginalRow = { id: string; expense_id: string; details: string; bytes: Uint8Array };

function corruptOriginal(): never {
  throw new Error("Нарушена целостность оригинала расхода.");
}

export function openExpenseStore(db: ReturnType<BbPluginApi["storage"]["database"]>) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_expenses (
      project_id TEXT NOT NULL, id TEXT NOT NULL, details TEXT NOT NULL,
      PRIMARY KEY (project_id, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_expense_originals (
      project_id TEXT NOT NULL, id TEXT NOT NULL, expense_id TEXT NOT NULL,
      details TEXT NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY (project_id, id),
      FOREIGN KEY (project_id, expense_id) REFERENCES ledger_expenses(project_id, id)
    ) STRICT;
    ${marksSchema}
  `);
  const save = db.prepare<[string, string, string]>(`
    INSERT INTO ledger_expenses VALUES (?, ?, ?)
    ON CONFLICT(project_id, id) DO UPDATE SET details=excluded.details
  `);
  const create = db.prepare<[string, string, string], { id: string }>(`
    INSERT INTO ledger_expenses VALUES (?, ?, ?)
    ON CONFLICT(project_id, id) DO NOTHING RETURNING id
  `);
  const list = db.prepare<[string, string], { details: string }>(`
    SELECT details FROM ledger_expenses WHERE project_id=? AND id>? ORDER BY id LIMIT 100
  `);
  const addOriginal = db.prepare<[string, string, Uint8Array, string, string], { id: string }>(`
    INSERT INTO ledger_expense_originals
    SELECT project_id, ?, id, ?, ? FROM ledger_expenses WHERE project_id=? AND id=?
    ON CONFLICT(project_id, id) DO NOTHING RETURNING id
  `);
  const findOriginal = db.prepare<[string, string], OriginalRow>(`
    SELECT id, expense_id, details, bytes FROM ledger_expense_originals WHERE project_id=? AND id=?
  `);
  const fetchOriginal = db.prepare<[string, string, string], OriginalRow>(`
    SELECT id, expense_id, details, bytes FROM ledger_expense_originals WHERE project_id=? AND expense_id=? AND id=?
  `);
  const listOriginals = db.prepare<[string, string, string], Omit<OriginalRow, "bytes">>(`
    SELECT id, expense_id, details FROM ledger_expense_originals
    WHERE project_id=? AND expense_id=? AND id>? ORDER BY id LIMIT 100
  `);
  const nextOriginal = db.prepare<[string, string], OriginalRow>(`
    SELECT id, expense_id, details, bytes FROM ledger_expense_originals WHERE project_id=? AND id>? ORDER BY id LIMIT 1
  `);

  const listAll = db.prepare<[], { details: string }>("SELECT details FROM ledger_expenses ORDER BY project_id, id");
  const findExpense = db.prepare<[string, string], { details: string }>("SELECT details FROM ledger_expenses WHERE project_id=? AND id=?");
  const listAllOriginals = db.prepare<[], Omit<OriginalRow, "bytes"> & { project_id: string }>(`
    SELECT project_id, id, expense_id, details FROM ledger_expense_originals ORDER BY project_id, expense_id, id
  `);

  const nextSelectedOriginal = db.prepare<[string, string, string], OriginalRow>(`
    SELECT id, expense_id, details, bytes FROM ledger_expense_originals
    WHERE project_id=? AND id>? AND expense_id IN (SELECT value FROM json_each(?))
    ORDER BY id LIMIT 1
  `);

  function describe(row: Omit<OriginalRow, "bytes">, projectId: string): Original {
    let metadata: Original;
    try {
      metadata = original.parse(JSON.parse(row.details));
    } catch {
      corruptOriginal();
    }
    if (metadata.projectId !== projectId || metadata.id !== row.id || metadata.expenseId !== row.expense_id) {
      corruptOriginal();
    }
    return metadata;
  }

  function verified(row: OriginalRow, projectId: string): StoredOriginal {
    const metadata = describe(row, projectId);
    if (row.bytes.length !== metadata.size || sha256(row.bytes) !== metadata.sha256) corruptOriginal();
    return { ...metadata, bytes: Buffer.from(row.bytes) };
  }

  return {
    create(value: Expense) {
      return create.get(value.projectId, value.id, JSON.stringify(value)) ? value : null;
    },
    save(value: Expense) {
      save.run(value.projectId, value.id, JSON.stringify(value));
      return value;
    },
    /** Another project holding an expense of this id (an id names one expense across projects: a move keeps it). */
    elsewhere(projectId: string, id: string): string | null {
      const row = db.prepare<[string, string], { project_id: string }>("SELECT project_id FROM ledger_expenses WHERE id=? AND project_id<>? LIMIT 1").get(id, projectId);
      return row ? String(row.project_id) : null;
    },
    list(projectId: string, after = "") {
      return list.all(projectId, after).map(row => expense.parse(JSON.parse(row.details)));
    },
    /** Every expense of every project and the general ledger: the owner's compensation screen reads them together. */
    all() {
      return listAll.all().map(row => expense.parse(JSON.parse(row.details)));
    },
    find(projectId: string, id: string) {
      const row = findExpense.get(projectId, id);
      return row ? expense.parse(JSON.parse(row.details)) : undefined;
    },
    /** Metadata of every original, without the bytes. */
    allOriginals() {
      return listAllOriginals.all().map(row => describe(row, row.project_id));
    },
    listOriginals(projectId: string, expenseId: string, after = "") {
      return listOriginals.all(projectId, expenseId, after).map(row => describe(row, projectId));
    },
    getOriginal(projectId: string, expenseId: string, originalId: string) {
      const row = fetchOriginal.get(projectId, expenseId, originalId);
      return row && verified(row, projectId);
    },
    saveOriginal(value: Original, bytes: Buffer) {
      const { projectId, id, expenseId } = value;
      if (addOriginal.get(id, JSON.stringify(value), bytes, projectId, expenseId)) return value;
      const existing = findOriginal.get(projectId, id);
      if (!existing) return null;
      const { bytes: savedBytes, ...metadata } = verified(existing, projectId);
      if (!savedBytes.equals(bytes)) throw new Error("Сохранённый оригинал отличается от загрузки.");
      return metadata;
    },
    *readOriginals(projectId: string, expenseIds?: readonly string[]): IterableIterator<StoredOriginal> {
      z.string().min(1).max(256).parse(projectId);
      if (expenseIds?.length === 0) return;
      const selection = expenseIds === undefined ? undefined : JSON.stringify(expenseIds);
      const next = (after: string) => selection === undefined
        ? nextOriginal.get(projectId, after)
        : nextSelectedOriginal.get(projectId, after, selection);
      let after = "";
      for (let row = next(after); row; row = next(after)) {
        const value = verified(row, projectId);
        yield value;
        after = value.id;
      }
    },
  };
}
