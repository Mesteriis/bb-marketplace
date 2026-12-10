// The owner's mark on the card of a business client: outside the territory of IVA — the Canaries, Ceuta or Melilla (tax
// audit of 10.12.2026, item 7, review of report C). Kept apart from the registry record: the record's schema is strict, and
// a build before this one reads the client as before and, saving the card, leaves the mark where it is. A profile from
// before has no table: no client is marked.
import { territories, type Territory } from "../../../core/spain-tax/clients.ts";
import { requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const clientTerritoryTable = "ledger_client_territory";
export const clientTerritoryTables = [clientTerritoryTable] as const;
export const clientTerritoryDdl = `
  CREATE TABLE IF NOT EXISTS ${clientTerritoryTable} (
    client_id TEXT PRIMARY KEY NOT NULL, territory TEXT NOT NULL CHECK(territory IN ('canarias', 'ceuta', 'melilla')), at TEXT NOT NULL
  ) STRICT;`;

const exists = (db: ImportDatabase) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(clientTerritoryTable));
const known = (value: unknown): value is Territory => typeof value === "string" && (territories as readonly string[]).includes(value);

/** The marks by client id; a read never creates the table. */
export function readClientTerritories(db: ImportDatabase): Map<string, Territory> {
  if (!exists(db)) return new Map();
  return new Map(db.prepare(`SELECT client_id, territory FROM ${clientTerritoryTable}`).all()
    .flatMap(row => known(row.territory) ? [[String(row.client_id), row.territory] as const] : []));
}

/** Sets or clears the mark; false when it is as it was. The caller's transaction. */
export function saveClientTerritory(db: ImportDatabase, clientId: string, territory: Territory | null, at: string) {
  db.exec(clientTerritoryDdl);
  const was = db.prepare(`SELECT territory FROM ${clientTerritoryTable} WHERE client_id=?`).get(clientId)?.territory ?? null;
  if (was === territory) return false;
  if (territory === null) db.prepare(`DELETE FROM ${clientTerritoryTable} WHERE client_id=?`).run(clientId);
  else db.prepare(`INSERT INTO ${clientTerritoryTable} (client_id, territory, at) VALUES (?, ?, ?)
    ON CONFLICT(client_id) DO UPDATE SET territory=excluded.territory, at=excluded.at`).run(clientId, territory, at);
  return true;
}

/** Backup check: every row names a known territory. */
export function verifyClientTerritoryRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT territory FROM main.${clientTerritoryTable}`).all()) requireIntegrity(known(row.territory));
}
