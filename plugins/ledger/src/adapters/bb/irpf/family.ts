// The family questionnaire for model 100: one record (married since, the spouse's residence and income, children). It
// is the owner's word, journalled with «IRPF»; «Фискальный радар» reads it through the narrow `FamilyStatusReader`.
import { familyStatus, type FamilyStatus, type FamilyStatusReader } from "../../../core/irpf/family.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const familyTable = "ledger_family_status";
export const familyTables = [familyTable] as const;
export const familyTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${familyTable} (
    id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL CHECK(json_valid(body)), author TEXT NOT NULL, at TEXT NOT NULL
  ) STRICT;`;

export function openFamilyStore(db: ImportDatabase): FamilyStatusReader & { save(author: string, value: FamilyStatus): boolean } {
  db.exec(familyTablesDdl);
  return {
    familyStatus() {
      const row = db.prepare(`SELECT body FROM ${familyTable} WHERE id=1`).get();
      if (!row) return null;
      try {
        return familyStatus.safeParse(JSON.parse(String(row.body))).data ?? null;
      } catch {
        return null;
      }
    },
    save(author, value) {
      const body = JSON.stringify(familyStatus.parse(value));
      if (db.prepare(`SELECT body FROM ${familyTable} WHERE id=1`).get()?.body === body) return false;
      db.prepare(`INSERT INTO ${familyTable} (id, body, author, at) VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET body=excluded.body, author=excluded.author, at=excluded.at`).run(body, author, new Date().toISOString());
      return true;
    },
  };
}

/** Backup check: the record reads as the questionnaire. */
export function verifyFamilyRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${familyTable}`).all()) {
    requireIntegrity(row.id === 1 && familyStatus.safeParse(parseJson(row.body)).success);
  }
}
