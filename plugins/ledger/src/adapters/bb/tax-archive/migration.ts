import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";

export function migrateTaxArchive(db: ImportDatabase): void {
  registryTransaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ledger_tax_archive (
        sequence INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        kind TEXT NOT NULL,
        period_id TEXT REFERENCES ledger_tax_archive(id),
        body TEXT NOT NULL CHECK(json_valid(body)),
        content BLOB,
        author_id TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        CHECK ((kind = 'period') = (period_id IS NULL)),
        CHECK ((kind IN ('document', 'package')) = (content IS NOT NULL))
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS ledger_tax_period_identity ON ledger_tax_archive (
        json_extract(body, '$.taxpayerId'), json_extract(body, '$.year'), json_extract(body, '$.code')
      ) WHERE kind = 'period';
      CREATE UNIQUE INDEX IF NOT EXISTS ledger_tax_package_version ON ledger_tax_archive (
        json_extract(body, '$.declarationId'), json_extract(body, '$.version')
      ) WHERE kind = 'package';
      CREATE INDEX IF NOT EXISTS ledger_tax_archive_period_page ON ledger_tax_archive (period_id, kind, sequence);
      CREATE INDEX IF NOT EXISTS ledger_tax_archive_kind_page ON ledger_tax_archive (kind, sequence);
    `);
  });
}
