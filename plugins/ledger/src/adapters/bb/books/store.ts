// The record books' entries (K2a): one table, rows only added — a change is posted as a reversal and a new entry. Added
// beside the existing tables (none of them changes); copies carry it, copies of earlier versions restore without it.
import { bookEntry, type BookEntry } from "../../../core/books/model.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const booksTable = "ledger_books_entries";
export const booksTables = [booksTable] as const;
export const booksDdl = `
  CREATE TABLE IF NOT EXISTS ${booksTable} (
    seq INTEGER PRIMARY KEY NOT NULL, book TEXT NOT NULL, document TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;`;

export function openBooks(db: ImportDatabase) {
  db.exec(booksDdl);
  return {
    /** The entries that read; `damaged` — numbers of rows that do not (the guard names them, posting never reuses them). */
    read(): { entries: BookEntry[]; damaged: number[]; lastSeq: number } {
      const entries: BookEntry[] = [];
      const damaged: number[] = [];
      let lastSeq = 0;
      for (const row of db.prepare(`SELECT seq, book, document, body FROM ${booksTable} ORDER BY seq`).all()) {
        const seq = Number(row.seq);
        lastSeq = Math.max(lastSeq, seq);
        let parsed: BookEntry | undefined;
        try {
          parsed = bookEntry.safeParse(JSON.parse(String(row.body))).data;
        } catch {
          parsed = undefined;
        }
        if (parsed && parsed.seq === seq && parsed.book === row.book && parsed.document === row.document) entries.push(parsed);
        else damaged.push(seq);
      }
      return { entries, damaged, lastSeq };
    },
    /** Appends entries numbered after the last; a number already taken is refused (the books are never rewritten). */
    add(entries: readonly BookEntry[], at: string) {
      const insert = db.prepare(`INSERT INTO ${booksTable} (seq, book, document, body, at) VALUES (?, ?, ?, ?, ?)`);
      for (const entry of entries) insert.run(entry.seq, entry.book, entry.document, JSON.stringify(bookEntry.parse(entry)), at);
    },
  };
}
export type Books = ReturnType<typeof openBooks>;

/** Backup check: every row reads as an entry under its own number and book. */
export function verifyBookRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT seq, book, document, body FROM main.${booksTable}`).all()) {
    const parsed = bookEntry.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed && parsed.seq === Number(row.seq) && parsed.book === row.book && parsed.document === row.document);
  }
}
