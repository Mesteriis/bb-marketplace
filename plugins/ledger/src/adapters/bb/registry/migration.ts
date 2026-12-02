import type { ImportDatabase } from "../import.ts";

export function registryTransaction<T>(db: ImportDatabase, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function migrateRegistry(db: ImportDatabase) {
  registryTransaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ledger_registry_schema (
        version INTEGER PRIMARY KEY CHECK(version > 0)
      ) STRICT;
    `);
    const current = db.prepare("SELECT MAX(version) AS version FROM ledger_registry_schema").get()?.version;
    if (typeof current === "number" && current > 1) throw new Error("Версия реестра новее версии плагина.");
    if (current === 1) return;
    db.exec(`
      CREATE TABLE ledger_registry_records (
        sequence INTEGER PRIMARY KEY,
        kind TEXT NOT NULL, id TEXT NOT NULL,
        body TEXT NOT NULL CHECK(json_valid(body)),
        UNIQUE(kind, id)
      ) STRICT;
      CREATE UNIQUE INDEX ledger_registry_jira
        ON ledger_registry_records(json_extract(body, '$.jiraInstance'), json_extract(body, '$.jiraProjectKey'))
        WHERE kind = 'project';
      CREATE INDEX ledger_registry_rates
        ON ledger_registry_records(json_extract(body, '$.contractId'), json_extract(body, '$.projectId'),
          json_extract(body, '$.startsOn'), json_extract(body, '$.endsBefore'))
        WHERE kind = 'rate';
      CREATE UNIQUE INDEX ledger_registry_versions
        ON ledger_registry_records(json_extract(body, '$.contractId'), json_extract(body, '$.version'))
        WHERE kind = 'contractVersion';
      CREATE INDEX ledger_registry_list ON ledger_registry_records(kind, sequence);
      CREATE TABLE ledger_registry_files (
        id TEXT PRIMARY KEY NOT NULL, content BLOB NOT NULL
      ) STRICT;
      CREATE TABLE ledger_registry_journal (
        sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL,
        kind TEXT NOT NULL, record_id TEXT NOT NULL, action TEXT NOT NULL,
        before_body TEXT, after_body TEXT NOT NULL CHECK(json_valid(after_body))
      ) STRICT;
      INSERT INTO ledger_registry_schema VALUES (1);
    `);
  });
}
